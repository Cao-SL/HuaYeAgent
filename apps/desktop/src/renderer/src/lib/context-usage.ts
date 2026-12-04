import type { CanonicalMessage, Usage } from '@huaye/shared';

/**
 * 一次请求实际占用的上下文：输入（含缓存读写）加上本次输出，输出会作为历史进入下一次请求。
 * 以服务商返回为准，而不是本地估算，这样用户看到的数和账单一致。
 */
export function usageTokens(u: Usage): number {
  return u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0) + u.outputTokens;
}

/** 当前上下文用量：运行中取实时 usage，否则取最近一条带 usage 的助手消息；还没有回复时为 null */
export function currentContextTokens(messages: readonly CanonicalMessage[], live?: Usage): number | null {
  if (live) return usageTokens(live);
  for (let i = messages.length - 1; i >= 0; i--) {
    const u = messages[i]!.meta?.usage;
    if (messages[i]!.role === 'assistant' && u) return usageTokens(u);
  }
  return null;
}

export type ContextTone = 'normal' | 'warning' | 'danger';

/** 按离压缩触发点的距离分档：接近时提醒，到达后下一次请求就会压缩 */
export function contextTone(used: number, trigger: number): ContextTone {
  if (used >= trigger) return 'danger';
  if (used >= trigger * 0.8) return 'warning';
  return 'normal';
}

/**
 * /compact、/clear 之后、下一次请求之前的用量估算。服务商的 usage 要等下一次请求才有，
 * 不估算的话圆环会一直停在操作前的数，让人以为没生效。
 */
export interface ContextEstimate {
  /** 估算时的最后一条消息；对话往前走了就作废，改用真实 usage */
  afterId: string;
  tokens: number;
}

/** 首次请求的用量约等于 system + 工具定义 + 第一条消息，作为清空上下文后的底数 */
export function baselineTokens(messages: readonly CanonicalMessage[]): number {
  const first = messages.find((m) => m.role === 'assistant' && m.meta?.usage);
  return first?.meta?.usage ? usageTokens(first.meta.usage) : 0;
}

/** 压缩后的估算：从最近一次真实用量里减去本地估算省下的部分，不低于压缩后的历史本身 */
export function compactedTokens(messages: readonly CanonicalMessage[], before: number, after: number): number {
  const current = currentContextTokens(messages) ?? before;
  return Math.max(after, current - Math.max(0, before - after));
}

export function estimatedContextTokens(
  messages: readonly CanonicalMessage[],
  live: Usage | undefined,
  estimate: ContextEstimate | undefined,
): number | null {
  if (!live && estimate && messages.at(-1)?.id === estimate.afterId) return estimate.tokens;
  return currentContextTokens(messages, live);
}
