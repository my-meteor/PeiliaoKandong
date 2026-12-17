import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const engine = require('../../build/shared-engine/index.js');
const { handleExplain } = require('./explain.js');
const { handleDetail } = require('./detail.js');

function createFakeDb() {
  const collections = new Map();
  const command = {
    gte: (value) => ({ __op: 'gte', value }),
    in: (values) => ({ __op: 'in', value: values }),
  };

  function storeFor(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function matches(document, query) {
    return Object.keys(query).every((field) => {
      const expected = query[field];
      const actual = document[field];
      if (expected && expected.__op === 'gte') {
        return new Date(actual).getTime() >= new Date(expected.value).getTime();
      }
      if (expected && expected.__op === 'in') {
        return expected.value.indexOf(actual) >= 0;
      }
      return actual === expected;
    });
  }

  function makeQuery(store, query) {
    return {
      where(nextQuery) {
        return makeQuery(store, nextQuery);
      },
      limit() {
        return this;
      },
      async get() {
        return {
          data: [...store.values()].filter((document) => matches(document, query)),
        };
      },
      async count() {
        return {
          total: [...store.values()].filter((document) => matches(document, query))
            .length,
        };
      },
    };
  }

  return {
    command,
    serverDate() {
      return new Date();
    },
    collection(name) {
      const store = storeFor(name);
      return {
        doc(id) {
          return {
            async get() {
              if (!store.has(id)) {
                const error = new Error('document not found');
                error.errCode = -1;
                throw error;
              }
              return { data: store.get(id) };
            },
            async set({ data }) {
              store.set(id, Object.assign({}, data, { _id: id }));
              return {};
            },
          };
        },
        where(query) {
          return makeQuery(store, query);
        },
      };
    },
  };
}

async function seed(db) {
  await db.collection('ingredients').doc('wheat-flour').set({
    data: {
      id: 'wheat-flour',
      standardName: '小麦粉',
      aliases: ['面粉'],
      category: '基础原料',
      plainExplanation: '小麦研磨制成的粉状物。',
      commonUses: '面包、饼干等。',
      conditions: '以产品标签为准。',
      sourceRefs: [{ sourceId: 's1', section: '术语和定义' }],
      status: 'approved',
      reviewMethod: '来源核对',
      version: '1.0.0',
      updatedAt: '2026-12-09',
    },
  });
  await db.collection('sources').doc('s1').set({
    data: {
      title: '小麦粉标准',
      issuer: '标准机构',
      url: 'https://example.com',
      publishedAt: '2021-12-31',
      effectiveAt: '2023-01-01',
      note: '',
    },
  });
}

test('同一请求幂等，详情只允许任务归属用户读取', async () => {
  const db = createFakeDb();
  await seed(db);

  const event = { text: '配料：小麦粉', requestId: 'req-12345678' };
  const first = await handleExplain({
    db,
    engine,
    openid: 'user-a',
    event,
    now: Date.now(),
  });
  assert.equal(first.ok, true);
  assert.equal(first.match.matches[0].status, 'matched');

  const second = await handleExplain({
    db,
    engine,
    openid: 'user-a',
    event,
    now: Date.now(),
  });
  assert.equal(second.ok, true);
  assert.equal(second.taskId, first.taskId);

  const tasks = await db
    .collection('analysis_tasks')
    .where({ openid: 'user-a' })
    .get();
  assert.equal(tasks.data.length, 1);

  const nodeId = first.match.matches[0].nodeId;
  const ownerDetail = await handleDetail({
    db,
    openid: 'user-a',
    event: { taskId: first.taskId, nodeId },
  });
  assert.equal(ownerDetail.ok, true);
  assert.equal(ownerDetail.detail.hasEntry, true);
  assert.equal(ownerDetail.detail.sources[0].title, '小麦粉标准');

  const otherDetail = await handleDetail({
    db,
    openid: 'user-b',
    event: { taskId: first.taskId, nodeId },
  });
  assert.equal(otherDetail.ok, false);
  assert.equal(otherDetail.code, 'NOT_FOUND');
});

test('服务端只使用调用上下文用户身份，忽略客户端传入的用户字段', async () => {
  const db = createFakeDb();
  await seed(db);

  const result = await handleExplain({
    db,
    engine,
    openid: 'real-user',
    event: {
      text: '配料：小麦粉',
      requestId: 'req-identity-1',
      openid: 'fake-user',
      userId: 'fake-user',
    },
    now: Date.now(),
  });
  assert.equal(result.ok, true);

  const task = await db
    .collection('analysis_tasks')
    .doc(result.taskId)
    .get();
  assert.equal(task.data.openid, 'real-user');
});

test('同一用户超过频率限制时拒绝新任务', async () => {
  const db = createFakeDb();
  await seed(db);

  const now = Date.now();
  let last = null;
  for (let index = 1; index <= 11; index += 1) {
    last = await handleExplain({
      db,
      engine,
      openid: 'rate-user',
      event: {
        text: '配料：小麦粉',
        requestId: `req-rate-${String(index).padStart(4, '0')}`,
      },
      now,
    });
  }

  assert.equal(last.ok, false);
  assert.equal(last.code, 'RATE_LIMITED');
});

test('过期任务不能读取详情', async () => {
  const db = createFakeDb();
  await seed(db);

  const oldTime = Date.now() - 8 * 24 * 60 * 60 * 1000;
  const result = await handleExplain({
    db,
    engine,
    openid: 'user-a',
    event: { text: '配料：小麦粉', requestId: 'req-expired-1' },
    now: oldTime,
  });
  assert.equal(result.ok, true);

  const detail = await handleDetail({
    db,
    openid: 'user-a',
    event: {
      taskId: result.taskId,
      nodeId: result.match.matches[0].nodeId,
    },
    now: Date.now(),
  });
  assert.equal(detail.ok, false);
  assert.equal(detail.code, 'EXPIRED');
});

test('空文字与缺少参数被拒绝', async () => {
  const db = createFakeDb();
  await seed(db);

  const empty = await handleExplain({
    db,
    engine,
    openid: 'user-a',
    event: { text: '  ', requestId: 'req-12345678' },
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_TEXT');

  const missing = await handleDetail({
    db,
    openid: 'user-a',
    event: { taskId: '', nodeId: '' },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'INVALID_INPUT');
});

test('同一请求编号不能返回另一段文字或过期任务的旧结果', async () => {
  const db = createFakeDb();
  await seed(db);
  const now = Date.now();
  const event = { text: '配料：小麦粉', requestId: 'req-reuse-check' };
  await handleExplain({ db, engine, openid: 'a', now, event });
  assert.equal((await handleExplain({ db, engine, openid: 'a', now, event: { ...event, text: '配料：白砂糖' } })).code, 'DUPLICATE_SUBMIT');
  assert.equal((await handleExplain({ db, engine, openid: 'a', now: now + 8 * 86400000, event })).code, 'EXPIRED');
});
