import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export type EvalProtocol = 'openai' | 'anthropic' | 'gemini';

export interface Endpoint {
  protocol: EvalProtocol;
  apiKey: string;
  baseURL?: string;
  model: string;
}

const DEFAULT_MODELS: Record<EvalProtocol, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-haiku-4-5',
  gemini: 'gemini-2.5-flash',
};

/**
 * 读取 .env 并与 process.env 合并，.env 优先：开发机的 shell 里常残留别的工具设置的
 * ANTHROPIC_BASE_URL 等变量，若让它们覆盖 .env，评测会悄悄打到错误的端点上。
 */
export function loadEnv(envFile: string): { vars: Record<string, string | undefined>; loadedFrom: string | null } {
  const merged: Record<string, string | undefined> = { ...process.env };
  if (!existsSync(envFile)) return { vars: merged, loadedFrom: null };
  const parsed = parseEnv(readFileSync(envFile, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) if (v !== undefined) merged[k] = v;
  return { vars: merged, loadedFrom: envFile };
}

export function resolveEndpoint(
  protocol: EvalProtocol,
  vars: Record<string, string | undefined>,
  overrides: { model?: string; baseURL?: string },
): Endpoint {
  const prefix = protocol.toUpperCase();
  const apiKey = vars[`${prefix}_API_KEY`]?.trim();
  if (!apiKey) throw new Error(`缺少 ${prefix}_API_KEY（在仓库根目录 .env 或环境变量中配置）`);
  const baseURL = overrides.baseURL ?? (vars[`${prefix}_BASE_URL`]?.trim() || undefined);
  const model = overrides.model ?? (vars[`${prefix}_MODEL`]?.trim() || DEFAULT_MODELS[protocol]);
  return { protocol, apiKey, model, ...(baseURL ? { baseURL } : {}) };
}

/** 结果文件和终端输出里只出现主机名，避免把带 token 的 URL 或路径细节写出去。 */
export function describeEndpoint(e: Endpoint): string {
  let host = '(official)';
  if (e.baseURL) {
    try {
      host = new URL(e.baseURL).host;
    } catch {
      host = '(invalid base url)';
    }
  }
  return `${e.protocol} · ${e.model} · ${host}`;
}
