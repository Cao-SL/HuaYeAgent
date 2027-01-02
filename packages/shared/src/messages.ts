/**
 * 统一内部消息格式。三家协议只在 @huaye/providers 中出现，其余代码只认这里的类型。
 */

import type { ResearchSummary } from './research';
import type { EngineFallback, EngineKind } from './engine';
import type { PermissionMode } from './permissions';
import type { MemoryNoteBlock } from './memory';
import type { QuestionResultBlock } from './questions';
import type { ComputerAccessResultBlock } from './computer';
import type { ChapterBlock } from './chapters';
import type { OrchestrationBlock } from './orchestration';
import type { ChartBlock, WidgetBlock } from './visuals';

/** 媒体来源。发给 provider 前，agent-core 会把 asset 解析成 base64。 */
export type MediaSource =
  | { kind: 'asset'; assetId: string }
  | { kind: 'url'; url: string }
  | { kind: 'base64'; data: string };

export interface TextBlock {
  type: 'text';
  text: string;
}
export interface ImageBlock {
  type: 'image';
  source: MediaSource;
  mimeType: string;
}
export interface FileBlock {
  type: 'file';
  source: MediaSource;
  mimeType: string;
  name: string;
}
export interface ThinkingBlock {
  type: 'thinking';
  text: string;
  /** Anthropic thinking 签名 / Gemini thoughtSignature，必须原样回传给同一家 provider。 */
  signature?: string;
  /** Anthropic redacted_thinking 的加密数据。 */
  redacted?: string;
}
export interface ToolCallBlock {
  type: 'tool_call';
  id: string;
  name: string;
  input: unknown;
  /** Gemini functionCall 上的 thoughtSignature。 */
  signature?: string;
}
export interface ToolResultBlock {
  type: 'tool_result';
  callId: string;
  /** 工具名，Gemini functionResponse 需要。 */
  name: string;
  content: Array<TextBlock | ImageBlock>;
  isError?: boolean;
  /** 只给 UI 展示、不发给模型的产物（生成的图片/视频、PPT 等） */
  display?: DisplayBlock[];
  /** 执行耗时（毫秒）。只给 UI 展示、不发给模型；随消息保存，重启后详细方式里还能看到 */
  durationMs?: number;
}
export interface MediaOutputBlock {
  type: 'media_output';
  kind: 'image' | 'video';
  assetId: string;
  mimeType: string;
  prompt?: string;
}
export interface DeckBlock {
  type: 'deck';
  deckId: string;
  title: string;
}
/** 代码审查发现的一个问题 */
export interface ReviewFinding {
  id: string;
  /** 相对项目根目录的路径 */
  file: string;
  line?: number;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
}
/** 代码审查结果：界面上逐条列出，可以单独处理 */
export interface ReviewBlock {
  type: 'review';
  summary?: string;
  findings: ReviewFinding[];
}
/** AI 建议另开一个会话去做的事 */
export interface TaskSuggestionBlock {
  type: 'task_suggestion';
  title: string;
  /** 新会话的第一条消息 */
  prompt: string;
  reason?: string;
}
/** 只给界面展示的工具产物 */
export type DisplayBlock = MediaOutputBlock | DeckBlock | ReviewBlock | TaskSuggestionBlock | QuestionResultBlock | ComputerAccessResultBlock | MemoryNoteBlock | ChartBlock | WidgetBlock | ChapterBlock | OrchestrationBlock;

export type ContentBlock =
  | TextBlock
  | ImageBlock
  | FileBlock
  | ThinkingBlock
  | ToolCallBlock
  | ToolResultBlock
  | MediaOutputBlock
  | DeckBlock;

export type Role = 'user' | 'assistant' | 'tool';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** incomplete：流结束了却没收到结束标记（网关提前关闭连接等），回复可能只有半截 */
export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'stop' | 'refusal' | 'error' | 'cancelled' | 'incomplete';

/** 一轮 Agent 运行的结局。incomplete：回复不完整（流中断、多次截断），需要用户决定是否继续 */
export type RunEndReason = 'done' | 'cancelled' | 'error' | 'max_steps' | 'incomplete';

/** 写在本轮最后一条助手消息上，让结束原因在重启后仍可见 */
export interface RunEndInfo {
  reason: RunEndReason;
  error?: string;
  /** 本轮请求模型的次数 */
  steps: number;
}

