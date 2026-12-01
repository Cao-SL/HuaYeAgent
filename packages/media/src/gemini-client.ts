import type { ProviderConfig } from '@huaye/shared';
import { GoogleGenAI } from '@google/genai';
import type { MediaGeneratorOptions } from './types';
import { errorFromResponse, joinUrl, readJson } from './util';

export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';
/** predict / predictLongRunning 在 Gemini API 官方 REST 文档中使用 v1beta。 */
export const GEMINI_REST_API_VERSION = 'v1beta';

/**
 * 把用户填写的 baseURL 拆成 SDK 需要的 baseUrl + apiVersion。
 * 用户常把 `/v1beta` 一起填进来，而 SDK 会自己拼接版本号，不拆会变成 `/v1beta/v1beta`。
 */
export function splitGeminiBaseUrl(baseURL: string | undefined): { baseUrl?: string; apiVersion?: string } {
  if (!baseURL) return {};
  const trimmed = baseURL.replace(/\/+$/, '');
  const m = /^(.*?)\/(v\d+(?:alpha|beta)?\d*)$/.exec(trimmed);
  if (m) return { baseUrl: m[1], apiVersion: m[2] };
  return { baseUrl: trimmed };
}

export function createGeminiClient(config: ProviderConfig, opts: MediaGeneratorOptions): GoogleGenAI {
  const { baseUrl, apiVersion } = splitGeminiBaseUrl(config.baseURL);
  return new GoogleGenAI({
    apiKey: config.apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      ...(baseUrl ? { baseUrl } : {}),
      ...(config.extraHeaders ? { headers: config.extraHeaders } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    },
  });
}

/**
 * 直接调用 Gemini REST 接口。
 * 用于 @google/genai 3.x 已不再支持 Gemini API（仅支持 Vertex）的 Imagen `:predict` 与 Veo `:predictLongRunning`。
 */
export class GeminiRest {
  private readonly base: string;
  private readonly version: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: ProviderConfig,
    opts: MediaGeneratorOptions,
  ) {
    const { baseUrl, apiVersion } = splitGeminiBaseUrl(config.baseURL);
    this.base = baseUrl ?? GEMINI_DEFAULT_BASE_URL;
    this.version = apiVersion ?? GEMINI_REST_API_VERSION;
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** `path` 相对于 `{base}/{version}/`，如 `models/x:predict` 或 operation name。 */
  url(path: string): string {
    return joinUrl(joinUrl(this.base, this.version), path);
  }

  headers(json = true): Record<string, string> {
    return {
      ...this.config.extraHeaders,
      ...(json ? { 'content-type': 'application/json' } : {}),
      'x-goog-api-key': this.config.apiKey,
    };
  }

  async call(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: unknown): Promise<Record<string, unknown>> {
    const res = await this.fetchFn(this.url(path), {
      method,
      headers: this.headers(body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw await errorFromResponse(res);
    const json = await readJson(res);
    return json != null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  }

  /** 只把 API Key 发给 Gemini 自己的域名（或用户配置的中转地址），避免泄露给任意 URL。 */
  isTrustedUrl(uri: string): boolean {
    try {
      const host = new URL(uri).host;
      return host === new URL(this.base).host || host.endsWith('.googleapis.com');
    } catch {
      return false;
    }
  }
}
