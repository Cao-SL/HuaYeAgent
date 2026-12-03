import { z } from 'zod';

/** 自动压缩的触发设置。会话级只存用户改过的字段，其余跟随全局 */
export interface CompactionConfig {
  /** 占上下文窗口的比例，0.5–0.95 */
  ratio?: number;
  /** 绝对上限（tokens）：百万上下文的模型按比例要很久才压缩，既慢又贵，用户可以提前截住 */
  maxTokens?: number;
}

export const COMPACT_RATIO_MIN = 0.5;
export const COMPACT_RATIO_MAX = 0.95;
export const COMPACT_RATIO_DEFAULT = 0.75;
/** 低于这个值时，摘要本身加上保留的最近几轮就可能超过上限，导致每轮都压缩 */
export const COMPACT_MAX_TOKENS_MIN = 8_000;
/** 远超现有任何模型的上下文窗口，只为挡住手误输入 */
export const COMPACT_MAX_TOKENS_MAX = 10_000_000;

export const compactRatioSchema = z.number().min(COMPACT_RATIO_MIN).max(COMPACT_RATIO_MAX);
export const compactMaxTokensSchema = z
  .number()
  .int()
  .min(COMPACT_MAX_TOKENS_MIN)
  .max(COMPACT_MAX_TOKENS_MAX);

export const compactionConfigSchema = z
  .object({ ratio: compactRatioSchema.optional(), maxTokens: compactMaxTokensSchema.optional() })
  .strict();

function clampRatio(r: number): number {
  return Math.min(COMPACT_RATIO_MAX, Math.max(COMPACT_RATIO_MIN, r));
}

/** 合并全局与会话设置；会话里没写的字段跟随全局 */
export function resolveCompactionConfig(
  global: CompactionConfig,
  conversation?: CompactionConfig | null,
): { ratio: number; maxTokens?: number } {
  const ratio = clampRatio(conversation?.ratio ?? global.ratio ?? COMPACT_RATIO_DEFAULT);
  const maxTokens = conversation?.maxTokens ?? global.maxTokens;
  return maxTokens && maxTokens > 0
    ? { ratio, maxTokens: Math.max(COMPACT_MAX_TOKENS_MIN, maxTokens) }
    : { ratio };
}

/** 历史估算超过这个 token 数就压缩 */
export function resolveCompactionTrigger(
  contextWindow: number,
  global: CompactionConfig,
  conversation?: CompactionConfig | null,
): number {
  const { ratio, maxTokens } = resolveCompactionConfig(global, conversation);
  const byRatio = Math.floor(contextWindow * ratio);
  return maxTokens ? Math.min(byRatio, maxTokens) : byRatio;
}
