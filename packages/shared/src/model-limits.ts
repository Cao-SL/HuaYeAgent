import { z } from 'zod';

/**
 * 上下文窗口 / 最大输出的自动值从哪来。界面据此提示用户哪些数字可信、哪些只是兜底：
 * - provider：服务商的模型清单（Anthropic、Gemini 会给）
 * - suffix：模型名里写明的，如 `…@300k`、`…-32k`、`…[1m]`
 * - builtin：内置模型表
 * - inferred：按命名规律推断
 * - default：认不出时的兜底值
 */
export type ModelLimitSource = 'provider' | 'suffix' | 'builtin' | 'inferred' | 'default';
export const MODEL_LIMIT_SOURCES: readonly ModelLimitSource[] = ['provider', 'suffix', 'builtin', 'inferred', 'default'];

/** 用户手动修正的上限；未设置的字段跟随自动值。 */
export interface ModelLimitOverrides {
  contextWindow?: number;
  maxOutputTokens?: number;
}

/** 上下限只为挡住手误：太小会每轮都压缩，太大远超任何现有模型。 */
export const CONTEXT_WINDOW_MIN = 1_000;
export const CONTEXT_WINDOW_MAX = 20_000_000;
export const MAX_OUTPUT_MIN = 256;
export const MAX_OUTPUT_MAX = 2_000_000;

export const modelLimitOverridesSchema = z
  .object({
    contextWindow: z.number().int().min(CONTEXT_WINDOW_MIN).max(CONTEXT_WINDOW_MAX).optional(),
    maxOutputTokens: z.number().int().min(MAX_OUTPUT_MIN).max(MAX_OUTPUT_MAX).optional(),
  })
  .strict();

const UNIT: Record<string, number> = { '': 1, k: 1_000, m: 1_000_000 };

/**
 * 解析 `300k`、`1m`、`1.5M`、`300000`、`1,000,000` 这类写法；认不出返回 undefined。
 * k / m 按十进制换算：`256k` 有时指 262144，取小的那个更安全，宁可早点压缩也不要超限报错。
 */
export function parseTokenCount(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim().replace(/[,_\s](?=\d)/g, ''));
  if (!m) return undefined;
  const n = Math.round(Number(m[1]) * UNIT[m[2]!.toLowerCase()]!);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 从模型名末尾读出上下文大小：`claude-opus-5-5@300k`、`moonshot-v1-32k`、`claude-sonnet-4-6[1m]`。
 * 只认带 k / m 单位的结尾：纯数字结尾多半是日期或版本号（`-20250514`、`-1017`）。
 */
export function contextWindowFromModelId(id: string): number | undefined {
  const m = /(?:[@\-_:]|\[)(\d{1,4}(?:\.\d+)?[km])\]?$/i.exec(id.trim());
  if (!m) return undefined;
  const n = parseTokenCount(m[1]!);
  return n !== undefined && n >= CONTEXT_WINDOW_MIN && n <= CONTEXT_WINDOW_MAX ? n : undefined;
}
