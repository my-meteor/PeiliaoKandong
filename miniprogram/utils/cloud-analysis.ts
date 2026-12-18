import { IS_LOCAL_MODE } from '../config/env';
import type {
  AnalysisFailure,
  AnalysisFailureCode,
  AnalysisOutcome,
  AnalysisPayload,
  DetailView,
} from './local-analysis';
import type { MatchResult, ParseResult } from '../shared/engine/types';

const CLOUD_TIMEOUT_MS = 12000;

const FAILURE_CODES: AnalysisFailureCode[] = [
  'EMPTY_TEXT',
  'TEXT_TOO_LONG',
  'PARSE_FAILED',
  'LIBRARY_NOT_READY',
  'NETWORK_ERROR',
  'TIMEOUT',
  'CLOUD_NOT_CONFIGURED',
  'DUPLICATE_SUBMIT',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  'INVALID_INPUT',
  'INTERNAL_ERROR',
  'NOT_FOUND',
  'EXPIRED',
];

const LOCAL_FALLBACK_CODES: AnalysisFailureCode[] = [
  'NETWORK_ERROR',
  'TIMEOUT',
  'CLOUD_NOT_CONFIGURED',
  'INTERNAL_ERROR',
  'RATE_LIMITED',
  'LIBRARY_NOT_READY',
];

interface CloudExplainData {
  taskId: string;
  requestId: string;
  textHash: string;
  createdAt: number;
  parse: ParseResult;
  match: MatchResult;
}

interface CloudFailureData {
  ok: false;
  code?: string;
  message?: string;
}

interface CloudDetailData {
  ok: true;
  detail: DetailView;
}

export type CloudDetailOutcome =
  | { ok: true; detail: DetailView }
  | AnalysisFailure;

function normalizeCode(code: string | undefined): AnalysisFailureCode {
  return FAILURE_CODES.indexOf(code as AnalysisFailureCode) >= 0
    ? (code as AnalysisFailureCode)
    : 'INTERNAL_ERROR';
}

function failure(
  code: string | undefined,
  message: string | undefined,
): AnalysisFailure {
  const normalized = normalizeCode(code);
  return {
    ok: false,
    code: normalized,
    message: message || '服务暂时不可用，请稍后重试。',
    canUseLocal: LOCAL_FALLBACK_CODES.indexOf(normalized) >= 0,
  };
}

function networkFailure(error: unknown): AnalysisFailure {
  const details = error as { errMsg?: string; message?: string } | undefined;
  const message = String(details?.errMsg || details?.message || '');
  if (/timeout|超时/i.test(message)) {
    return failure('TIMEOUT', '请求超时，请重试或改用本地核对。');
  }
  if (/env\b|environment|云环境|未初始化|not initialized/i.test(message)) {
    return failure('CLOUD_NOT_CONFIGURED', '云环境未配置，可改用本地核对。');
  }
  return failure('NETWORK_ERROR', '网络异常，请检查网络后重试或改用本地核对。');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('TIMEOUT'));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function requestCloudAnalysis(
  text: string,
  requestId: string,
  timeoutMs = CLOUD_TIMEOUT_MS,
): Promise<AnalysisOutcome> {
  if (IS_LOCAL_MODE) {
    return failure('CLOUD_NOT_CONFIGURED', '云环境未配置，请使用本地核对。');
  }

  try {
    const response = await withTimeout(
      wx.cloud.callFunction({
        name: 'explainIngredients',
        data: { text, requestId },
      }),
      timeoutMs,
    );

    const result = response.result as
      | (CloudExplainData & { ok: true })
      | CloudFailureData
      | undefined;

    if (!result || result.ok !== true) {
      const failed = result as CloudFailureData | undefined;
      return failure(failed?.code, failed?.message);
    }

    if (!result.taskId || !result.parse || !result.match) {
      return failure(
        'INTERNAL_ERROR',
        '云端返回结果不完整，请重试或改用本地核对。',
      );
    }

    return {
      ok: true,
      analysis: {
        text: text.trim(),
        taskId: result.taskId,
        requestId: result.requestId,
        textHash: result.textHash,
        createdAt: result.createdAt,
        parse: result.parse,
        match: result.match,
      } as AnalysisPayload,
    };
  } catch (error) {
    console.error('[cloud-analysis] callFunction failed', error);
    return networkFailure(error);
  }
}

export async function requestCloudDetail(
  taskId: string,
  nodeId: string,
): Promise<CloudDetailOutcome> {
  if (IS_LOCAL_MODE) {
    return failure('CLOUD_NOT_CONFIGURED', '云环境未配置，请使用本地核对。');
  }

  try {
    const response = await withTimeout(
      wx.cloud.callFunction({
        name: 'getIngredientDetail',
        data: { taskId, nodeId },
      }),
      CLOUD_TIMEOUT_MS,
    );

    const result = response.result as
      | CloudDetailData
      | CloudFailureData
      | undefined;

    if (!result || result.ok !== true || !result.detail) {
      const failed = result as CloudFailureData | undefined;
      return failure(failed?.code, failed?.message);
    }

    return { ok: true, detail: result.detail };
  } catch (error) {
    console.error('[cloud-analysis] detail call failed', error);
    return networkFailure(error);
  }
}
