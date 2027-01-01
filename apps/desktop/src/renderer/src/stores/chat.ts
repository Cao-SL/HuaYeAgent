import { create } from 'zustand';
import type {
  AgentEvent,
  ApprovalRequest,
  CanonicalMessage,
  InboundMessage,
  MessageSource,
  ToolCallBlock,
  ToolResultBlock,
  Usage,
} from '@huaye/shared';
import { isAskUserTool, isComputerAccessTool, isHostCheckMessage } from '@huaye/shared';
import { api } from '../lib/api';
import { nextReviews, type CallReviews } from './call-reviews';
import { nextHookNotes, NO_HOOK_NOTES, type HookNotes } from './hook-notes';
import { nextOrchestrations, NO_ORCHESTRATIONS, type Orchestrations } from './orchestrations';
import { nextResearch, type LiveResearch } from './research';
import type { Attachment, BranchInfo } from '../../../shared/api';

/** 没有审核过的会话共用同一个空对象，选择器的结果才稳定 */
const NO_REVIEWS: CallReviews = {};

/** 运行中排队的输入。用户自己发的内容只存在发起发送的窗口里：主进程事件只带 ID，附件不必来回传 */
export interface QueuedItem {
  id: string;
  text: string;
  attachments: Attachment[];
  /** 排的是深度研究。text 是问题本身，退回输入框时要补上命令 */
  research?: boolean;
  /** 由另一个会话送来；内容随主进程事件到达，每个窗口都有 */
  from?: MessageSource;
}

const fromInbound = (m: InboundMessage): QueuedItem => ({ ...m, attachments: [] });

/** 停下来等用户在对话里点的工具：提问、申请查看程序窗口 */
const waitsForUser = (name: string): boolean => isAskUserTool(name) || isComputerAccessTool(name);

/** 每个会话记住多少个已取走的排队 id，见 ChatState.queueGone */
const GONE_KEPT = 50;

/** 补上还没见过的外来消息 */
function withInbound(list: QueuedItem[], inbound: InboundMessage[] = []): QueuedItem[] {
  const known = new Set(list.map((q) => q.id));
  return [...list, ...inbound.filter((m) => !known.has(m.id)).map(fromInbound)];
}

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
  /** 正等用户回答的提问、正等用户决定的授权申请（调用 id）。侧栏靠它把会话标成「等你回应」 */
  asking: string[];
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
  /** 本次运行期间执行完并且失败的工具调用，见 tool-status.ts */
  failedCalls: Record<string, true>;
  /** 自动模式的审核状态，见 call-reviews.ts */
  /** 按会话分开存：有的服务商（和演示模型）每个会话的调用编号都从头开始，混在一起会把别的会话的结论显示到这里 */
  reviews: Record<string, CallReviews>;
  /** 会话 → 钩子的结果，见 hook-notes.ts。按会话分开存的原因同上 */
  hookNotes: Record<string, HookNotes>;
  /** 会话 → 编排的进度，见 orchestrations.ts。按会话分开存的原因同上 */
  orchestrations: Record<string, Orchestrations>;
  /** 会话 → 正在进行的研究读过的来源，见 research.ts */
  research: Record<string, LiveResearch | undefined>;
  /** 最近一次运行的结束原因（用于错误提示） */
  lastEnd: Record<string, { reason: string; error?: string } | undefined>;
  /** 会话 → 排队中的输入（按发送顺序） */
  queued: Record<string, QueuedItem[] | undefined>;
  /** 会话 → 运行被停止 / 出错后退回的排队项，等输入框取走 */
  returned: Record<string, QueuedItem[] | undefined>;
  /**
   * 主进程最近一次通告的排队 id，以及通告过又被取走的 id。
   * 排队的消息靠两路信息拼起来：发送请求的返回值带来内容，queue_updated 事件带来去留。两路走的不是同一条通道，
   * 先后没有保证；「已取走」先到、返回值后到时，不记下来就会把一条已经发出去的消息当成还在排队。
   */
  queueLive: Record<string, string[]>;
  queueGone: Record<string, string[]>;
  addQueued(conversationId: string, item: QueuedItem): void;
  /** 本地先移除，再让主进程撤回；已交给模型时返回 false，并保留对话流里的那条 */
  unqueue(conversationId: string, id: string): Promise<QueuedItem | null>;
  takeReturned(conversationId: string): QueuedItem[];
  /** 别的会话送来的排队消息退回输入框；会话没打开时先留着 */
  returnInbound(conversationId: string, items: InboundMessage[]): void;
  /** 会话 → 分叉点摘要 */
  branches: Record<string, Record<string, BranchInfo> | undefined>;
  refreshBranches(conversationId: string): void;
  switchBranch(conversationId: string, anchor: string, index: number): Promise<void>;

  load(conversationId: string, force?: boolean): Promise<void>;
  /** 别的窗口换了回复分支：这个窗口读过的消息作废，重新拉取 */
  reload(conversationId: string): Promise<void>;
  setMessages(conversationId: string, msgs: CanonicalMessage[]): void;
  handle(e: AgentEvent & { conversationId: string }): void;
  syncActiveRuns(): Promise<void>;
}

