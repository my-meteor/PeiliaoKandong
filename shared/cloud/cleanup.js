'use strict';

/** 按稳定游标分页；单条失败不中断整批，每次调用限制工作量和时间。 */
async function processExpired(options) {
  const { db, now, collection, process } = options;
  const limit = Math.max(1, Math.min(options.limit || 50, 100));
  const maxBatches = options.maxBatches || 5;
  const deadline = Date.now() + (options.maxDurationMs || 1800);
  let cursor = '';
  let examined = 0;
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const filter = Object.assign({ expiresAt: db.command.lt(new Date(now)) }, options.filter);
    if (cursor) filter._id = db.command.gt(cursor);
    const result = await db.collection(collection).where(filter)
      .orderBy('_id', 'asc').limit(limit).get();
    const documents = result.data || [];
    for (let index = 0; index < documents.length; index += 5) {
      if (Date.now() >= deadline) return { ok: true, examined, deleted, failed: examined - deleted, hasMore: true };
      const outcomes = await Promise.all(documents.slice(index, index + 5).map(async (document) => {
        try { return await process(document); } catch { return false; }
      }));
      examined += outcomes.length;
      deleted += outcomes.filter(Boolean).length;
    }
    if (documents.length < limit) return { ok: true, examined, deleted, failed: examined - deleted, hasMore: false };
    cursor = documents[documents.length - 1]._id;
  }
  return { ok: true, examined, deleted, failed: examined - deleted, hasMore: true };
}

async function handleCleanupAnalysisTasks(options) {
  const { db, now } = options;
  return processExpired(Object.assign({}, options, {
    collection: 'analysis_tasks',
    async process(document) {
      // 先删除关联反馈；失败时保留任务，供下一轮重试。
      await db.collection('feedback').where({ taskId: document.taskId || document._id }).remove();
      await db.collection('analysis_tasks').doc(document._id).remove();
      return true;
    },
  }));
}

module.exports = { processExpired, handleCleanupAnalysisTasks };