export interface CanonicalMessage {
  id: string;
  role: Role;
  content: ContentBlock[];
  createdAt: number;
  meta?: {
    model?: string;
    providerId?: string;
    usage?: Usage;
    stopReason?: StopReason;
    error?: string;
    /** 本轮在这条消息之后结束（仅本轮最后一条助手消息带） */
    runEnd?: RunEndInfo;
    /** 由哪个引擎产出。旧消息、以及模型本来就用内置引擎时没有 */
    engine?: EngineKind;
    /** engine 为 builtin 时：本该走 CLI 却退回的原因 */
    engineFallback?: EngineFallback;
    /** 输出途中被「立即插话」打断：只保留了已输出的部分 */
    interrupted?: boolean;
    /** 编辑重发产生的分支：同一 parent 下的兄弟版本 */
    parentId?: string | null;
    /** 这条用户消息是会话内循环替用户发的，round 是第几轮 */
    loop?: { round: number };
    /**
     * 这条「用户消息」是另一个会话里的 AI 送来的，不是用户说的话。
     * 自动模式的判断器只认用户亲口说过的话作为授权，靠它把这种消息排除在外
     */
    fromSession?: { conversationId: string; title: string };
    /**
     * 这条「用户消息」是「一轮结束时」的钩子的输出，不是用户说的话。
     * 界面不显示成用户气泡、不能编辑重发；自动模式的判断器也不把它当作授权
     */
    hook?: { command: string };
    /** 这条用户消息开启了深度研究（/research）：这一轮带研究的规程，记来源，结束前核对引用。重新生成、编辑重发时照旧 */
    research?: boolean;
    /** 研究的这一轮的来源（仅这一轮最后一条助手消息带） */
    sources?: ResearchSummary;
    /**
     * 这条「用户消息」是宿主核对引用后写给模型的话，不是用户说的话。
     * urls 是回答里引用了、这一轮却没见过的链接；为空表示另一种情况：读了网页，回答里却没有标出任何来源。
     * 和 hook 一样：界面不显示成用户气泡、不能编辑重发，自动模式的判断器不把它当作授权
     */
    check?: { kind: 'citations'; urls: string[] };
    /** 用户消息发出时的环境快照；请求时与上一条用户消息对比，变化部分渲染为 system-reminder（ADR 0002 §4） */
    context?: TurnContext;
  };
}

/**
 * 一轮对话开始时的动态环境。只存事实，不存渲染后的文本：
 * 提醒文本由 agent-core 按当前 HarnessProfile 渲染（工具对外名称随模型而变）。
 */
export interface TurnContext {
  /** YYYY-MM-DD */
  date: string;
  mode: PermissionMode;
  /** 会话开始时的 git 状态快照（只在首条消息记录） */
  git?: string;
  /** 已安装但未加载的工具：[内部 ID, 一句话说明] */
  deferredTools?: Array<[string, string]>;
  /** 可用技能：[名称, 说明] */
  skills?: Array<[string, string]>;
  /** 用户用 /goal 设定的会话目标 */
  goal?: string;
  /** 本会话还在后台运行、或结束了还没看过结果的命令。这里存的是成文的提醒而不是事实：状态不变时文本不变，才不会每轮重复提醒 */
  background?: string;
  /**
   * 带给模型的记忆（成文的一段：全文或「标题 — 摘要」的清单）。存成文字而不是引用：
   * 提醒要能从历史逐字节重现，记忆后来改了也不能影响已经发出去的前缀
   */
  memory?: string;
  /** 本会话有循环在运行时给模型的说明（成文的一段，循环不变时文本不变） */
  loop?: string;
}

/**
 * 宿主的检查（钩子、引用核对）写给模型的话：角色是 user，但不是用户说的。
 * 找「用户的上一句话」、数轮次、判断授权的地方都要用它排除
 */
export const isHostCheckMessage = (msg: Pick<CanonicalMessage, 'meta'>): boolean => !!(msg.meta?.hook || msg.meta?.check);

/** 取出消息中的纯文本（用于标题、搜索、导出）。 */
export function messageText(msg: Pick<CanonicalMessage, 'content'>): string {
  return msg.content
    .filter((b): b is TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}
