import { create } from 'zustand';
import type {
  AgentEvent,
  ApprovalRequest,
  CanonicalMessage,
  ToolCallBlock,
  ToolResultBlock,
  Usage,
} from '@huaye/shared';
import { api } from '../lib/api';
import type { BranchInfo } from '../../../shared/api';

/** 正在流式生成的助手消息 */
export interface LiveMessage {
  id: string;
  model: string;
  text: string;
  thinking: string;
  toolCalls: ToolCallBlock[];
  startedAt: number;
}

export interface LiveRun {
  runId: string;
  startedAt: number;
  live: LiveMessage | null;
  /** callId → 最新进度文本 */
  progress: Record<string, string>;
  approvals: ApprovalRequest[];
  /** 已开始执行但尚未返回结果的工具 */
  running: Record<string, number>;
  usage?: Usage;
  compacted?: string;
}

interface ChatState {
  messages: Record<string, CanonicalMessage[]>;
  loading: Record<string, boolean>;
  runs: Record<string, LiveRun | undefined>;
  /** callId → 工具执行耗时（毫秒），仅本次会话期间 */
  durations: Record<string, number>;
  /** 最近一次运行的结束原因（用于错误提示） */
  lastEnd: Record<string, { reason: string; error?: string } | undefined>;
  /** 会话 → 分叉点摘要 */
  branches: Record<string, Record<string, BranchInfo> | undefined>;
  refreshBranches(conversationId: string): void;
  switchBranch(conversationId: string, anchor: string, index: number): Promise<void>;

  load(conversationId: string, force?: boolean): Promise<void>;
  setMessages(conversationId: string, msgs: CanonicalMessage[]): void;
  handle(e: AgentEvent & { conversationId: string }): void;
  syncActiveRuns(): Promise<void>;
}

