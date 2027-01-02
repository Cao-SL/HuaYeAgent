import type { AgentEvent, HookNote } from '@huaye/shared';

/**
 * 钩子的结果。只在内存里，刷新后就没有了；「一轮结束时」钩子的反馈另存成一条带 meta.hook 的消息，不靠这里。
 */
export interface HookNotes {
  /** 调用 id → 工具类钩子的结果 */
  calls: CallHooks;
  /** 运行 id → 没有对应到某次调用的结果：「一轮结束时」的钩子，以及子代理的工具调用（它们不在对话里显示） */
  turns: Readonly<Record<string, TurnHooks>>;
  /** 最近一条助手消息。钩子的事件不带消息 id，靠它知道一轮末尾的提示该挂在哪条下面 */
  reply?: { runId: string; messageId: string };
}

/** 记下是哪次运行的：有的服务商会在同一个会话里重复使用调用编号 */
export type CallHooks = Readonly<Record<string, { runId: string; notes: readonly HookNote[] }>>;

export interface TurnHooks {
  /** 显示在哪条消息后面；窗口中途打开、还没见到这一轮的消息时没有 */
  after?: string;
  notes: readonly HookNote[];
}

export const NO_HOOK_NOTES: HookNotes = { calls: {}, turns: {} };

/** 同一条钩子一轮里可能运行很多次，同样的结果只留最后一次 */
function putTurnNote(notes: readonly HookNote[], note: HookNote): HookNote[] {
  const same = (n: HookNote): boolean => n.outcome === note.outcome && (n.outcome === 'capped' || (n.command === note.command && n.event === note.event));
  return [...notes.filter((n) => !same(n)), note];
}

/** 收到一个运行事件后的钩子结果。没有变化时返回原对象：流式输出的每个字都会经过这里，换新对象会让整个对话重渲染 */
export function nextHookNotes(state: HookNotes, e: AgentEvent): HookNotes {
  switch (e.type) {
    case 'hook': {
      if (e.callId !== undefined) {
        const before = state.calls[e.callId];
        const notes = before?.runId === e.runId ? [...before.notes, e.note] : [e.note];
        return { ...state, calls: { ...state.calls, [e.callId]: { runId: e.runId, notes } } };
      }
      const turn = state.turns[e.runId];
      const after = state.reply?.runId === e.runId ? state.reply.messageId : turn?.after;
      return { ...state, turns: { ...state.turns, [e.runId]: { ...(after ? { after } : {}), notes: putTurnNote(turn?.notes ?? [], e.note) } } };
    }
    case 'message_end': {
      if (e.message.role !== 'assistant') return state;
      const messageId = e.message.id;
      const turn = state.turns[e.runId];
      // 别的钩子让 AI 接着做了：这一轮还没到末尾，提示跟着往后移
      const moved = turn && turn.after !== messageId;
      if (!moved && state.reply?.runId === e.runId && state.reply.messageId === messageId) return state;
      return {
        ...state,
        reply: { runId: e.runId, messageId },
        ...(moved ? { turns: { ...state.turns, [e.runId]: { ...turn, after: messageId } } } : {}),
      };
    }
    default:
      return state;
  }
}

/**
 * 每条消息后面要显示的一轮末尾的提示。「一轮结束时」钩子的反馈不在内：它已经是对话里的一条消息。
 *
 * @param activeRunId 还没结束的那一轮不显示，AI 可能还会接着做
 */
export function placeTurnHooks(turns: HookNotes['turns'] | undefined, activeRunId: string | undefined): Map<string, { runId: string; notes: HookNote[] }> {
  const out = new Map<string, { runId: string; notes: HookNote[] }>();
  for (const [runId, turn] of Object.entries(turns ?? {})) {
    const notes = turn.notes.filter((n) => n.event !== 'turn_end' || n.outcome !== 'feedback');
    if (turn.after && notes.length && runId !== activeRunId) out.set(turn.after, { runId, notes });
  }
  return out;
}
