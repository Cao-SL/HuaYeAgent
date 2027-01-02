import { isHostCheckMessage, type AuditEntry, type CanonicalMessage } from '@huaye/shared';
import type { ChangeSummary } from '../../../shared/api';

/** 一轮运行改了什么 */
export interface TurnChange {
  runId: string;
  /** 这一轮的检查点；撤销它会连同之后的改动一起撤销 */
  checkpointId: string;
  summary: ChangeSummary;
  /** 之后还有别的轮次改过文件 */
  hasLater: boolean;
  /** 这一轮发起过的工具调用，用来找到它对应的回复 */
  callIds: string[];
}

/** 审计记录里每一轮的工具调用 ID */
export function callsByRun(entries: AuditEntry[], runIds: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.runId || !runIds.has(e.runId)) continue;
    const id = e.detail && typeof e.detail === 'object' ? (e.detail as { callId?: unknown }).callId : undefined;
    if (typeof id !== 'string') continue;
    const list = out.get(e.runId);
    if (list) list.push(id);
    else out.set(e.runId, [id]);
  }
  return out;
}

/**
 * 每轮的改动显示在哪条消息下：发起过这一轮调用的那段回复的最后一条。
 * 不在当前分支上的轮次、以及对应不上的，不出现在结果里。
 *
 * @param messages 要显示的消息，不含工具结果消息
 */
export function placeTurnChanges(messages: CanonicalMessage[], changes: TurnChange[]): Map<string, TurnChange> {
  const byCall = new Map<string, TurnChange>();
  for (const c of changes) if (c.summary.files.length) for (const id of c.callIds) byCall.set(id, c);
  if (!byCall.size) return new Map();

  // 中途插话会把一轮拆成几段，只留最后一段
  const anchors = new Map<TurnChange, string>();
  let found: TurnChange | undefined;
  let last: string | undefined;
  const close = (): void => {
    if (found && last) anchors.set(found, last);
    found = undefined;
    last = undefined;
  };
  for (const m of messages) {
    // 「一轮结束时」的钩子、引用核对让 AI 接着做，还是同一轮，合计放在它真正结束的地方
    if (isHostCheckMessage(m)) continue;
    if (m.role !== 'assistant') {
      close();
      continue;
    }
    last = m.id;
    for (const b of m.content) if (b.type === 'tool_call') found = byCall.get(b.id) ?? found;
    if (m.meta?.runEnd) close();
  }
  close();
  return new Map([...anchors].map(([change, id]) => [id, change]));
}
