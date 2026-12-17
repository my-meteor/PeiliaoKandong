import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  MAX_IMAGE_BYTES,
  UPLOAD_TTL_MS,
  handleCreateImageUpload,
  getUploadForRecognition,
  finishUpload,
  handleFinishImageUpload,
  handleCleanupImageUploads,
} = require('./image-upload.js');

function createFakeDb() {
  const collections = new Map();
  const command = {
    lt: (value) => ({ __op: 'lt', value }),
    gt: (value) => ({ __op: 'gt', value }),
    in: (value) => ({ __op: 'in', value }),
  };

  function storeFor(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function matches(document, query) {
    return Object.keys(query).every((field) => {
      const expected = query[field];
      if (expected && expected.__op === 'gt') return document[field] > expected.value;
      if (expected && expected.__op === 'in') return expected.value.includes(document[field]);
      if (expected && expected.__op === 'lt') {
        return (
          new Date(document[field]).getTime() < new Date(expected.value).getTime()
        );
      }
      return document[field] === expected;
    });
  }

  return {
    command,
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
            },
            async remove() { store.delete(id); },
            async update({ data }) {
              if (!store.has(id)) throw new Error('document not found');
              store.set(id, Object.assign({}, store.get(id), data));
            },
          };
        },
        where(query) {
          let max = 100;
          return {
            orderBy() { return this; },
            limit(value) { max = value; return this; },
            async remove() { for (const [id, doc] of store) if (matches(doc, query)) store.delete(id); },
            async get() {
              return {
                data: [...store.values()].filter((document) =>
                  matches(document, query),
                ).sort((a,b) => a._id.localeCompare(b._id)).slice(0,max),
              };
            },
          };
        },
      };
    },
  };
}

function createFakeCloud() {
  return {
    deleted: [],
    failDelete: false,
    async deleteFile({ fileList }) {
      if (this.failDelete) throw new Error('delete failed');
      this.deleted.push(...fileList);
      return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) };
    },
  };
}

function fileIDFor(created) {
  return `cloud://test/${created.cloudPath}`;
}

test('创建上传记录需要登录，并校验扩展名与大小', async () => {
  const db = createFakeDb();

  const anonymous = await handleCreateImageUpload({
    db,
    openid: '',
    event: { ext: 'jpg', size: 100 },
  });
  assert.equal(anonymous.ok, false);
  assert.equal(anonymous.code, 'UNAUTHORIZED');

  const badExtension = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'gif', size: 100 },
  });
  assert.equal(badExtension.ok, false);
  assert.equal(badExtension.code, 'INVALID_INPUT');

  const tooLarge = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'jpg', size: MAX_IMAGE_BYTES + 1 },
  });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.code, 'IMAGE_TOO_LARGE');
});

test('创建上传记录写入归属、路径和过期时间', async () => {
  const db = createFakeDb();
  const now = 1_800_000_000_000;

  const created = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'jpeg', size: 1024 },
    now,
  });

  assert.equal(created.ok, true);
  assert.equal(created.uploadId.length, 32);
  assert.equal(
    created.cloudPath,
    `label-images/user-a/${created.uploadId}.jpg`,
  );
  assert.equal(created.expiresAt, now + UPLOAD_TTL_MS);

  const stored = await db
    .collection('image_uploads')
    .doc(created.uploadId)
    .get();
  assert.equal(stored.data.openid, 'user-a');
  assert.equal(stored.data.status, 'pending');
  assert.equal(stored.data.fileID, '');
  assert.equal(stored.data.size, 1024);
});

test('识别前校验归属、有效性、过期时间和文件路径', async () => {
  const db = createFakeDb();
  const now = 1_800_000_000_000;

  const created = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'png', size: 2048 },
    now,
  });

  const missing = await getUploadForRecognition({
    db,
    openid: 'user-a',
    event: {},
    now,
  });
  assert.equal(missing.code, 'INVALID_INPUT');

  const otherUser = await getUploadForRecognition({
    db,
    openid: 'user-b',
    event: { uploadId: created.uploadId, fileID: fileIDFor(created) },
    now,
  });
  assert.equal(otherUser.code, 'NOT_FOUND');

  const mismatched = await getUploadForRecognition({
    db,
    openid: 'user-a',
    event: { uploadId: created.uploadId, fileID: 'cloud://test/other.png' },
    now,
  });
  assert.equal(mismatched.code, 'INVALID_INPUT');

  const expired = await getUploadForRecognition({
    db,
    openid: 'user-a',
    event: { uploadId: created.uploadId, fileID: fileIDFor(created) },
    now: now + UPLOAD_TTL_MS + 1,
  });
  assert.equal(expired.code, 'EXPIRED');

  const accepted = await getUploadForRecognition({
    db,
    openid: 'user-a',
    event: { uploadId: created.uploadId, fileID: fileIDFor(created) },
    now,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.document._id, created.uploadId);
});

