import type { ProviderError, ProviderErrorKind } from '@huaye/shared';

/**
 * 适配器内部用来携带已归一化错误的异常。
 * 为什么不直接 throw ProviderError 对象：普通对象没有堆栈，且 normalizeError 需要可靠地识别"已经归一化过"的错误。
 */
export class ProviderException extends Error {
  readonly error: ProviderError;
  constructor(error: ProviderError, options?: { cause?: unknown }) {
    super(error.message, options);
    this.name = 'ProviderException';
    this.error = error;
  }
}

export function providerError(
  kind: ProviderErrorKind,
  message: string,
  extra: { status?: number; retryable?: boolean } = {},
): ProviderError {
  const err: ProviderError = { kind, message, retryable: extra.retryable ?? defaultRetryable(kind) };
  if (extra.status !== undefined) err.status = extra.status;
  return err;
}

function defaultRetryable(kind: ProviderErrorKind): boolean {
  return kind === 'rate_limit' || kind === 'server' || kind === 'network';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

const CONTEXT_LENGTH_RE =
  /context[_ ]length|context window|maximum context|prompt is too long|too many tokens|input token count.*exceeds|exceeds the maximum number of tokens|maximum number of tokens|reduce the length of the messages|context_length_exceeded|input is too long|request too large for model/i;

const INVALID_KEY_RE = /api key not valid|api_key_invalid|invalid api key|incorrect api key/i;

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
]);

/** 三家 SDK 的取消异常名各不相同，统一按名字识别以免 import SDK 类造成耦合。 */
function isAbortLike(e: unknown): boolean {
  if (!isRecord(e)) return false;
  const name = str(e.name) ?? '';
  return name === 'AbortError' || name === 'APIUserAbortError';
}

function isNetworkLike(e: unknown, depth = 0): boolean {
  if (!isRecord(e) || depth > 4) return false;
  const name = str(e.name) ?? '';
  if (name === 'APIConnectionError' || name === 'APIConnectionTimeoutError' || name === 'FetchError') return true;
  const code = str(e.code);
  if (code && NETWORK_CODES.has(code)) return true;
  const message = str(e.message) ?? '';
  if (name === 'TypeError' && /fetch failed|failed to fetch|network|socket|terminated/i.test(message)) return true;
  // undici 把底层 socket 错误挂在 cause 上，需要向下追溯
  return isNetworkLike(e.cause, depth + 1);
}

function extractStatus(e: Record<string, unknown>): number | undefined {
  const s = e.status ?? e.statusCode;
  if (typeof s === 'number' && s >= 100 && s < 600) return s;
  // Gemini 的流内错误：{ error: { code: 429 } }
  if (isRecord(e.error) && typeof e.error.code === 'number') return e.error.code;
  return undefined;
}

/** 从错误体里挖出最有用的那句话；Gemini 的 ApiError.message 是整段 JSON。 */
function extractMessage(e: Record<string, unknown>): string {
  const body = e.error;
  if (isRecord(body)) {
    const inner = isRecord(body.error) ? body.error : body;
    const m = str(inner.message);
    if (m) return m;
  }
  const raw = str(e.message) ?? String(e);
  const jsonMsg = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
  if (jsonMsg?.[1]) {
    try {
      return JSON.parse(`"${jsonMsg[1]}"`) as string;
    } catch {
      return jsonMsg[1];
    }
  }
  return raw;
}

/** Anthropic 流内 `event: error` 没有 HTTP 状态码，只有 error.type。 */
function extractErrorType(e: Record<string, unknown>): string | undefined {
  const body = e.error;
  if (!isRecord(body)) return undefined;
  if (isRecord(body.error)) return str(body.error.type) ?? str(body.error.code);
  return str(body.type) ?? str(body.code);
}

function kindFromType(type: string): ProviderErrorKind | undefined {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
    case 'invalid_api_key':
      return 'auth';
    case 'rate_limit_error':
    case 'rate_limit_exceeded':
    case 'RESOURCE_EXHAUSTED':
      return 'rate_limit';
    case 'overloaded_error':
    case 'api_error':
    case 'server_error':
    case 'INTERNAL':
    case 'UNAVAILABLE':
      return 'server';
    case 'context_length_exceeded':
      return 'context_length';
    case 'invalid_request_error':
    case 'INVALID_ARGUMENT':
    case 'not_found_error':
      return 'invalid_request';
    default:
      return undefined;
  }
}

/** 把任意异常（SDK 错误、fetch 错误、取消、我们自己的 ProviderException）归一化为 ProviderError。 */
export function normalizeError(e: unknown): ProviderError {
  if (e instanceof ProviderException) return e.error;
  if (isAbortLike(e)) return providerError('cancelled', '请求已取消', { retryable: false });
  if (!isRecord(e)) return providerError('unknown', String(e), { retryable: false });

  const status = extractStatus(e);
  const message = extractMessage(e);
  const type = extractErrorType(e);

  if (status === undefined && isNetworkLike(e)) {
    return providerError('network', message || '网络错误', { retryable: true });
  }

  // 上下文超长通常以 400 返回，必须在通用 4xx 分支之前识别
  if (type === 'context_length_exceeded' || ((status === undefined || status === 400 || status === 413) && CONTEXT_LENGTH_RE.test(message))) {
    return providerError('context_length', message, { status, retryable: false });
  }

  if (status !== undefined) {
    // Gemini 的无效 key 是 400 INVALID_ARGUMENT，按状态码会被误判成请求错误
    if (status === 401 || status === 403 || (status === 400 && INVALID_KEY_RE.test(message))) {
      return providerError('auth', message, { status, retryable: false });
    }
    if (status === 429) {
      // OpenAI 的额度耗尽也是 429，但重试无意义
      const quota = type === 'insufficient_quota' || /insufficient_quota|exceeded your current quota|billing/i.test(message);
      return providerError('rate_limit', message, { status, retryable: !quota });
    }
    if (status === 408) return providerError('network', message, { status, retryable: true });
    if (status >= 500) return providerError('server', message, { status, retryable: true });
    if (status >= 400) return providerError('invalid_request', message, { status, retryable: false });
  }

  if (type) {
    const kind = kindFromType(type);
    if (kind) return providerError(kind, message, { status });
  }

  if (isNetworkLike(e)) return providerError('network', message || '网络错误', { retryable: true });
  return providerError('unknown', message, { status, retryable: false });
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    const v = (headers as { get(n: string): string | null }).get(name);
    return v ?? undefined;
  }
  if (isRecord(headers)) {
    const v = headers[name] ?? headers[name.toLowerCase()];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

/**
 * 读取服务端建议的重试等待时间（毫秒）。
 * 支持 `retry-after-ms`、`retry-after`（秒或 HTTP 日期）以及 Gemini 错误体里的 RetryInfo.retryDelay。
 */
export function getRetryAfterMs(e: unknown, now: number = Date.now()): number | undefined {
  if (!isRecord(e)) return undefined;
  const headers = e.headers;
  const ms = headerValue(headers, 'retry-after-ms');
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms));
  const ra = headerValue(headers, 'retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const date = Date.parse(ra);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const raw = str(e.message);
  const delay = raw ? /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(raw) : null;
  if (delay?.[1]) return Number(delay[1]) * 1000;
  return undefined;
}
