'use strict';

const utils = require('./utils');

async function handleDetail({ db, openid, event, now }) {
  if (!openid) {
    return utils.fail('UNAUTHORIZED', '无法确认用户身份');
  }

  const taskId =
    event && typeof event.taskId === 'string' ? event.taskId.trim() : '';
  const nodeId =
    event && typeof event.nodeId === 'string' ? event.nodeId.trim() : '';
  if (!taskId || !nodeId) {
    return utils.fail('INVALID_INPUT', '缺少任务或成分标识');
  }

  let task = null;
  try {
    const result = await db.collection('analysis_tasks').doc(taskId).get();
    task = result && result.data ? result.data : null;
  } catch {
    return utils.fail('NOT_FOUND', '没有找到该分析记录');
  }

  // 不向其他用户暴露任务是否存在。
  if (!task || task.openid !== openid) {
    return utils.fail('NOT_FOUND', '没有找到该分析记录');
  }

  const expiresAt =
    task.expiresAt instanceof Date
      ? task.expiresAt.getTime()
      : new Date(task.expiresAt).getTime();
  const nowMs = typeof now === 'number' ? now : Date.now();
  if (Number.isFinite(expiresAt) && expiresAt < nowMs) {
    return utils.fail('EXPIRED', '该分析记录已过期，请重新解读');
  }

  const matches =
    (task.result && task.result.match && task.result.match.matches) || [];
  const match = matches.find((item) => item.nodeId === nodeId);
  if (!match) {
    return utils.fail('NOT_FOUND', '没有找到该成分');
  }

  if (!match.entry) {
    return utils.ok({ detail: utils.buildDetailPayload(match, []) });
  }

  const sourceIds = (match.entry.sourceRefs || []).map((ref) => ref.sourceId);
  if (sourceIds.length === 0) {
    return utils.ok({ detail: utils.buildDetailPayload(match, []) });
  }

  const sources = await utils.loadSources(db, sourceIds);
  return utils.ok({ detail: utils.buildDetailPayload(match, sources) });
}

module.exports = { handleDetail };
