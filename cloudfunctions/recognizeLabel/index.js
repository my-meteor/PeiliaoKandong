'use strict';

const cloud = require('wx-server-sdk');
const {
  getOcrConfig,
  recognizeImage,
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
  // 客户端提前调用一次，让函数实例预热，避免正式识别时冷启动超过 3 秒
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
      textErrorCode: '',
      textRecognizedAt: null,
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
      textErrorCode: 'OCR_NOT_CONFIGURED',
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
      await markUpload(db, uploadId, { textErrorCode: 'EMPTY_IMAGE' });
      return {
        ok: false,
        code: 'EMPTY_IMAGE',
        message: '图片为空，请重新选择。',
      };
    }

    if (buffer.length > MAX_IMAGE_BYTES) {
      await markUpload(db, uploadId, { textErrorCode: 'IMAGE_TOO_LARGE' });
      return {
        ok: false,
        code: 'IMAGE_TOO_LARGE',
        message: '图片超过 5MB，请压缩后重试。',
      };
    }

    const result = await recognizeImage({
      imageBase64: buffer.toString('base64'),
      config,
    });

    log({
      uploadId,
      code: result.ok ? 'OK' : result.code,
      size: buffer.length,
      lines: result.ok ? result.lines.length : 0,

    });

    await markUpload(db, uploadId, {
      textErrorCode: result.ok ? '' : result.code,
      textRecognizedAt: new Date(now),
    });

    return result;
  } catch (error) {
    await markUpload(db, uploadId, { textErrorCode: 'OCR_FAILED' });
    log({ uploadId, code: 'OCR_DOWNLOAD_FAILED' });
    return {
      ok: false,
      code: 'OCR_FAILED',
      message: '图片读取失败，请重试。',
    };
  }
};
