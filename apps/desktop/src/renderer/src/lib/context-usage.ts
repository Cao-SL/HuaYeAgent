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