test('识别结束后删除云文件并标记已清理', async () => {
  const db = createFakeDb();
  const cloud = createFakeCloud();
  const now = 1_800_000_000_000;

  const created = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'jpg', size: 512 },
    now,
  });
  const fileID = fileIDFor(created);
  const stored = await db
    .collection('image_uploads')
    .doc(created.uploadId)
    .get();

  const removed = await finishUpload({
    db,
    cloud,
    document: Object.assign({}, stored.data, { fileID }),
    now,
    data: { errorCode: '' },
  });

  assert.equal(removed, true);
  assert.deepEqual(cloud.deleted, [fileID]);

  const after = await db
    .collection('image_uploads')
    .doc(created.uploadId)
    .get();
  assert.equal(after.data.status, 'deleted');
});

test('删除云文件失败时标记待清理', async () => {
  const db = createFakeDb();
  const cloud = createFakeCloud();
  cloud.failDelete = true;
  const now = 1_800_000_000_000;

  const created = await handleCreateImageUpload({
    db,
    openid: 'user-a',
    event: { ext: 'jpg', size: 512 },
    now,
  });
  const stored = await db
    .collection('image_uploads')
    .doc(created.uploadId)
    .get();

  const removed = await finishUpload({
    db,
    cloud,
    document: Object.assign({}, stored.data, {
      fileID: fileIDFor(created),
    }),
    now,
  });

  assert.equal(removed, false);
  const after = await db
    .collection('image_uploads')
    .doc(created.uploadId)
    .get();
  assert.equal(after.data.status, 'cleanup_pending');
});

test('定时清理只处理已过期记录并删除文件', async () => {
  const db = createFakeDb();
  const cloud = createFakeCloud();
  const now = 1_800_000_000_000;

  await db.collection('image_uploads').doc('expired-1').set({
    data: {
      openid: 'user-a',
      cloudPath: 'label-images/user-a/expired-1.jpg',
      fileID: 'cloud://test/label-images/user-a/expired-1.jpg',
      status: 'pending',
      size: 100,
      createdAt: new Date(now - 60 * 60 * 1000),
      expiresAt: new Date(now - 30 * 60 * 1000),
    },
  });
  await db.collection('image_uploads').doc('expired-2').set({
    data: {
      openid: 'user-b',
      cloudPath: 'label-images/user-b/expired-2.png',
      fileID: 'cloud://test/label-images/user-b/expired-2.png',
      status: 'processing',
      size: 100,
      createdAt: new Date(now - 60 * 60 * 1000),
      expiresAt: new Date(now - 1),
    },
  });
  await db.collection('image_uploads').doc('fresh').set({
    data: {
      openid: 'user-c',
      cloudPath: 'label-images/user-c/fresh.jpg',
      fileID: 'cloud://test/label-images/user-c/fresh.jpg',
      status: 'pending',
      size: 100,
      createdAt: new Date(now),
      expiresAt: new Date(now + 60 * 60 * 1000),
    },
  });

  const result = await handleCleanupImageUploads({
    db,
    cloud,
    now,
    limit: 50,
  });

  assert.equal(result.ok, true);
  assert.equal(result.examined, 2);
  assert.equal(result.deleted, 2);
  assert.equal(cloud.deleted.length, 2);

  const fresh = await db.collection('image_uploads').doc('fresh').get();
  assert.equal(fresh.data.status, 'pending');
});

test('超过一页的过期图片全部处理，已删除记录不占名额，单条失败不阻塞后续', async () => {
  const db = createFakeDb();
  const cloud = createFakeCloud();
  const now = Date.now();
  for (let i = 0; i < 123; i += 1) {
    const id = String(i).padStart(3, '0');
    await db.collection('image_uploads').doc(id).set({ data: {
      fileID: `cloud://test/${id}`, status: i < 10 ? 'deleted' : 'pending', expiresAt: new Date(now - 1),
    } });
  }
  const original = cloud.deleteFile;
  cloud.deleteFile = async function (args) {
    if (args.fileList[0].endsWith('/010')) return { fileList: [{ fileID: args.fileList[0], status: -1, errMsg: 'permission denied' }] };
    return original.call(this, args);
  };
  const result = await handleCleanupImageUploads({ db, cloud, now, limit: 20, maxBatches: 10 });
  assert.equal(result.examined, 113);
  assert.equal(result.deleted, 112);
  assert.equal(result.failed, 1);
  assert.equal((await db.collection('image_uploads').doc('010').get()).data.status, 'cleanup_pending');
  cloud.deleteFile = original;
  const retry = await handleCleanupImageUploads({ db, cloud, now });
  assert.equal(retry.examined, 1);
  assert.equal(retry.deleted, 1);
  assert.equal((await handleCleanupImageUploads({ db, cloud, now })).examined, 0);
});