export const useChat = create<ChatState>((set, get) => ({
  messages: {},
  loading: {},
  runs: {},
  durations: {},
  lastEnd: {},
  branches: {},

  refreshBranches(conversationId) {
    void api.conversations.branches(conversationId).then((b) => set({ branches: { ...get().branches, [conversationId]: b } }));
  },

  async switchBranch(conversationId, anchor, index) {
    const msgs = await api.chat.switchBranch(conversationId, anchor, index);
    if (!msgs) return;
    set({ messages: { ...get().messages, [conversationId]: msgs } });
    get().refreshBranches(conversationId);
  },

  async load(conversationId, force) {
    if (!force && get().messages[conversationId]) return;
    set({ loading: { ...get().loading, [conversationId]: true } });
    try {
      const msgs = await api.conversations.messages(conversationId);
      set({ messages: { ...get().messages, [conversationId]: msgs } });
      get().refreshBranches(conversationId);
    } finally {
      set({ loading: { ...get().loading, [conversationId]: false } });
    }
  },

  setMessages(conversationId, msgs) {
    set({ messages: { ...get().messages, [conversationId]: msgs } });
  },

  async syncActiveRuns() {
    const runs = await api.chat.activeRuns();
    const next = { ...get().runs };
    for (const r of runs) {
      next[r.conversationId] ??= { runId: r.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], running: {} };
    }
    set({ runs: next });
  },

  handle(e) {
    const cid = e.conversationId;
    const s = get();
    const run = s.runs[cid];
    const patchRun = (p: Partial<LiveRun>) => {
      const cur = get().runs[cid];
      if (!cur) return;
      set({ runs: { ...get().runs, [cid]: { ...cur, ...p } } });
    };

    switch (e.type) {
      case 'run_start':
        set({
          runs: { ...s.runs, [cid]: { runId: e.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], running: {} } },
          lastEnd: { ...s.lastEnd, [cid]: undefined },
        });
        {
          // 发送 / 重新生成 / 编辑重发都会在服务端改写历史（追加用户消息或截断），运行开始时与服务端对齐。
          // 只保留拉取期间经 message_end 新到的消息；运行开始前就在列表里、服务端却没有的，是被截断掉的旧尾部
          const before = new Set((s.messages[cid] ?? []).map((m) => m.id));
          void api.conversations.messages(cid).then((fetched) => {
            const known = new Set(fetched.map((m) => m.id));
            const extras = (get().messages[cid] ?? []).filter((m) => !known.has(m.id) && !before.has(m.id));
            set({ messages: { ...get().messages, [cid]: [...fetched, ...extras] } });
          });
        }
        get().refreshBranches(cid);
        break;
      case 'message_start':
        if (!run) {
          // 窗口刷新后中途接入
          set({
            runs: {
              ...s.runs,
              [cid]: { runId: e.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], running: {} },
            },
          });
        }
        patchRun({ live: { id: e.messageId, model: e.model, text: '', thinking: '', toolCalls: [], startedAt: Date.now() } });
        break;
      case 'text_delta':
        if (run?.live) patchRun({ live: { ...run.live, text: run.live.text + e.text } });
        break;
      case 'thinking_delta':
        if (run?.live) patchRun({ live: { ...run.live, thinking: run.live.thinking + e.text } });
        break;
      case 'tool_call':
        if (run?.live) patchRun({ live: { ...run.live, toolCalls: [...run.live.toolCalls, e.call] } });
        break;
      case 'approval_request':
        if (run) patchRun({ approvals: [...run.approvals, e.request] });
        break;
      case 'approval_resolved':
        if (run) {
          const req = run.approvals.find((a) => a.id === e.requestId);
          patchRun({
            approvals: run.approvals.filter((a) => a.id !== e.requestId),
            running: req && e.choice !== 'deny' ? { ...run.running, [req.callId]: Date.now() } : run.running,
          });
        }
        break;
      case 'tool_progress':
        if (run) {
          patchRun({
            progress: { ...run.progress, [e.callId]: e.text },
            running: run.running[e.callId] ? run.running : { ...run.running, [e.callId]: Date.now() },
          });
        }
        break;
      case 'tool_result': {
        set({ durations: { ...s.durations, [e.result.callId]: e.durationMs } });
        if (run) {
          const running = { ...run.running };
          delete running[e.result.callId];
          patchRun({ running });
        }
        break;
      }
      case 'message_end': {
        const list = s.messages[cid] ?? [];
        const exists = list.some((m) => m.id === e.message.id);
        set({ messages: { ...s.messages, [cid]: exists ? list.map((m) => (m.id === e.message.id ? e.message : m)) : [...list, e.message] } });
        if (run?.live && run.live.id === e.message.id) {
          // 助手消息结束后，它发起的工具进入执行中
          const running = { ...run.running };
          for (const c of run.live.toolCalls) running[c.id] ??= Date.now();
          patchRun({ live: null, running });
        }
        break;
      }
      case 'usage':
        if (run) patchRun({ usage: e.usage });
        break;
      case 'compacted':
        if (run) patchRun({ compacted: e.summary });
        break;
      case 'run_end': {
        const runs = { ...s.runs };
        delete runs[cid];
        set({ runs, lastEnd: { ...s.lastEnd, [cid]: { reason: e.reason, error: e.error } } });
        get().refreshBranches(cid);
        break;
      }
    }
  },
}));

/** 会话内 callId → 工具结果 */
export function indexToolResults(messages: CanonicalMessage[]): Map<string, ToolResultBlock> {
  const map = new Map<string, ToolResultBlock>();
  for (const m of messages) {
    if (m.role !== 'tool' && m.role !== 'user') continue;
    for (const b of m.content) if (b.type === 'tool_result') map.set(b.callId, b);
  }
  return map;
}

/** 工具结果消息（role=tool，或旧数据中只含 tool_result 的 user 消息）不单独显示 */
export function isToolResultMessage(m: CanonicalMessage): boolean {
  if (m.role === 'tool') return true;
  return m.role === 'user' && m.content.length > 0 && m.content.every((b) => b.type === 'tool_result');
}
