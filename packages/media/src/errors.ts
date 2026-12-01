import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from 'openai';

export type MediaErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'content_policy'
  | 'invalid_request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'cancelled';

const DEFAULT_MESSAGES: Record<MediaErrorKind, string> = {
  auth: 'API Key 无效或没有权限，请检查服务商配置',
  rate_limit: '请求过于频繁或额度不足，请稍后再试',
  content_policy: '提示词或参考图触发了服务商的内容安全策略，请修改后重试',
  invalid_request: '请求参数无效',
  server: '服务商返回了错误，请稍后再试',
  network: '网络连接失败，请检查网络或代理设置',
  timeout: '生成超时',
  cancelled: '已取消生成',
};

const RETRYABLE: ReadonlySet<MediaErrorKind> = new Set(['rate_limit', 'server', 'network', 'timeout']);

export interface MediaGenerationErrorOptions {
  status?: number;
  /** 服务商返回的原始错误信息（英文），便于排查 */
  providerMessage?: string;
  cause?: unknown;
}

export class MediaGenerationError extends Error {
  readonly kind: MediaErrorKind;
  readonly status?: number;
  readonly providerMessage?: string;
  readonly retryable: boolean;

  constructor(kind: MediaErrorKind, message?: string, opts: MediaGenerationErrorOptions = {}) {
    super(message ?? DEFAULT_MESSAGES[kind], opts.cause === undefined ? undefined : { cause: opts.cause });
    // 取消时沿用 DOM 约定的 AbortError 名称，调用方用 `err.name === 'AbortError'` 也能识别。
    this.name = kind === 'cancelled' ? 'AbortError' : 'MediaGenerationError';
    this.kind = kind;
    this.status = opts.status;
    this.providerMessage = opts.providerMessage;
    this.retryable = RETRYABLE.has(kind);
  }
}

export function isMediaGenerationError(err: unknown): err is MediaGenerationError {
  return err instanceof MediaGenerationError;
}

export function cancelledError(cause?: unknown): MediaGenerationError {
  return new MediaGenerationError('cancelled', undefined, { cause });
}

