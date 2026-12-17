import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const utils = require('./utils.js');

test('云函数输入校验：空文字、超长、请求编号', () => {
  assert.equal(
    utils.validateExplainInput({ text: '   ', requestId: 'req-12345678' }).code,
    'EMPTY_TEXT',
  );
  assert.equal(
    utils.validateExplainInput({
      text: 'a'.repeat(utils.MAX_TEXT_LENGTH + 1),
      requestId: 'req-12345678',
    }).code,
    'TEXT_TOO_LONG',
  );
  assert.equal(
    utils.validateExplainInput({ text: '配料：小麦粉', requestId: 'short' }).code,
    'INVALID_INPUT',
  );
  assert.equal(
    utils.validateExplainInput({
      text: '配料：小麦粉',
      requestId: 'req-12345678',
    }).ok,
    true,
  );
});

test('任务 ID 对同一用户和请求稳定，不同用户不同', () => {
  const first = utils.taskDocumentId('openid-a', 'req-12345678');
  const same = utils.taskDocumentId('openid-a', 'req-12345678');
  const otherUser = utils.taskDocumentId('openid-b', 'req-12345678');
  const otherRequest = utils.taskDocumentId('openid-a', 'req-87654321');

  assert.equal(first, same);
  assert.notEqual(first, otherUser);
  assert.notEqual(first, otherRequest);
  assert.match(first, /^[0-9a-f]{32}$/);
});

test('详情只组装当前成分及其来源', () => {
  const match = {
    nodeId: 'n1',
    name: '小麦粉',
    rawText: '小麦粉',
    method: 'standard-name',
    matchedAlias: null,
    needsReview: false,
    message: '',
    candidates: [],
    entry: {
      standardName: '小麦粉',
      plainExplanation: '解释',
      commonUses: '用途',
      conditions: '条件',
      sourceRefs: [{ sourceId: 's1', section: '术语和定义' }],
      reviewMethod: '来源核对',
      version: '1.0.0',
      updatedAt: '2026-12-09',
    },
  };

  const detail = utils.buildDetailPayload(match, [
    {
      id: 's1',
      title: '小麦粉标准',
      issuer: '标准机构',
      url: 'https://example.com',
      publishedAt: '2021-12-31',
      effectiveAt: '2023-01-01',
      note: '',
    },
  ]);

  assert.equal(detail.found, true);
  assert.equal(detail.hasEntry, true);
  assert.equal(detail.standardName, '小麦粉');
  assert.equal(detail.sources.length, 1);
  assert.equal(detail.sources[0].title, '小麦粉标准');
  assert.equal(detail.sources[0].section, '术语和定义');
});

test('未收录成分只返回提示，不生成解释', () => {
  const detail = utils.buildDetailPayload(
    {
      nodeId: 'n2',
      name: '神秘配料',
      rawText: '神秘配料',
      method: null,
      matchedAlias: null,
      needsReview: false,
      message: '暂未收录，建议核对名称',
      candidates: [],
    },
    [],
  );

  assert.equal(detail.found, true);
  assert.equal(detail.hasEntry, false);
  assert.equal(detail.explanation, '');
  assert.equal(detail.message, '暂未收录，建议核对名称');
});

test('脱敏日志不包含配料文字或用户标识', () => {
  const original = console.log;
  let line = '';
  console.log = (value) => {
    line = String(value);
  };

  try {
    utils.safeLog({
      taskId: 'task-1',
      total: 2,
      matched: 1,
      notFound: 1,
      text: '配料：小麦粉',
      openid: 'openid-a',
      code: 'OK',
    });
  } finally {
    console.log = original;
  }

  assert.equal(
    line,
    JSON.stringify({
      taskId: 'task-1',
      total: 2,
      matched: 1,
      notFound: 1,
      code: 'OK',
    }),
  );
  assert.equal(line.includes('小麦粉'), false);
  assert.equal(line.includes('openid-a'), false);
});
