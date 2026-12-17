'use strict';

const cloud = require('wx-server-sdk');
const {
  getOcrConfig,
  recognizeTable,
} = require('./shared/cloud/ocr');
const {
  MAX_IMAGE_BYTES,
  getUploadForRecognition,
  markUpload,
} = require('./shared/cloud/image-upload');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

function log(payload) {
  console.log(JSON.stringify(payload));
}

exports.main = async (event) => {
  if (event && event.warmup) {
    return { ok: true, warmup: true };
  }

  const context = cloud.getWXContext();
  const openid = context && context.OPENID ? context.OPENID : '';
  const db = cloud.database();
  const now = Date.now();

  const ownership = await getUploadForRecognition({
    db,
    openid,
    event,
    now,
  });
  if (!ownership.ok) return ownership;

  const fileID = ownership.fileID;
  const uploadId = ownership.uploadId;

  try {
    await markUpload(db, uploadId, {
      status: 'processing',
      fileID,
      tableErrorCode: '',
      tableRecognizedAt: null,
    });
  } catch (error) {
    return {
      ok: false,
      code: 'UPLOAD_STATE_FAILED',
      message: '图片状态更新失败，请重试。',
    };
  }

  const config = getOcrConfig();
  if (!config.secretId || !config.secretKey) {
    await markUpload(db, uploadId, {
      tableErrorCode: 'OCR_NOT_CONFIGURED',
    });
    return {
      ok: false,
      code: 'OCR_NOT_CONFIGURED',
      message: 'OCR 未配置：请先在后端配置腾讯云 OCR 密钥。',
    };
  }

  try {
    const download = await cloud.downloadFile({ fileID });
    const buffer = download && download.fileContent;

    if (!buffer || buffer.length === 0) {
      await markUpload(db, uploadId, { tableErrorCode: 'EMPTY_IMAGE' });
      return {
        ok: false,
        code: 'EMPTY_IMAGE',
        message: '图片为空，请重新选择。',
      };
    }

    if (buffer.length > MAX_IMAGE_BYTES) {
      await markUpload(db, uploadId, { tableErrorCode: 'IMAGE_TOO_LARGE' });
      return {
        ok: false,
        code: 'IMAGE_TOO_LARGE',
        message: '图片超过 5MB，请压缩后重试。',
      };
    }

    const result = await recognizeTable({
      imageBase64: buffer.toString('base64'),
      config,
    });

    log({
      uploadId,
      code: result.ok ? 'OK' : result.code,
      tables: result.ok ? result.tables.length : 0,
      cells: result.ok
        ? result.tables.reduce((sum, table) => sum + table.cells.length, 0)
        : 0,
    });

    await markUpload(db, uploadId, {
      tableErrorCode: result.ok ? '' : result.code,
      tableRecognizedAt: new Date(now),
    });

    return result;
  } catch (error) {
    await markUpload(db, uploadId, { tableErrorCode: 'TABLE_FAILED' });
    log({ uploadId, code: 'TABLE_DOWNLOAD_FAILED' });
    return {
      ok: false,
      code: 'TABLE_FAILED',
      message: '表格图片读取失败，请重试。',
    };
  }
};
