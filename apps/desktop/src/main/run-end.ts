import { newId, type CanonicalMessage, type RunEndInfo } from '@huaye/shared';

export interface RunEndEvent {
  reason: RunEndInfo['reason'];
  error?: string;
  steps?: number;
}

/**
 * 决定本轮结束原因落在哪条消息上：界面据此在消息下显示「已完成 / 已停止 / 继续」，重启后仍可见。
 * - 通常写到本轮最后一条助手消息上（返回 update）；
 * - 错误没有体现在任何消息上（压缩、排队等环节抛错）或本轮没有助手消息时，另起一条（返回 append），
 *   否则用户只会看到运行停了而不知道为什么。
 */
export function placeRunEnd(
  last: CanonicalMessage | undefined,
  end: RunEndEvent,
): { update: CanonicalMessage } | { append: CanonicalMessage } {
  const runEnd: RunEndInfo = { reason: end.reason, steps: end.steps ?? 0, ...(end.error ? { error: end.error } : {}) };
  const errorUnseen = end.reason === 'error' && !!end.error && last?.meta?.error !== end.error;
  if (last && !errorUnseen) return { update: { ...last, meta: { ...last.meta, runEnd } } };
  return {
    append: {
      id: newId('msg'),
      role: 'assistant',
      content: [],
      createdAt: Date.now(),
      meta: { ...(errorUnseen ? { error: end.error, stopReason: 'error' as const } : {}), runEnd },
    },
  };
}