export function timeoutError(timeoutMs: number): MediaGenerationError {
  return new MediaGenerationError('timeout', `生成超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw cancelledError(signal.reason);
}

/**
 * 内容安全拒绝的识别规则。覆盖 OpenAI（content_policy_violation / moderation_blocked / safety system）、
 * Gemini（SAFETY / IMAGE_SAFETY / PROHIBITED_CONTENT / RAI 过滤）与 Sora 的常见措辞。
 */
const CONTENT_POLICY_RE =
  /content[_ ]?policy|moderation[_ ]?blocked|safety[_ ]system|safety (?:filter|setting|polic|guideline)|usage (?:guidelines|polic)|responsible ai|\brai\b|raiMediaFiltered|image_safety|prohibited_content|\bblocklist\b|\bspii\b|violat\w* (?:our|the|its|openai's)? ?[\w ]{0,30}polic/i;

export function looksLikeContentPolicy(text: string | undefined): boolean {
  return !!text && CONTENT_POLICY_RE.test(text);
}

/** 按 HTTP 状态码与服务商错误文本归类。 */
export function errorFromHttp(status: number, providerMessage: string | undefined): MediaGenerationError {
  const msg = providerMessage?.trim() || undefined;
  const opts = { status, providerMessage: msg };
  if (status !== 401 && looksLikeContentPolicy(msg)) {
    return new MediaGenerationError('content_policy', undefined, opts);
  }
  if (status === 401 || status === 403) return new MediaGenerationError('auth', undefined, opts);
  if (status === 429) return new MediaGenerationError('rate_limit', undefined, opts);
  if (status === 408) return new MediaGenerationError('timeout', undefined, opts);
  if (status >= 500) return new MediaGenerationError('server', withDetail(DEFAULT_MESSAGES.server, msg), opts);
  return new MediaGenerationError('invalid_request', withDetail(DEFAULT_MESSAGES.invalid_request, msg), opts);
}

function withDetail(base: string, detail: string | undefined): string {
  return detail ? `${base}：${truncate(detail, 300)}` : base;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** 从各种错误体中提取可读信息：`{error:{message}}`、`{message}`、JSON 字符串或纯文本。 */
export function extractProviderMessage(body: unknown): string | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (trimmed.startsWith('{')) {
      try {
        return extractProviderMessage(JSON.parse(trimmed) as unknown) ?? trimmed;
      } catch {
        return trimmed;
      }
    }
    return trimmed || undefined;
  }
  if (typeof body !== 'object') return String(body);
  const rec = body as Record<string, unknown>;
  if ('error' in rec && rec.error != null) {
    const inner = extractProviderMessage(rec.error);
    const code = typeof rec.error === 'object' ? (rec.error as Record<string, unknown>).code : undefined;
    const status = typeof rec.error === 'object' ? (rec.error as Record<string, unknown>).status : undefined;
    const tag = [code, status].filter((v) => typeof v === 'string').join(' ');
    return tag && inner && !inner.includes(tag) ? `${tag}: ${inner}` : inner;
  }
  if (typeof rec.message === 'string') {
    const code = typeof rec.code === 'string' ? rec.code : undefined;
    return code && !rec.message.includes(code) ? `${code}: ${rec.message}` : rec.message;
  }
  return undefined;
}

function isAbortLike(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'AbortError' || err instanceof APIUserAbortError;
}

/**
 * 把 SDK / fetch 抛出的任意错误统一成 MediaGenerationError。
 * `signal` 用于区分"用户取消"与"超时中止"等其他中止。
 */
export function toMediaError(err: unknown, signal?: AbortSignal): MediaGenerationError {
  if (err instanceof MediaGenerationError) return err;
  if (signal?.aborted) return cancelledError(err);
  if (isAbortLike(err)) return cancelledError(err);
  if (err instanceof APIConnectionTimeoutError) {
    return new MediaGenerationError('timeout', '请求服务商超时', { cause: err });
  }
  if (err instanceof APIConnectionError) {
    return new MediaGenerationError('network', undefined, { cause: err, providerMessage: err.message });
  }
  if (err instanceof APIError) {
    const providerMessage = extractProviderMessage(err.error) ?? err.message;
    const code = typeof err.code === 'string' ? err.code : undefined;
    const text = code && !providerMessage.includes(code) ? `${code}: ${providerMessage}` : providerMessage;
    if (typeof err.status === 'number') {
      const mapped = errorFromHttp(err.status, text);
      return new MediaGenerationError(mapped.kind, mapped.message, {
        status: err.status,
        providerMessage: text,
        cause: err,
      });
    }
    return new MediaGenerationError(looksLikeContentPolicy(text) ? 'content_policy' : 'server', undefined, {
      providerMessage: text,
      cause: err,
    });
  }
  if (err instanceof Error) {
    // @google/genai 的 ApiError：status 为数字，message 为 JSON 字符串的错误体。
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') {
      const mapped = errorFromHttp(status, extractProviderMessage(err.message));
      return new MediaGenerationError(mapped.kind, mapped.message, {
        status,
        providerMessage: mapped.providerMessage,
        cause: err,
      });
    }
    if (err.name === 'TimeoutError') {
      return new MediaGenerationError('timeout', '请求服务商超时', { cause: err });
    }
    // Node fetch 的网络失败表现为 TypeError('fetch failed')
    if (err instanceof TypeError && /fetch|network|socket|ECONN|ENOTFOUND|ETIMEDOUT/i.test(`${err.message} ${String(err.cause)}`)) {
      return new MediaGenerationError('network', undefined, { cause: err, providerMessage: err.message });
    }
    if (looksLikeContentPolicy(err.message)) {
      return new MediaGenerationError('content_policy', undefined, { cause: err, providerMessage: err.message });
    }
    return new MediaGenerationError('server', withDetail(DEFAULT_MESSAGES.server, err.message), {
      cause: err,
      providerMessage: err.message,
    });
  }
  return new MediaGenerationError('server', withDetail(DEFAULT_MESSAGES.server, String(err)));
}
