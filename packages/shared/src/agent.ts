import type { CanonicalMessage, RunEndReason, ToolCallBlock, ToolResultBlock, Usage } from './messages';
import type { HookNote } from './hooks';
import type { OrchestrationState } from './orchestration';
import type { ResearchSummary } from './research';
import type { ApprovalChoice, ApprovalRequest, PermissionMode } from './permissions';

/** 消息是哪个会话送来的 */
export interface MessageSource {
  conversationId: string;
  /** 发送时的标题 */
  title: string;
  /** 原话，不含交给模型时加在开头的来源说明 */
  message: string;
}

/** 另一个会话送来、正在排队的消息。用户自己排队的内容由发送的窗口留着；这种没有哪个窗口见过，得把内容带给界面 */
export interface InboundMessage {
  id: string;
  /** 交给模型的全文，开头标明了来源 */
  text: string;
  from: MessageSource;
}

/** Agent 运行时向外部（UI、落库、审计）发出的事件。 */
export type AgentEvent =
  | { type: 'run_start'; runId: string; conversationId: string }
  | { type: 'message_start'; runId: string; messageId: string; model: string }
  | { type: 'text_delta'; runId: string; messageId: string; text: string }
  | { type: 'thinking_delta'; runId: string; messageId: string; text: string }
  | { type: 'tool_call'; runId: string; messageId: string; call: ToolCallBlock }
  | { type: 'approval_request'; runId: string; request: ApprovalRequest }
  | { type: 'approval_resolved'; runId: string; requestId: string; choice: ApprovalChoice }
  /**
   * 自动模式下判断器在审核一次工具调用。没有 outcome 是开始审核，有 outcome 是出了结论。
   * unsure 之后会跟着一条 approval_request
   */
  | { type: 'auto_review'; runId: string; callId: string; outcome?: { verdict: 'allow' | 'block' | 'unsure'; reason: string } }
  /** 钩子有了值得让用户知道的结果（拦下、有反馈、出错、达到上限）；顺利通过的不发。callId 只有工具类的钩子有 */
  | { type: 'hook'; runId: string; callId?: string; note: HookNote }
  /** 编排工具运行中的进度；跑完后的最终状态在工具结果的 display 里 */
  | { type: 'orchestration'; runId: string; callId: string; state: OrchestrationState }
  /** 研究进行中来源有变化时发（节流），结束前发最后一次；每次都是完整的一份 */
  | { type: 'research'; runId: string; summary: ResearchSummary }
  | { type: 'tool_progress'; runId: string; callId: string; text: string }
  | { type: 'tool_result'; runId: string; result: ToolResultBlock; durationMs: number }
  | { type: 'message_end'; runId: string; message: CanonicalMessage }
  | { type: 'usage'; runId: string; usage: Usage }
  | { type: 'compacted'; runId: string; summary: string }
  /**
   * 运行中排队的用户输入有变化（由宿主发出，agent-core 不产生）。ids 为仍在排队的项；
   * returned 为运行异常结束、不再自动发送的项，界面应把它们退回输入框；
   * inbound 为 ids 里由别的会话送来的那些。它们退回时不在 returned 里，见 queue:returned 事件。
   */
  | { type: 'queue_updated'; runId: string; ids: string[]; returned?: string[]; inbound?: InboundMessage[] }
  | {
      type: 'run_end';
      runId: string;
      reason: RunEndReason;
      error?: string;
      /** 本轮请求模型的次数；宿主在 agent-core 之外直接报错时没有 */
      steps?: number;
    };

export interface RunOptions {
  conversationId: string;
  providerId: string;
  model: string;
  mode: PermissionMode;
  projectId?: string | null;
  thinking?: boolean;
}