export const useChat = create<ChatState>((set, get) => ({
  messages: {},
  loading: {},
  runs: {},
  durations: {},
  failedCalls: {},
  reviews: {},
  hookNotes: {},
  orchestrations: {},
  research: {},
  lastEnd: {},
  branches: {},
  queued: {},
  returned: {},
  queueLive: {},
  queueGone: {},

  addQueued(conversationId, item) {
    const list = get().queued[conversationId] ?? [];
    if (list.some((q) => q.id === item.id)) return;
    if (get().queueGone[conversationId]?.includes(item.id)) return;
    set({ queued: { ...get().queued, [conversationId]: [...list, item] } });
  },

  async unqueue(conversationId, id) {
    const item = get().queued[conversationId]?.find((q) => q.id === id);
    if (!item) return null;
    if (!(await api.chat.unqueue(conversationId, id))) return null;
    set({ queued: { ...get().queued, [conversationId]: (get().queued[conversationId] ?? []).filter((q) => q.id !== id) } });
    return item;
  },

  takeReturned(conversationId) {
    const items = get().returned[conversationId] ?? [];
    if (items.length) set({ returned: { ...get().returned, [conversationId]: undefined } });
    return items;
  },

  returnInbound(conversationId, items) {
    const { returned } = get();
    set({ returned: { ...returned, [conversationId]: [...(returned[conversationId] ?? []), ...items.map(fromInbound)] } });
  },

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

  async reload(conversationId) {
    // 没读过的会话打开时自然是最新的；读过但不在屏幕上的也要更新，切回去时不会再拉取
    if (get().messages[conversationId]) await get().load(conversationId, true);
  },

  setMessages(conversationId, msgs) {
    set({ messages: { ...get().messages, [conversationId]: msgs } });
  },

  async syncActiveRuns() {
    const runs = await api.chat.activeRuns();
    const next = { ...get().runs };
    const queued = { ...get().queued };
    for (const r of runs) {
      next[r.conversationId] ??= { runId: r.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], asking: [], running: {} };
      if (r.asking && !next[r.conversationId]!.asking.includes(r.asking)) next[r.conversationId] = { ...next[r.conversationId]!, asking: [...next[r.conversationId]!.asking, r.asking] };
      if (r.inbound) queued[r.conversationId] = withInbound(queued[r.conversationId] ?? [], r.inbound);
    }
    set({ runs: next, queued });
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

    const reviewed = s.reviews[cid] ?? NO_REVIEWS;
    const reviews = nextReviews(reviewed, e);
    if (reviews !== reviewed) set({ reviews: { ...s.reviews, [cid]: reviews } });
    const noted = s.hookNotes[cid] ?? NO_HOOK_NOTES;
    const hookNotes = nextHookNotes(noted, e);
    if (hookNotes !== noted) set({ hookNotes: { ...s.hookNotes, [cid]: hookNotes } });
    const tracked = s.orchestrations[cid] ?? NO_ORCHESTRATIONS;
    const orchestrations = nextOrchestrations(tracked, e);
    if (orchestrations !== tracked) set({ orchestrations: { ...s.orchestrations, [cid]: orchestrations } });
    const researching = s.research[cid];
    const research = nextResearch(researching, e);
    if (research !== researching) set({ research: { ...s.research, [cid]: research } });
    // 编排的进度可能比结果晚到，那时它已经结束，不算在执行
    const orchestrating = e.type === 'orchestration' && !orchestrations[e.callId]?.ended && !run?.running[e.callId] ? e.callId : undefined;
    // 等用户点的调用会停很久：别的会话里同编号的调用留下的耗时，会让这张卡一直显示成做完了或失败了
    const asked = e.type === 'tool_call' && waitsForUser(e.call.name) ? e.call.id : undefined;
    const fresh = e.type === 'auto_review' && !e.outcome ? e.callId : (orchestrating ?? asked);
    if (fresh !== undefined && (fresh in s.durations || s.failedCalls[fresh])) {
      // 开始审核、开始编排、开始等用户说明这是一次新的调用。编号和以前某次调用重复时，那次的耗时和成败不能算在它头上
      const { [fresh]: _duration, ...durations } = s.durations;
      const { [fresh]: _failed, ...failedCalls } = s.failedCalls;
      set({ durations, failedCalls });
    }

    switch (e.type) {
      case 'run_start':
        set({
          runs: { ...s.runs, [cid]: { runId: e.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], asking: [], running: {} } },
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
              [cid]: { runId: e.runId, startedAt: Date.now(), live: null, progress: {}, approvals: [], asking: [], running: {} },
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
        if (run?.live) patchRun({ live: { ...run.live, toolCalls: [...run.live.toolCalls, e.call] }, ...(waitsForUser(e.call.name) ? { asking: [...run.asking, e.call.id] } : {}) });
        else if (run && waitsForUser(e.call.name)) patchRun({ asking: [...run.asking, e.call.id] });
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
      case 'orchestration':
        // 编排不一定发 tool_progress，靠它自己的进度知道已经开始执行
        if (run && orchestrating) patchRun({ running: { ...run.running, [orchestrating]: Date.now() } });
        break;
      case 'tool_result': {
        set({
          durations: { ...s.durations, [e.result.callId]: e.durationMs },
          ...(e.result.isError ? { failedCalls: { ...s.failedCalls, [e.result.callId]: true as const } } : {}),
        });
        if (run) {
          const running = { ...run.running };
          delete running[e.result.callId];
          patchRun({ running, ...(run.asking.includes(e.result.callId) ? { asking: run.asking.filter((id) => id !== e.result.callId) } : {}) });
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
        if (run && e.message.role === 'assistant') {
          // 自研引擎不单独发 tool_call 事件，提问只随整条消息到达
          const asked = e.message.content.flatMap((b) => (b.type === 'tool_call' && waitsForUser(b.name) && !run.asking.includes(b.id) ? [b.id] : []));
          if (asked.length) {
            patchRun({ asking: [...(get().runs[cid]?.asking ?? []), ...asked] });
            // 同上面 tool_call 那里：别的会话里同编号的调用留下的耗时和成败，不能算在这张等用户点的卡头上
            const old = get();
            if (asked.some((id) => id in old.durations || old.failedCalls[id])) {
              const keep = <T,>(m: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(m).filter(([id]) => !asked.includes(id)));
              set({ durations: keep(old.durations), failedCalls: keep(old.failedCalls) });
            }
          }
        }
        break;
      }
      case 'usage':
        if (run) patchRun({ usage: e.usage });
        break;
      case 'compacted':
        if (run) patchRun({ compacted: e.summary });
        break;
      case 'queue_updated': {
        const list = withInbound(s.queued[cid] ?? [], e.inbound);
        const keep = new Set(e.ids);
        // 只需要记住最近取走的：返回值最多晚到一两个事件
        const gone = [...(s.queueGone[cid] ?? []), ...(s.queueLive[cid] ?? []).filter((id) => !keep.has(id))].slice(-GONE_KEPT);
        const back = new Set(e.returned ?? []);
        const returned = list.filter((q) => back.has(q.id));
        set({
          queued: { ...s.queued, [cid]: list.filter((q) => keep.has(q.id)) },
          queueLive: { ...s.queueLive, [cid]: e.ids },
          queueGone: { ...s.queueGone, [cid]: gone },
          ...(returned.length ? { returned: { ...s.returned, [cid]: [...(s.returned[cid] ?? []), ...returned] } } : {}),
        });
        break;
      }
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

/** 用户说的话，包括循环替用户发的；宿主的检查（钩子的输出、引用核对）不算 */
export function isUserTurn(m: CanonicalMessage): boolean {
  return m.role === 'user' && !isHostCheckMessage(m) && !isToolResultMessage(m);
}

/** 工具结果消息（role=tool，或旧数据中只含 tool_result 的 user 消息）不单独显示 */
export function isToolResultMessage(m: CanonicalMessage): boolean {
  if (m.role === 'tool') return true;
  return m.role === 'user' && m.content.length > 0 && m.content.every((b) => b.type === 'tool_result');
}
