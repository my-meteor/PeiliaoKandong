import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const ocr = require('./ocr.js');

test('OCR 未配置时明确返回 OCR_NOT_CONFIGURED', async () => {
  const result = await ocr.recognizeImage({
    imageBase64: 'abc',
    config: { secretId: '', secretKey: '', region: 'ap-guangzhou' },
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'OCR_NOT_CONFIGURED');
});

test('OCR 响应标准化保留文字、行和置信度', () => {
  const result = ocr.normalizeOcrResponse({
    TextDetections: [
      { DetectedText: '配料：小麦粉', Confidence: 99 },
      { DetectedText: '白砂糖', Confidence: 81 },
    ],
  });

  assert.equal(result.text, '配料：小麦粉\n白砂糖');
  assert.equal(result.lines.length, 2);
  assert.equal(result.minConfidence, 81);
  assert.equal(result.averageConfidence, 90);
});

test('OCR 识别成功时使用注入的客户端', async () => {
  const fakeClient = {
    GeneralAccurateOCR: async () => ({
      TextDetections: [{ DetectedText: '小麦粉', Confidence: 95 }],
    }),
  };

  const result = await ocr.recognizeImage({
    imageBase64: 'abc',
    config: { secretId: 'id', secretKey: 'key', region: 'ap-guangzhou' },
    clientFactory: () => fakeClient,
  });

  assert.equal(result.ok, true);
  assert.equal(result.text, '小麦粉');
  assert.equal(result.minConfidence, 95);
});

test('OCR 没有识别到文字时返回 OCR_EMPTY_RESULT', async () => {
  const fakeClient = {
    GeneralAccurateOCR: async () => ({ TextDetections: [] }),
  };

  const result = await ocr.recognizeImage({
    imageBase64: 'abc',
    config: { secretId: 'id', secretKey: 'key', region: 'ap-guangzhou' },
    clientFactory: () => fakeClient,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'OCR_EMPTY_RESULT');
});

test('表格响应标准化保留单元格文字、行列坐标和置信度', () => {
  const result = ocr.normalizeTableResponse({
    TableDetections: [
      {
        Type: 1,
        Cells: [
          {
            Text: '项目',
            RowTl: 0,
            ColTl: 0,
            RowBr: 10,
            ColBr: 100,
            Confidence: 99,
            Polygon: [
              { X: 1, Y: 2 },
              { X: 3, Y: 2 },
              { X: 3, Y: 4 },
              { X: 1, Y: 4 },
            ],
          },
          { Text: '每100克', RowTl: 20, ColTl: 0, RowBr: 30, ColBr: 100, Confidence: 101 },
          { Text: '   ', RowTl: 40, ColTl: 0, RowBr: 50, ColBr: 100, Confidence: 0 },
        ],
      },
    ],
  });

  assert.equal(result.tables.length, 1);
  assert.equal(result.tables[0].index, 0);
  assert.equal(result.tables[0].type, 1);
  // 空单元格被过滤
  assert.equal(result.tables[0].cells.length, 2);
  assert.deepEqual(result.tables[0].cells[0], {
    text: '项目',
    rowTl: 0,
    colTl: 0,
    rowBr: 10,
    colBr: 100,
    confidence: 99,
    polygon: [
      { X: 1, Y: 2 },
      { X: 3, Y: 2 },
      { X: 3, Y: 4 },
      { X: 1, Y: 4 },
    ],
  });
  assert.equal(result.tables[0].cells[1].text, '每100克');
});

test('表格识别成功时调用表格接口并返回单元格', async () => {
  const calls = [];
  const fakeClient = {
    RecognizeTableAccurateOCR: async (params) => {
      calls.push(params);
      return {
        TableDetections: [
          {
            Type: 0,
            Cells: [{ Text: '能量', RowTl: 0, ColTl: 0, RowBr: 10, ColBr: 50, Confidence: 98 }],
          },
        ],
      };
    },
  };

  const result = await ocr.recognizeTable({
    imageBase64: 'abc',
    config: { secretId: 'id', secretKey: 'key', region: 'ap-guangzhou' },
    clientFactory: () => fakeClient,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].ImageBase64, 'abc');
  assert.equal(result.ok, true);
  assert.equal(result.tables[0].cells[0].text, '能量');
});

test('表格识别为空时返回 TABLE_EMPTY_RESULT', async () => {
  const fakeClient = {
    RecognizeTableAccurateOCR: async () => ({ TableDetections: [] }),
  };

  const result = await ocr.recognizeTable({
    imageBase64: 'abc',
    config: { secretId: 'id', secretKey: 'key', region: 'ap-guangzhou' },
    clientFactory: () => fakeClient,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'TABLE_EMPTY_RESULT');
});

test('表格识别异常时返回 TABLE_FAILED', async () => {
  const fakeClient = {
    RecognizeTableAccurateOCR: async () => {
      throw new Error('network down');
    },
  };

  const result = await ocr.recognizeTable({
    imageBase64: 'abc',
    config: { secretId: 'id', secretKey: 'key', region: 'ap-guangzhou' },
    clientFactory: () => fakeClient,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'TABLE_FAILED');
});

test('缺失或 null 的行列索引保留 -1，不伪造为第零行', () => {
  const result = ocr.normalizeTableResponse({ TableDetections: [{ Cells: [
    { Text: '蛋白质' }, { Text: '2.0克', RowTl: null, ColTl: null },
  ] }] });
  for (const cell of result.tables[0].cells) {
    assert.equal(cell.rowTl, -1);
    assert.equal(cell.colTl, -1);
  }
});
