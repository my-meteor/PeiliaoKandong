'use strict';

const OCR_NOT_CONFIGURED = 'OCR_NOT_CONFIGURED';

function getOcrConfig(env = process.env) {
  return {
    secretId: env.TENCENT_OCR_SECRET_ID || '',
    secretKey: env.TENCENT_OCR_SECRET_KEY || '',
    region: env.TENCENT_OCR_REGION || 'ap-guangzhou',
  };
}

function isConfigured(config = getOcrConfig()) {
  return Boolean(config.secretId && config.secretKey);
}

function normalizeOcrResponse(response) {
  const detections = (response && response.TextDetections) || [];
  const lines = detections
    .map((item) => ({
      text: String((item && item.DetectedText) || '').trim(),
      confidence: Number((item && item.Confidence) || 0),
      polygon: (item && item.Polygon) || [],
    }))
    .filter((line) => line.text !== '');

  const text = lines.map((line) => line.text).join('\n');
  const confidences = lines.map((line) => line.confidence);
  const minConfidence = confidences.length ? Math.min(...confidences) : 0;
  const averageConfidence = confidences.length
    ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
    : 0;

  return {
    text,
    lines,
    minConfidence,
    averageConfidence,
  };
}

function normalizeTableResponse(response) {
  const detections = (response && response.TableDetections) || [];
  const tables = detections
    .map((table, index) => {
      const cells = ((table && table.Cells) || [])
        .map((cell) => ({
          text: String((cell && cell.Text) || '').trim(),
          rowTl: cell && Number.isInteger(cell.RowTl) ? cell.RowTl : -1,
          colTl: cell && Number.isInteger(cell.ColTl) ? cell.ColTl : -1,
          rowBr: cell && Number.isInteger(cell.RowBr) ? cell.RowBr : -1,
          colBr: cell && Number.isInteger(cell.ColBr) ? cell.ColBr : -1,
          confidence: Number((cell && cell.Confidence) || 0),
          polygon: ((cell && cell.Polygon) || [])
            .map((point) => ({
              X: Number(point && point.X),
              Y: Number(point && point.Y),
            }))
            .filter(
              (point) =>
                Number.isFinite(point.X) && Number.isFinite(point.Y),
            ),
        }))
        .filter((cell) => cell.text !== '');

      return {
        index,
        type: Number((table && table.Type) || 0),
        cells,
      };
    })
    .filter((table) => table.cells.length > 0);

  return { tables };
}

function createTencentClient(config) {
  const tencentcloud = require('tencentcloud-sdk-nodejs-ocr');
  const OcrClient = tencentcloud.ocr.v20181119.Client;

  return new OcrClient({
    credential: {
      secretId: config.secretId,
      secretKey: config.secretKey,
    },
    region: config.region,
    profile: {
      httpProfile: {
        endpoint: 'ocr.tencentcloudapi.com',
      },
    },
  });
}

function failure(code, message) {
  return { ok: false, code, message };
}

async function recognizeImage(options = {}) {
  const imageBase64 = options.imageBase64 || '';
  const config = options.config || getOcrConfig();

  if (imageBase64 === '') {
    return failure('OCR_EMPTY_IMAGE', '缺少图片内容，请重新选择图片。');
  }

  if (!isConfigured(config)) {
    return failure(
      OCR_NOT_CONFIGURED,
      'OCR 未配置：请在后端配置腾讯云 OCR 密钥。',
    );
  }

  try {
    const clientFactory = options.clientFactory || createTencentClient;
    const client = clientFactory(config);
    const response = await client.GeneralAccurateOCR({
      ImageBase64: imageBase64,
    });
    const normalized = normalizeOcrResponse(response);

    if (normalized.text === '') {
      return failure('OCR_EMPTY_RESULT', '没有识别到文字，请补拍或手动输入。');
    }

    return Object.assign({ ok: true }, normalized);
  } catch (error) {
    return failure('OCR_FAILED', '识别失败，请重试或手动输入文字。');
  }
}

async function recognizeTable(options = {}) {
  const imageBase64 = options.imageBase64 || '';
  const config = options.config || getOcrConfig();

  if (imageBase64 === '') {
    return failure('OCR_EMPTY_IMAGE', '缺少图片内容，请重新选择图片。');
  }

  if (!isConfigured(config)) {
    return failure(
      OCR_NOT_CONFIGURED,
      'OCR 未配置：请在后端配置腾讯云 OCR 密钥。',
    );
  }

  try {
    const clientFactory = options.clientFactory || createTencentClient;
    const client = clientFactory(config);
    const response = await client.RecognizeTableAccurateOCR({
      ImageBase64: imageBase64,
    });
    const normalized = normalizeTableResponse(response);

    if (normalized.tables.length === 0) {
      return failure('TABLE_EMPTY_RESULT', '没有识别到表格。');
    }

    return Object.assign({ ok: true }, normalized);
  } catch (error) {
    const detail =
      error && (error.message || error.code)
        ? String(error.message || error.code).slice(0, 300)
        : '';
    return Object.assign(
      failure('TABLE_FAILED', '表格识别失败，请重试。'),
      detail ? { detail } : {},
    );
  }
}

module.exports = {
  OCR_NOT_CONFIGURED,
  getOcrConfig,
  isConfigured,
  normalizeOcrResponse,
  normalizeTableResponse,
  recognizeImage,
  recognizeTable,
};