test('识别前登记文件，拒绝路径子串伪装；缺失文件编号不能标成已删除', async () => {
  const db = createFakeDb();
  const cloud = createFakeCloud();
  const now = Date.now();
  const created = await handleCreateImageUpload({ db, openid: 'a', now, event: { ext: 'jpg', size: 10 } });
  const event = { uploadId: created.uploadId, fileID: fileIDFor(created), action: 'register' };
  const bad = await handleFinishImageUpload({ db, cloud, openid: 'a', now, event: { ...event, fileID: event.fileID + '.other' } });
  assert.equal(bad.code, 'INVALID_INPUT');
  assert.equal((await handleFinishImageUpload({ db, cloud, openid: 'a', now, event })).registered, true);
  assert.equal(cloud.deleted.length, 0);
  const result = await handleCleanupImageUploads({ db, cloud, now: now + UPLOAD_TTL_MS + 1 });
  assert.equal(result.deleted, 1);
  await db.collection('image_uploads').doc('orphan').set({ data: { status: 'pending', fileID: '', expiresAt: new Date(now - 1) } });
  assert.equal((await handleCleanupImageUploads({ db, cloud, now })).failed, 1);
  assert.equal((await db.collection('image_uploads').doc('orphan').get()).data.status, 'cleanup_pending');
});

test('过期任务和关联反馈物理删除，未过期任务保留；删除失败可重试', async () => {
  const { handleCleanupAnalysisTasks } = require('./cleanup');
  const db = createFakeDb();
  const now = Date.now();
  for (let i = 0; i < 7; i += 1) {
    const id = `task-${i}`;
    await db.collection('analysis_tasks').doc(id).set({ data: { taskId: id, expiresAt: new Date(now + (i === 6 ? 10000 : -10000)) } });
    await db.collection('feedback').doc(id).set({ data: { taskId: id } });
  }
  const result = await handleCleanupAnalysisTasks({ db, now, limit: 2 });
  assert.equal(result.deleted, 6);
  await assert.rejects(db.collection('analysis_tasks').doc('task-0').get());
  await assert.rejects(db.collection('feedback').doc('task-0').get());
  assert.ok((await db.collection('analysis_tasks').doc('task-6').get()).data);
  assert.ok((await db.collection('feedback').doc('task-6').get()).data);
  assert.equal((await handleCleanupAnalysisTasks({ db, now })).examined, 0);
});

test('任务清理失败保留记录，下次触发继续；批次限制后不会跳过剩余任务', async () => {
  const { handleCleanupAnalysisTasks } = require('./cleanup');
  const db = createFakeDb();
  const now = Date.now();
  for (const id of ['a', 'b', 'c']) await db.collection('analysis_tasks').doc(id).set({ data: { expiresAt: new Date(now - 1) } });
  const collection = db.collection;
  let fail = true;
  db.collection = (name) => {
    const original = collection(name);
    if (name !== 'feedback') return original;
    return { ...original, where(query) {
      const q = original.where(query);
      return { ...q, async remove() {
        if (fail && query.taskId === 'a') throw new Error('temporary failure');
        return q.remove();
      } };
    } };
  };
  const first = await handleCleanupAnalysisTasks({ db, now, limit: 2, maxBatches: 1 });
  assert.equal(first.failed, 1);
  assert.equal(first.deleted, 1);
  assert.equal(first.hasMore, true);
  assert.ok((await db.collection('analysis_tasks').doc('a').get()).data);
  assert.ok((await db.collection('analysis_tasks').doc('c').get()).data);
  fail = false;
  assert.equal((await handleCleanupAnalysisTasks({ db, now })).deleted, 2);
});

test('定时函数中图片查询失败也继续清理过期分析任务', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const module = { exports: {} };
  let tasksCalled = false;
  vm.runInNewContext(fs.readFileSync(new URL('../../cloudfunctions/cleanupImageUploads/index.js', import.meta.url), 'utf8'), {
    module, exports: module.exports, console: { log() {}, error() {} },
    require(name) {
      if (name === 'wx-server-sdk') return { init() {}, database() { return {}; } };
      if (name.endsWith('/image-upload')) return { async handleCleanupImageUploads() { throw new Error('query failed'); } };
      return { async handleCleanupAnalysisTasks() { tasksCalled = true; return { ok: true, examined: 1, deleted: 1, failed: 0 }; } };
    },
  });
  const result = await module.exports.main();
  assert.equal(tasksCalled, true);
  assert.equal(result.ok, false);
  assert.equal(result.tasks.deleted, 1);
});
