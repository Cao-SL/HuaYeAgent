import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import type { ApprovalRequest, CanonicalMessage } from '@huaye/shared';
import type { BackgroundTaskInfo } from '../../../shared/api';
import { api, onEvent } from '../lib/api';
import { asInput, str, toolId } from '../lib/tool-call';
import { isToolResultMessage, useChat } from './chat';

interface TasksState {
  /** 会话 → 后台命令；undefined 表示还没取过 */
  tasks: Record<string, BackgroundTaskInfo[] | undefined>;
  /** 一次都没读到过、最近一次又读取失败的会话。读到过之后的失败不算：继续显示已有的内容 */
  failed: Record<string, true | undefined>;
  refresh(conversationId: string): Promise<void>;
}

const inFlight = new Map<string, Promise<void>>();
/** 请求途中又要求刷新的会话：这次拿到的可能已经过时，结束后再取一次 */
const again = new Set<string>();

export const useTasks = create<TasksState>((set, get) => ({
  tasks: {},
  failed: {},
  refresh(cid) {
    const current = inFlight.get(cid);
    if (current) {
      again.add(cid);
      return current;
    }
    const load = async (): Promise<void> => {
      do {
        again.delete(cid);
        try {
          const list = await api.tasks.list(cid);
          set({ tasks: { ...get().tasks, [cid]: list }, ...(get().failed[cid] ? { failed: { ...get().failed, [cid]: undefined } } : {}) });
        } catch {
          // 偶发失败不值得弹提示，下次变化或轮询会再取；但从来没读到过时不能当成「没有任务」
          if (!get().tasks[cid]) set({ failed: { ...get().failed, [cid]: true } });
        }
      } while (again.has(cid));
      inFlight.delete(cid);
    };
    const p = load();
    inFlight.set(cid, p);
    return p;
  },
}));

/** 会话的后台命令，有命令开始或结束时自动更新。输出的变化不会通知，需要的地方自己定时 refresh */
export function useBackgroundTasks(conversationId: string | undefined): BackgroundTaskInfo[] | undefined {
  useEffect(() => {
    if (!conversationId) return;
    void useTasks.getState().refresh(conversationId);
    return onEvent('tasks:changed', (e) => {
      if (e.conversationId === conversationId) void useTasks.getState().refresh(conversationId);
    });
  }, [conversationId]);
  return useTasks((s) => (conversationId ? s.tasks[conversationId] : undefined));
}

export interface RunningSubagent {
  callId: string;
  description: string;
  startedAt: number;
}

export interface SubagentSource {
  messages: CanonicalMessage[];
  /** callId → 开始时间 */
  running: Record<string, number>;
  approvals: ApprovalRequest[];
  /** 已经执行完的调用；同一批里别的调用没做完时，结果还没有写进消息 */
  durations: Record<string, number>;
}

/** 本轮里已经开始、还没有结果的子代理。只在有运行时调用：没有运行就谈不上「正在运行」 */
export function runningSubagents({ messages, running, approvals, durations }: SubagentSource): RunningSubagent[] {
  const finished = new Set<string>();
  const out: RunningSubagent[] = [];
  for (const m of messages.toReversed()) {
    // 只看当前这一轮：更早的轮次里没有结果的调用是被中断的
    if (m.role === 'user' && !isToolResultMessage(m)) break;
    for (const b of m.content.toReversed()) {
      if (b.type === 'tool_result') finished.add(b.callId);
      if (b.type !== 'tool_call' || toolId(b.name) !== 'task') continue;
      if (finished.has(b.id) || b.id in durations || approvals.some((a) => a.callId === b.id)) continue;
      // 窗口刷新后没有开始时间，用消息的时间代替
      out.push({ callId: b.id, description: str(asInput(b.input).description), startedAt: running[b.id] ?? m.createdAt });
    }
  }
  return out.reverse();
}

const NONE: RunningSubagent[] = [];

export function useRunningSubagents(conversationId: string | undefined): RunningSubagent[] {
  // 分开取：流式输出时 run 对象每个字都在换，这几个字段不变，用到的组件就不用跟着重渲染
  const messages = useChat((s) => (conversationId ? s.messages[conversationId] : undefined));
  const running = useChat((s) => (conversationId ? s.runs[conversationId]?.running : undefined));
  const approvals = useChat((s) => (conversationId ? s.runs[conversationId]?.approvals : undefined));
  const durations = useChat((s) => s.durations);
  return useMemo(
    () => (messages && running && approvals ? runningSubagents({ messages, running, approvals, durations }) : NONE),
    [messages, running, approvals, durations],
  );
}

/** 正在运行的后台命令和子代理合计，用于面板开关上的数字 */
export function useRunningTaskCount(conversationId: string | undefined): number {
  const tasks = useBackgroundTasks(conversationId);
  const subagents = useRunningSubagents(conversationId);
  return (tasks?.filter((t) => t.status === 'running').length ?? 0) + subagents.length;
}
