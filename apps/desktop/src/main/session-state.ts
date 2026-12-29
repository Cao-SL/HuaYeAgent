import type { CanonicalMessage } from '@huaye/shared';

/**
 * 会话级的附加状态（/goal、/clear）存在 kv 表里，不加表列：
 * 它们只是几个可有可无的值，没必要为此占用一次迁移。
 */
export const goalKey = (conversationId: string): string => `goal:${conversationId}`;
export const contextStartKey = (conversationId: string): string => `contextStart:${conversationId}`;
/** Claude CLI 的会话缓存（CliSessionState）。丢弃它总是安全的：下一轮会带着历史重建 */
export const cliSessionKey = (conversationId: string): string => `cliSession:${conversationId}`;

export const GOAL_MAX_CHARS = 2000;

/** 目标里的空白统一压成单个空格：它要显示在单行目标条里，也要逐字节稳定地写进提醒 */
export function normalizeGoal(goal: string | null | undefined): string | null {
  const g = (goal ?? '').replace(/\s+/g, ' ').trim().slice(0, GOAL_MAX_CHARS);
  return g || null;
}

/**
 * /clear 之后模型只看得到起点之后的消息。起点消息不在历史里（切换了分支、被编辑重发截掉）
 * 时视为没有起点：宁可多给上下文，也不要把整段历史悄悄丢掉。
 */
export function afterContextStart(messages: CanonicalMessage[], startId: string | null | undefined): CanonicalMessage[] {
  if (!startId) return messages;
  const i = messages.findIndex((m) => m.id === startId);
  return i < 0 ? messages : messages.slice(i + 1);
}
