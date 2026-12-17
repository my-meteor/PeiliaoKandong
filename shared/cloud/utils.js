'use strict';

const crypto = require('crypto');

const MAX_TEXT_LENGTH = 2000;
const MAX_REQUEST_ID_LENGTH = 100;
const MIN_REQUEST_ID_LENGTH = 8;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 10;
const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function ok(data) {
  return Object.assign({ ok: true }, data || {});
}

function fail(code, message) {
  return { ok: false, code, message };
}

function getOpenId(cloud) {
  const context = cloud.getWXContext ? cloud.getWXContext() : null;
  return context && context.OPENID ? context.OPENID : '';
}

function validateExplainInput(event) {
  const text = event && typeof event.text === 'string' ? event.text.trim() : '';
  const requestId =
    event && typeof event.requestId === 'string' ? event.requestId.trim() : '';

  if (text === '') {
    return fail('EMPTY_TEXT', '请先粘贴或输入配料文字');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return fail('TEXT_TOO_LONG', `文字超过 ${MAX_TEXT_LENGTH} 字，请分段核对`);
  }
  if (
    requestId.length < MIN_REQUEST_ID_LENGTH ||
    requestId.length > MAX_REQUEST_ID_LENGTH
  ) {
    return fail('INVALID_INPUT', '缺少有效的请求编号');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(requestId)) {
    return fail('INVALID_INPUT', '请求编号格式不正确');
  }

  return { ok: true, text, requestId };
}

/** 同一用户 + 同一请求编号生成固定任务 ID，用于幂等。 */
function taskDocumentId(openid, requestId) {
  return crypto
    .createHash('sha256')
    .update(`${openid}:${requestId}`)
    .digest('hex')
    .slice(0, 32);
}

function mapIngredientDoc(doc) {
  return {
    id: doc.id || doc._id,
    standardName: doc.standardName,
    aliases: doc.aliases || [],
    category: doc.category,
    plainExplanation: doc.plainExplanation,
    commonUses: doc.commonUses,
    conditions: doc.conditions,
    sourceRefs: doc.sourceRefs || [],
    status: doc.status,
    reviewMethod: doc.reviewMethod,
    version: doc.version,
    updatedAt: doc.updatedAt,
  };
}

async function loadApprovedIngredients(db) {
  const pageSize = 100;
  const items = [];
  for (let offset = 0; ; offset += pageSize) {
    let query = db.collection('ingredients').where({ status: 'approved' });
    if (offset > 0) query = query.skip(offset);
    const result = await query.limit(pageSize).get();
    const page = result.data || [];
    items.push(...page);
    if (page.length < pageSize) break;
  }
  return items.map(mapIngredientDoc);
}

function mapSourceDoc(doc) {
  return {
    id: doc.id || doc._id,
    title: doc.title,
    issuer: doc.issuer,
    url: doc.url,
    publishedAt: doc.publishedAt,
    effectiveAt: doc.effectiveAt || '',
    note: doc.note || '',
  };
}

async function loadSources(db, sourceIds) {
  let query = db.collection('sources');
  if (Array.isArray(sourceIds) && sourceIds.length > 0) {
    query = query.where({ _id: db.command.in(sourceIds) });
  }
  const result = await query.limit(100).get();
  return (result.data || []).map(mapSourceDoc);
}

function toDateMs(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function buildTaskResponse(task) {
  const result = task.result || {};
  return {
    taskId: task.taskId,
    requestId: task.requestId,
    textHash: task.textHash,
    createdAt: task.createdAtMs || toDateMs(task.createdAt),
    parse: result.parse,
    match: result.match,
  };
}

function candidateText(match) {
  const candidates = match && Array.isArray(match.candidates) ? match.candidates : [];
  return candidates.map((candidate) => candidate.standardName).join('、');
}

function emptyDetail(message) {
  return {
    found: false,
    hasEntry: false,
    name: '',
    rawText: '',
    standardName: '',
    matchedBy: '',
    explanation: '',
    commonUses: '',
    conditions: '',
    statusLabel: '',
    reviewMethod: '',
    version: '',
    updatedAt: '',
    message,
    candidateText: '',
    sources: [],
    needsReview: false,
  };
}

function buildDetailPayload(match, sources) {
  if (!match) {
    return emptyDetail('没有找到该成分的解读结果');
  }

  if (!match.entry) {
    return {
      found: true,
      hasEntry: false,
      name: match.name,
      rawText: match.rawText,
      standardName: '',
      matchedBy: '',
      explanation: '',
      commonUses: '',
      conditions: '',
      statusLabel: '',
      reviewMethod: '',
      version: '',
      updatedAt: '',
      message: match.message || '',
      candidateText: candidateText(match),
      sources: [],
      needsReview: Boolean(match.needsReview),
    };
  }

  const entry = match.entry;
  const sourceList = Array.isArray(sources) ? sources : [];
  const sourceViews = (entry.sourceRefs || []).map((ref, index) => {
    const source = sourceList.find((item) => item.id === ref.sourceId) || null;
    const publishedAt = source ? source.publishedAt : '';
    const effectiveAt = source ? source.effectiveAt : '';
    const dateParts = [];
    if (publishedAt) dateParts.push(`发布：${publishedAt}`);
    if (effectiveAt) dateParts.push(`实施：${effectiveAt}`);

    return {
      key: `${ref.sourceId}-${index}`,
      title: source ? source.title : ref.sourceId,
      issuer: source ? source.issuer : '来源信息缺失',
      publishedAt,
      effectiveAt,
      dateText: dateParts.join(' · '),
      section: ref.section,
      url: source ? source.url : '',
      note: source ? source.note : '',
    };
  });

  return {
    found: true,
    hasEntry: true,
    name: match.name,
    rawText: match.rawText,
    standardName: entry.standardName,
    matchedBy:
      match.method === 'alias'
        ? `已审核别名“${match.matchedAlias}”`
        : '标准名称精确匹配',
    explanation: entry.plainExplanation,
    commonUses: entry.commonUses,
    conditions: entry.conditions,
    statusLabel: '来源核对通过',
    reviewMethod: entry.reviewMethod,
    version: entry.version,
    updatedAt: entry.updatedAt,
    message: '',
    candidateText: '',
    sources: sourceViews,
    needsReview: Boolean(match.needsReview),
  };
}

/** 日志只允许任务 ID、数量与错误码，不记录配料文字或用户标识。 */
function safeLog(fields) {
  const allowed = ['taskId', 'total', 'matched', 'notFound', 'ambiguous', 'code'];
  const output = {};
  for (const key of allowed) {
    if (fields && fields[key] !== undefined) output[key] = fields[key];
  }
  console.log(JSON.stringify(output));
}

module.exports = {
  MAX_TEXT_LENGTH,
  MAX_REQUEST_ID_LENGTH,
  MIN_REQUEST_ID_LENGTH,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX,
  TASK_TTL_MS,
  ok,
  fail,
  getOpenId,
  validateExplainInput,
  taskDocumentId,
  loadApprovedIngredients,
  loadSources,
  buildTaskResponse,
  buildDetailPayload,
  emptyDetail,
  safeLog,
};
