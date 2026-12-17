'use strict';

const crypto = require('crypto');
const { ok, fail } = require('./utils');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];

function normalizeExtension(value) {
  const ext = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (ext === 'jpeg') return 'jpg';
  return ALLOWED_EXTENSIONS.indexOf(ext) >= 0 ? ext : '';
}

function toTimeMs(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function validateCreateInput(event) {
  const ext = normalizeExtension(event && event.ext);
  if (!ext) {
    return fail('INVALID_INPUT', '只支持 JPG、PNG、WEBP 图片');
  }

  const rawSize = event && typeof event.size === 'number' ? event.size : 0;
  if (rawSize < 0 || rawSize > MAX_IMAGE_BYTES) {
    return fail('IMAGE_TOO_LARGE', '图片超过 5MB，请压缩或重新拍摄');
  }

  return { ok: true, ext, size: rawSize };
}

function createUploadId() {
  return crypto.randomBytes(16).toString('hex');
}

async function handleCreateImageUpload(options) {
  const db = options.db;
  const openid = options.openid || '';
  const now = typeof options.now === 'number' ? options.now : Date.now();

  if (!openid) {
    return fail('UNAUTHORIZED', '请先登录后使用拍照识别。');
  }

  const input = validateCreateInput(options.event);
  if (!input.ok) return input;

  const uploadId = createUploadId();
  const cloudPath = `label-images/${openid}/${uploadId}.${input.ext}`;
  const createdAt = new Date(now);
  const expiresAt = new Date(now + UPLOAD_TTL_MS);

  await db.collection('image_uploads').doc(uploadId).set({
    data: {
      openid,
      cloudPath,
      fileID: '',
      status: 'pending',
      size: input.size,
      createdAt,
      expiresAt,
    },
  });

  return ok({
    uploadId,
    cloudPath,
    expiresAt: expiresAt.getTime(),
  });
}

function validateRecognizeInput(event) {
  const uploadId =
    event && typeof event.uploadId === 'string' ? event.uploadId.trim() : '';
  const fileID =
    event && typeof event.fileID === 'string' ? event.fileID.trim() : '';

  if (!uploadId || !fileID) {
    return fail('INVALID_INPUT', '缺少图片上传记录，请重新选择图片。');
  }

  return { ok: true, uploadId, fileID };
}

async function getUploadForRecognition(options) {
  const db = options.db;
  const openid = options.openid || '';
  const now = typeof options.now === 'number' ? options.now : Date.now();

  if (!openid) {
    return fail('UNAUTHORIZED', '请先登录后使用拍照识别。');
  }

  const input = validateRecognizeInput(options.event);
  if (!input.ok) return input;

  let document;
  try {
    const result = await db.collection('image_uploads').doc(input.uploadId).get();
    document = result && result.data;
  } catch (error) {
    return fail('NOT_FOUND', '没有找到该图片记录，请重新选择图片。');
  }

  if (!document || document.openid !== openid) {
    return fail('NOT_FOUND', '没有找到该图片记录，请重新选择图片。');
  }

  if (document.status === 'deleted') {
    return fail('EXPIRED', '图片已清理，请重新选择图片。');
  }

  if (toTimeMs(document.expiresAt) < now) {
    return fail('EXPIRED', '图片已过期，请重新选择图片。');
  }

  const cloudPath = document.cloudPath || '';
  if (cloudPath && !fileMatchesUpload(input.fileID, document)) {
    return fail('INVALID_INPUT', '图片与上传记录不匹配，请重新选择。');
  }

  return {
    ok: true,
    uploadId: input.uploadId,
    fileID: input.fileID,
    document,
  };
}

async function markUpload(db, uploadId, data) {
  await db.collection('image_uploads').doc(uploadId).update({ data });
}

function fileMatchesUpload(fileID, document) {
  const path = fileID.startsWith('cloud://') ? fileID.slice(8).split('/').slice(1).join('/') : '';
  return Boolean(path && path === document.cloudPath && (!document.fileID || document.fileID === fileID));
}

async function removeUploadFile(cloud, document) {
  if (!document || !document.fileID) return false;
  try {
    const result = await cloud.deleteFile({ fileList: [document.fileID] });
    const item = result && Array.isArray(result.fileList) && result.fileList.find((file) => file.fileID === document.fileID);
    return Boolean(item && (item.status === 0 || /not exist|not found|nosuchkey|404/i.test(item.errMsg || '')));
  } catch (error) {
    const message = (error && (error.errMsg || error.message)) || '';
    return /not exist|not found|nosuchkey|404/i.test(message);
  }
}

async function finishUpload(options) {
  const db = options.db;
  const cloud = options.cloud;
  const document = options.document || {};
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const data = Object.assign(
    {
      status: 'deleted',
      fileID: document.fileID || '',
    },
    options.data || {},
  );

  const removed = await removeUploadFile(cloud, document);
  if (!removed) data.status = 'cleanup_pending';
  else data.deletedAt = new Date(now);

  try {
    await markUpload(db, document._id, data);
  } catch (error) {
    return false;
  }
  return removed;
}

async function handleFinishImageUpload(options) {
  const db = options.db;
  const cloud = options.cloud;
  const openid = options.openid || '';
  const now = typeof options.now === 'number' ? options.now : Date.now();

  if (!openid) {
    return fail('UNAUTHORIZED', '请先登录后使用拍照识别。');
  }

  const input = validateRecognizeInput(options.event);
  if (!input.ok) return input;

  let document;
  try {
    const result = await db
      .collection('image_uploads')
      .doc(input.uploadId)
      .get();
    document = result && result.data;
  } catch (error) {
    return fail('UPLOAD_STATE_FAILED', '无法读取图片记录，请稍后重试。');
  }

  if (!document || document.openid !== openid) {
    return fail('NOT_FOUND', '没有找到该图片记录，请重新选择图片。');
  }

  const cloudPath = document.cloudPath || '';
  if (cloudPath && !fileMatchesUpload(input.fileID, document)) {
    return fail('INVALID_INPUT', '图片与上传记录不匹配，请重新选择。');
  }

  if (document.status === 'deleted') {
    return ok({ cleaned: true, alreadyCleaned: true });
  }

  await markUpload(db, input.uploadId, { fileID: input.fileID });
  if (options.event.action === 'register') return ok({ registered: true });

  const removed = await finishUpload({
    db,
    cloud,
    document: Object.assign({}, document, { fileID: input.fileID }),
    now,
  });

  return ok({ cleaned: removed });
}

async function handleCleanupImageUploads(options) {
  const db = options.db;
  const cloud = options.cloud;
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const limit = typeof options.limit === 'number' ? options.limit : 50;

  const { processExpired } = require('./cleanup');
  return processExpired({
    db, now, collection: 'image_uploads', limit,
    maxBatches: options.maxBatches, maxDurationMs: options.maxDurationMs,
    filter: { status: db.command.in(['pending', 'processing', 'cleanup_pending']) },
    async process(document) {
      const removed = await removeUploadFile(cloud, document);
      await markUpload(db, document._id, removed
        ? { status: 'deleted', deletedAt: new Date(now) }
        : { status: 'cleanup_pending' });
      return removed;
    },
  });
}

module.exports = {
  MAX_IMAGE_BYTES,
  UPLOAD_TTL_MS,
  normalizeExtension,
  validateCreateInput,
  validateRecognizeInput,
  handleCreateImageUpload,
  getUploadForRecognition,
  markUpload,
  finishUpload,
  handleFinishImageUpload,
  handleCleanupImageUploads,
};
