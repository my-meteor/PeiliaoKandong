'use strict';

const utils = require('./utils');

async function getStoredTask(collection, taskId) {
  try {
    const result = await collection.doc(taskId).get();
    return result && result.data ? result.data : null;
  } catch {
    return null;
  }
}

async function handleExplain({ db, engine, openid, event, now }) {
  if (!openid) {
    return utils.fail('UNAUTHORIZED', '无法确认用户身份');
  }

  const input = utils.validateExplainInput(event);
  if (!input.ok) return input;

  const { text, requestId } = input;
  const taskId = utils.taskDocumentId(openid, requestId);
  const collection = db.collection('analysis_tasks');

  const existing = await getStoredTask(collection, taskId);
  if (existing) {
    if (existing.textHash !== engine.hashText(text)) return utils.fail('DUPLICATE_SUBMIT', '该请求已用于另一段文字，请重新提交');
    if (new Date(existing.expiresAt).getTime() <= (typeof now === 'number' ? now : Date.now())) return utils.fail('EXPIRED', '该分析记录已过期，请重新解读');
    return utils.ok(utils.buildTaskResponse(existing));
  }

  const createdAtMs = typeof now === 'number' ? now : Date.now();
  const since = new Date(createdAtMs - utils.RATE_LIMIT_WINDOW_MS);
  const recent = await collection
    .where({ openid, createdAt: db.command.gte(since) })
    .count();
  if (recent.total >= utils.RATE_LIMIT_MAX) {
    return utils.fail('RATE_LIMITED', '操作过于频繁，请稍后再试');
  }

  const library = await utils.loadApprovedIngredients(db);
  if (library.length === 0) {
    return utils.fail('LIBRARY_NOT_READY', '解释库未初始化，请稍后重试');
  }

  let parse;
  let match;
  try {
    parse = engine.parseIngredients({ text });
    match = engine.matchIngredients({ nodes: parse.nodes, library });
  } catch {
    return utils.fail('PARSE_FAILED', '解析失败，请核对文字后重试');
  }

  const textHash = engine.hashText(text);
  const taskDocument = {
    taskId,
    openid,
    requestId,
    textHash,
    textLength: text.length,
    createdAt: db.serverDate(),
    createdAtMs,
    expiresAt: new Date(createdAtMs + utils.TASK_TTL_MS),
    parseSummary: parse.stats,
    matchSummary: match.summary,
    result: { parse, match },
  };

  await collection.doc(taskId).set({ data: taskDocument });

  utils.safeLog({
    taskId,
    total: match.summary.totalIngredients,
    matched: match.summary.matchedCount,
    notFound: match.summary.notFoundCount,
    ambiguous: match.summary.ambiguousCount,
  });

  return utils.ok({
    taskId,
    requestId,
    textHash,
    createdAt: createdAtMs,
    parse,
    match,
  });
}

module.exports = { handleExplain };
