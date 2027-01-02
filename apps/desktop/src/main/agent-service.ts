import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import {
  buildSystemPrompt,
  trailingAnswer,
  FileReadState,
  ToolRegistry,
  compactIfNeeded,
  estimateMessagesTokens,
  extraDirsSection,
  createOrchestrateTool,
  createSkillTool,
  createTaskTool,
  createTodoWriteTool,
  createToolSearchTool,
  generateTitle,
  lastUserMessage,
  meterProvider,
  runAgent,
  externalName,
  selectProfile,
  StepInterrupter,
  textResult,
  toolSummary,
  type AgentDeps,
  type BeforeEnd,
  type CompactionState,
  type ResearchStyle,
  type SystemPromptInput,
  type TaskInput,
  type Tool,
  type ToolContext,
  type ToolDescribeContext,
  type ToolOutput,
} from '@huaye/agent-core';
import { createPermissionChecker, suggestPattern } from '@huaye/permissions';
import { containerExtraPath, createExecutor, createGuardedFs, detectShell, RemoteConnectFailure, RemoteSessionError } from '@huaye/sandbox';
import { remoteLocationOf, RemoteUnsupportedError, withChangeNotice, withRunNotice, type RemoteProjects, type RemoteRuntime } from './remote-projects';
import { createBuiltinTools, type ToolServices } from '@huaye/tools';
import type { CliCommand, CliSessionState } from '@huaye/claude-cli';
import {
  hookApplies,
  isHostCheckMessage,
  MAX_STEPS_DEFAULT,
  MEMORY_READ_TOOL,
  messageText,
  newId,
  resolveCompactionTrigger,
  routeEngine,
  SCHEDULE_WAKEUP_TOOL,
  type AgentEvent,
  type ApprovalRequest,
  type ApprovalResponse,
  type CanonicalMessage,
  type ContentBlock,
  type ConversationRecord,
  type EngineRoute,
  type ExtraUsageInput,
  type InboundMessage,
  type MessageSource,
  type ModelProvider,
  type PermissionRule,
  type ProjectRecord,
  type ResearchAvailability,
  type ResearchSummary,
  type TurnContext,
  type GuardedFs,
} from '@huaye/shared';
import type { Store } from '@huaye/storage';
import {
  QUEUE_LIMIT,
  TEXT_ATTACHMENT_MAX_CHARS,
  type Attachment,
  type CompactResult,
  type RunState,
  type SendInput,
  type SendResult,
  type SteerResult,
} from '../shared/api';
import type { AssetStore } from './assets';
import type { CheckpointManager } from './checkpoints';
import type { MediaService } from './media-service';
import type { ProviderService } from './provider-service';
import type { WebService } from './web-service';
import type { SkillsService } from './skills-service';
import { gitSnapshot, remoteGit } from './git';
import { usableExtraDirs } from './extra-dirs';
import { ruleOwnerId, rulesForProject } from './project-rules';
import { memoryOwnerId, renderMemories } from './memory-context';
import type { ClaudeCliService } from './claude-cli-service';
import { createRunReviewer, type CallLog } from './auto-review';
import { createRunHooks, subagentHooks } from './hooks';
import { appendTurnNote, autoVerifyTurnNote, createAutoVerify, type VerifyState } from './auto-verify';
import { hostToolName } from './cli-host-tools';
import { buildCliSystemPrompt, hasUnsupportedAttachments, runCliTurn, withTurnContext } from './cli-engine';
import { afterContextStart, cliSessionKey, contextStartKey, goalKey, normalizeGoal } from './session-state';
import { InputQueue, type Queued, type RunReason } from './input-queue';
import { placeRunEnd, type RunEndEvent } from './run-end';
import { createResearchRun } from './research';
import { documentAttachmentText, fileBlock } from './attachment-text';
import { mt, mtText } from './i18n';
import { anchorAt, fork, startOf, summarize, switchTo, type BranchBook } from './branches';
import type { BranchInfo } from '../shared/api';

/** 单次运行的临时覆盖；未给出的项沿用全局设置。 */
type RunOptions = Pick<SendInput, 'thinking' | 'thinkingEffort'> & {
  /** 开跑前先把排队的输入写成用户消息（上一轮答完后才到的排队项） */
  drainQueued?: boolean;
};

/** 运行中排队的原始输入；交给模型时才转成消息，附件也到那时才落盘，撤回的就不留痕迹 */
interface QueuedInput {
  text: string;
  attachments: Attachment[];
  opts: RunOptions;
  /** 由另一个会话送来；用户自己发的没有 */
  from?: MessageSource;
  /** 要做深度研究。不会并进正在进行的一轮，而是等它结束后单独开一轮 */
  research?: boolean;
}

/** 记在消息上：自动模式的判断器靠它认出这不是用户说的话 */
const sourceMeta = (from?: MessageSource): NonNullable<CanonicalMessage['meta']> =>
  from ? { fromSession: { conversationId: from.conversationId, title: from.title } } : {};

/**
 * 这一轮是不是深度研究：看触发它的那条用户消息。钩子的反馈、引用核对之后接着做的仍是同一轮，
 * 从那里重新生成时也要认得出来，所以跳过它们往前找
 */
const isResearchTurn = (history: readonly CanonicalMessage[]): boolean =>
  !!history.findLast((m) => m.role === 'user' && !isHostCheckMessage(m) && !m.content.some((b) => b.type === 'tool_result'))?.meta?.research;

const toInbound = (items: ReadonlyArray<Queued<QueuedInput>>): InboundMessage[] =>
  items.flatMap(({ id, text, from }) => (from ? [{ id, text, from }] : []));

interface ActiveRun {
  runId: string;
  conversationId: string;
  ctrl: AbortController;
  /** 立即插话用：只打断当前步骤，不结束整轮 */
  interrupter: StepInterrupter;
}

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (r: ApprovalResponse) => void;
  reject: (e: Error) => void;
}

export interface AgentServiceDeps {
  store: Store;
  providers: ProviderService;
  assets: AssetStore;
  checkpoints: CheckpointManager;
  /** 远程项目的连接；测试里不关心远程时可以不给，此时远程项目直接报「暂不支持」 */
  remote?: RemoteProjects;
  /** 远程项目里 AI 改了文件、跑完了命令：通知界面刷新（远程没有文件监听）。不给 paths 表示不知道哪些变了 */
  remoteChanged?(projectId: string, paths?: string[]): void;
  media: MediaService;
  web: WebService;
  /** PDF 的文字提取和打印；测试里可以不给，这时读写 PDF 的功能不可用 */
  documents?: NonNullable<ToolServices['documents']>;
  skills: SkillsService;
  cli: ClaudeCliService;
  dataDir: string;
  broadcast(event: AgentEvent & { conversationId: string }): void;
  conversationUpdated(c: ConversationRecord): void;
  /** 把别的会话送来、没来得及处理的消息放进那个会话的输入框；没有窗口能接时返回 false */
  returnToComposer?(conversationId: string, items: InboundMessage[]): boolean;
  notify(title: string, body: string): void;
  extraTools?(): import('@huaye/agent-core').Tool<unknown, ToolServices>[];
  /** 主进程自己实现的工具（浏览器、后台任务、跨会话…），见 main/tools；两种引擎都能用 */
  hostTools?(scope: { conversationId: string; projectId?: string; projectRoot: string | null; remote?: boolean }): import('@huaye/agent-core').Tool<unknown, ToolServices>[];
  /** 这个会话的后台命令有需要让模型知道的情况时，返回一段提醒 */
  backgroundReminder?(conversationId: string): string | null;
  /** 这个会话有循环在进行时，返回给模型的说明；toolName 是模型看到的 schedule_wakeup 的名字 */
  loopReminder?(conversationId: string, toolName: string): string | null;
  /** 项目的开发服务器状态与自动验证开关 */
  autoVerify?(projectId: string): VerifyState;
}

/** 本地日期：模型要的是用户所在时区的"今天"，不是 UTC */
function localDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 子代理进度里显示的一句话：工具标题 + 最有辨识度的参数 */
/** 子代理进度里的一步（只给用户看）：优先用工具自己的结构化摘要以跟随界面语言，不行再退回「工具名 + 主参数」 */
function describeCall(reg: ToolRegistry<ToolServices>, name: string, input: unknown, dctx: ToolDescribeContext): string {
  const t = reg.get(name);
  const parsed = t?.inputSchema.safeParse(input);
  if (t && parsed?.success) {
    try {
      const action = t.describe(parsed.data, dctx);
      return mtText(action.summaryRef, action.summary);
    } catch {
      // describe 可能因路径越界等抛错；进度文字不值得因此中断，用下面的简述
    }
  }
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const arg = ['path', 'pattern', 'command', 'url', 'query'].map((k) => obj[k]).find((v) => typeof v === 'string');
  return `${t?.title ?? name}${typeof arg === 'string' ? ` ${arg.slice(0, 80)}` : ''}`;
}

/** 在助手消息上记下实际使用的引擎；模型本来就用内置引擎时不记，避免界面上多余的标记 */
function tagEngine(m: CanonicalMessage, route: EngineRoute): CanonicalMessage {
  if (m.role !== 'assistant' || (route.engine === 'builtin' && !route.fallback)) return m;
  return { ...m, meta: { ...m.meta, engine: route.engine, ...(route.fallback ? { engineFallback: route.fallback } : {}) } };
}

const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|typescript|x-yaml|yaml|toml|x-sh))/;

export class AgentService {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly approvals = new Map<string, PendingApproval>();
  /** 会话级「本会话允许」规则，存在内存中 */
  private readonly sessionRules = new Map<string, PermissionRule[]>();
  private readonly checker = createPermissionChecker();
  /** 按会话保存文件读取状态：跨轮次有效（模型在上一轮读过的文件，这一轮仍可直接编辑） */
  private readonly readStates = new Map<string, FileReadState>();
  /** 按会话排队的输入；只在内存里，应用退出即丢弃（运行本身也会随之中断） */
  private readonly queue = new InputQueue<QueuedInput>(QUEUE_LIMIT);

  constructor(private readonly d: AgentServiceDeps) {}

  /**
   * 不产生助手消息的请求（标题、压缩、审核、子代理）的用量没有消息可以挂，经这一层记进流水。
   * providerId 单独传：审核可以用另一个服务商。
   */
  private metered(provider: ModelProvider, conversationId: string, kind: ExtraUsageInput['kind'], providerId: string): ModelProvider {
    return meterProvider(provider, (usage, model) => this.d.store.addUsage({ conversationId, kind, providerId, model, usage }));
  }

  activeRuns(): RunState[] {
    return [...this.runs.values()].map((r) => {
      const inbound = toInbound(this.queue.items(r.conversationId));
      return { conversationId: r.conversationId, runId: r.runId, ...(inbound.length ? { inbound } : {}) };
    });
  }

  /** 停在等用户批准的会话 */
  awaitingApproval(): string[] {
    return [...this.approvals.values()].map((p) => p.request.conversationId);
  }

  // ───────────────────────── 入口 ─────────────────────────

  /** from：由另一个会话送来时给出，排队期间界面据此显示来源。loopRound：由会话内循环发起时给出，是第几轮 */
  async send(input: SendInput, from?: MessageSource, opts?: { loopRound?: number }): Promise<SendResult> {
    const { store } = this.d;
    let conv = store.getConversation(input.conversationId);
    if (!conv) throw new Error(mt('error.conversationMissing'));

    const patch: Partial<ConversationRecord> = {};
    if (input.providerId && input.providerId !== conv.providerId) patch.providerId = input.providerId;
    if (input.model && input.model !== conv.model) patch.model = input.model;
    if (input.mode && input.mode !== conv.mode) patch.mode = input.mode;
    if (input.research) {
      // 界面发送前已经查过；这里兜底。放在改会话之前：没发出去就不该留下别的变化
      const next = { ...conv, ...patch };
      const { providerId, model } = this.resolveModel(next, next.projectId ? store.getProject(next.projectId) : undefined);
      this.assertResearch(providerId, model);
    }
    if (Object.keys(patch).length) conv = store.updateConversation(conv.id, patch);

    const active = this.runs.get(conv.id);
    if (active) {
      const r = this.enqueue(conv.id, active.runId, input, from);
      // 研究要等这一轮结束后单独开一轮，打断了也没有新消息可以交给模型
      if (input.steer && this.nextBatch(conv.id)) active.interrupter.interrupt();
      return r;
    }

    const content = await this.buildUserContent(input.text, input.attachments ?? [], conv.id);
    // 处理附件期间别处可能已经开了一轮（循环到点、另一个会话送来消息）：再看一次，否则同一个会话会同时跑两轮
    const started = this.runs.get(conv.id);
    if (started) return this.enqueue(conv.id, started.runId, input, from);
    const meta = { ...sourceMeta(from), ...(opts?.loopRound === undefined ? {} : { loop: { round: opts.loopRound } }), ...(input.research ? { research: true } : {}) };
    const userMsg: CanonicalMessage = {
      id: newId('msg'),
      role: 'user',
      content,
      createdAt: Date.now(),
      ...(Object.keys(meta).length ? { meta } : {}),
    };
    store.appendMessage(conv.id, userMsg);
    this.d.conversationUpdated(store.getConversation(conv.id)!);
    return this.start(conv, { thinking: input.thinking, thinkingEffort: input.thinkingEffort });
  }

  async regenerate(conversationId: string, fromMessageId?: string): Promise<RunState | null> {
    const { store } = this.d;
    const conv = store.getConversation(conversationId);
    if (!conv || this.runs.has(conversationId)) return null;
    const msgs = store.listMessages(conversationId);
    let cutId = fromMessageId;
    if (!cutId) {
      // 最后一条用户消息之后的所有内容。钩子的反馈、引用核对也在其中：它们说的是旧回答的问题
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user' && !isHostCheckMessage(m) && !m.content.some((b) => b.type === 'tool_result'));
      const idx = lastUser ? msgs.indexOf(lastUser) : -1;
      cutId = msgs[idx + 1]?.id;
    }
    if (cutId) {
      const idx = msgs.findIndex((m) => m.id === cutId);
      this.saveBranch(conversationId, anchorAt(msgs, idx), msgs.slice(idx));
      store.truncateFrom(conversationId, cutId);
    }
    return this.start(conv, {});
  }

  async editAndResend(conversationId: string, messageId: string, text: string): Promise<RunState | null> {
    const { store } = this.d;
    const conv = store.getConversation(conversationId);
    if (!conv || this.runs.has(conversationId)) return null;
    const msgs = store.listMessages(conversationId);
    const idx = msgs.findIndex((m) => m.id === messageId);
    const original = msgs[idx];
    // 钩子的输出、引用核对不是用户写的，不能改了再发
    if (!original || original.role !== 'user' || isHostCheckMessage(original)) return null;
    this.saveBranch(conversationId, anchorAt(msgs, idx), msgs.slice(idx));
    store.truncateFrom(conversationId, messageId);
    const content: ContentBlock[] = [
      ...original.content.filter((b) => b.type !== 'text'),
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
    ];
    store.appendMessage(conversationId, { id: newId('msg'), role: 'user', content, createdAt: Date.now(), ...(original.meta?.research ? { meta: { research: true } } : {}) });
    return this.start(conv, {});
  }

  researchAvailability(providerId: string, model: string): ResearchAvailability {
    if (!this.d.web.searchAvailable()) return 'no-search';
    return this.d.providers.modelInfo(providerId, model).capabilities.tools ? 'ok' : 'no-tools';
  }

  private assertResearch(providerId: string, model: string): void {
    const a = this.researchAvailability(providerId, model);
    if (a !== 'ok') throw new Error(mt(a === 'no-search' ? 'error.researchNoSearch' : 'error.researchNoTools'));
  }

  branches(conversationId: string): Record<string, BranchInfo> {
    return summarize(this.branchBook(conversationId), this.d.store.listMessages(conversationId));
  }

  /** 切换分叉点的版本，返回切换后的完整消息列表；运行中不允许切换 */
  switchBranch(conversationId: string, anchor: string, index: number): CanonicalMessage[] | null {
    const { store } = this.d;
    if (this.runs.has(conversationId)) return null;
    const msgs = store.listMessages(conversationId);
    const start = startOf(msgs, anchor);
    if (start < 0) return null;
    const r = switchTo(this.branchBook(conversationId), anchor, msgs.slice(start), index);
    if (!r) return null;
    const first = msgs[start];
    if (first) store.truncateFrom(conversationId, first.id);
    for (const m of r.tail) store.appendMessage(conversationId, m, { touch: false });
    store.setKv(`branches:${conversationId}`, r.book);
    // 换了一条线，之前的压缩摘要和读取记录都对应旧内容
    store.setKv(`compaction:${conversationId}`, null);
    store.setKv(cliSessionKey(conversationId), null);
    this.readStates.delete(conversationId);
    return store.listMessages(conversationId);
  }

  private branchBook(conversationId: string): BranchBook {
    return this.d.store.getKv<BranchBook>(`branches:${conversationId}`, {});
  }

  private saveBranch(conversationId: string, anchor: string, tail: CanonicalMessage[]): void {
    if (!tail.length) return;
    this.d.store.setKv(`branches:${conversationId}`, fork(this.branchBook(conversationId), anchor, tail));
  }

  goal(conversationId: string): string | null {
    return normalizeGoal(this.d.store.getKv<string | null>(goalKey(conversationId), null));
  }

  /** 目标只是记下来：不影响运行，下一次请求时随提醒告诉模型 */
  setGoal(conversationId: string, goal: string | null): string | null {
    const g = normalizeGoal(goal);
    this.d.store.setKv(goalKey(conversationId), g);
    return g;
  }

  contextStart(conversationId: string): string | null {
    return this.d.store.getKv<string | null>(contextStartKey(conversationId), null);
  }

  /** /clear 与它的撤销。消息保留、照常显示，只是起点及之前的不再发给模型 */
  setContextStart(conversationId: string, messageId: string | null): boolean {
    const { store } = this.d;
    if (this.runs.has(conversationId)) return false;
    if (messageId && !store.listMessages(conversationId).some((m) => m.id === messageId)) return false;
    store.setKv(contextStartKey(conversationId), messageId);
    // 旧摘要对应的是另一段历史：清空后它多余，撤销后它只覆盖起点之后的部分，套上去会吞掉更早的消息
    store.setKv(`compaction:${conversationId}`, null);
    store.setKv(cliSessionKey(conversationId), null);
    return true;
  }

  /** /compact：不等阈值，立即把较早的历史摘要掉；与自动压缩共用同一份摘要状态 */
  async compact(conversationId: string): Promise<CompactResult> {
    const { store } = this.d;
    if (this.runs.has(conversationId)) return { status: 'running' };
    const conv = store.getConversation(conversationId);
    if (!conv) return { status: 'nothing' };
    try {
      const project = conv.projectId ? store.getProject(conv.projectId) : undefined;
      const { providerId, model } = this.resolveModel(conv, project);
      const provider = this.metered(this.d.providers.get(providerId), conv.id, 'compact', providerId);
      const info = this.d.providers.modelInfo(providerId, model);
      const key = `compaction:${conv.id}`;
      const base = {
        messages: afterContextStart(store.listMessages(conv.id), this.contextStart(conv.id)),
        provider,
        model,
        contextWindow: info.contextWindow,
        previous: store.getKv<CompactionState | null>(key, null),
        signal: new AbortController().signal,
      };
      // 预算给到无穷大只会套用已有摘要、不发请求，用来算压缩前模型实际看到的大小
      const current = await compactIfNeeded({ ...base, triggerTokens: Number.POSITIVE_INFINITY });
      // 用户主动要求压缩：只保留最后一轮原文（findCutIndex 会退到最近一条用户消息），短对话也能压
      const r = await compactIfNeeded({ ...base, triggerTokens: 0, keepRecent: 2 });
      if (!r.compacted || !r.state) return { status: 'nothing' };
      const before = estimateMessagesTokens(current.messages);
      const after = estimateMessagesTokens(r.messages);
      // 历史很短时摘要可能比原文还长，存下来只会更费上下文
      if (after >= before) return { status: 'nothing' };
      store.setKv(key, r.state);
      // CLI 的会话里还是完整历史，丢弃后下一轮带着摘要重建
      store.setKv(cliSessionKey(conv.id), null);
      return { status: 'compacted', before, after };
    } catch (e) {
      return { status: 'error', message: (e as Error).message };
    }
  }

  unqueue(conversationId: string, id: string): boolean {
    if (!this.queue.remove(conversationId, id)) return false;
    this.emitQueue(conversationId, this.runs.get(conversationId)?.runId ?? '');
    return true;
  }

  steer(conversationId: string): SteerResult {
    const active = this.runs.get(conversationId);
    if (!active || !this.nextBatch(conversationId)) return 'none';
    active.interrupter.interrupt();
    return 'interrupted';
  }

  stop(conversationId: string): void {
    this.runs.get(conversationId)?.ctrl.abort();
  }

  stopAll(): void {
    for (const r of this.runs.values()) r.ctrl.abort();
  }

  respondApproval(resp: ApprovalResponse): void {
    const p = this.approvals.get(resp.requestId);
    if (!p) return;
    this.approvals.delete(resp.requestId);
    const { request } = p;
    if (resp.choice === 'allow_session' || resp.choice === 'allow_always') {
      const conv = this.d.store.getConversation(request.conversationId);
      const project = conv?.projectId ? this.d.store.getProject(conv.projectId) : undefined;
      const pattern = request.suggestedPattern ?? suggestPattern(request.action, remoteLocationOf(project)?.root ?? project?.path ?? null);
      if (resp.choice === 'allow_session') {
        const list = this.sessionRules.get(request.conversationId) ?? [];
        list.push({ id: newId('srule'), effect: 'allow', pattern, scope: 'session', scopeId: request.conversationId, createdAt: Date.now() });
        this.sessionRules.set(request.conversationId, list);
      } else {
        this.d.store.addRule({
          effect: 'allow',
          pattern,
          scope: project ? 'project' : 'global',
          scopeId: project && ruleOwnerId(project),
        });
      }
    }
    p.resolve(resp);
  }

  // ───────────────────────── 内部 ─────────────────────────

  private enqueue(conversationId: string, runId: string, input: SendInput, from?: MessageSource): SendResult {
    const attachments = input.attachments ?? [];
    if (!input.text.trim() && !attachments.length) throw new Error(mt('error.emptyMessage'));
    const queuedId = this.queue.add(conversationId, {
      text: input.text,
      attachments,
      opts: { thinking: input.thinking, thinkingEffort: input.thinkingEffort },
      ...(from ? { from } : {}),
      ...(input.research ? { research: true } : {}),
    });
    if (!queuedId) throw new Error(mt('error.queueFull', { count: QUEUE_LIMIT }));
    this.emitQueue(conversationId, runId);
    return { conversationId, runId, queuedId };
  }

  private emitQueue(conversationId: string, runId: string, returned: string[] = []): void {
    const items = this.queue.items(conversationId);
    const inbound = toInbound(items);
    this.d.broadcast({
      type: 'queue_updated',
      runId,
      ids: items.map((q) => q.id),
      ...(returned.length ? { returned } : {}),
      ...(inbound.length ? { inbound } : {}),
      conversationId,
    });
  }

  /**
   * 从队首起可以一起交给模型的有几条。研究单独成一轮：规程、账本、核对都在开跑时定下，
   * 并进别的轮里就只剩下一个问题。opening：新的一轮正要开始，这时队首的研究可以取，但只取它一条
   */
  private nextBatch(conversationId: string, opening = false): number {
    const items = this.queue.items(conversationId);
    const at = items.findIndex((q) => q.research);
    if (at === 0) return opening ? 1 : 0;
    return at < 0 ? items.length : at;
  }

  /** 取走排队的输入并转成用户消息。先同步摘下再 await，期间新到的排队项留给下一次 */
  private async takeQueued(conversationId: string, runId: string, opening = false): Promise<CanonicalMessage[]> {
    const items = this.queue.take(conversationId, this.nextBatch(conversationId, opening));
    if (!items.length) return [];
    this.emitQueue(conversationId, runId);
    const out: CanonicalMessage[] = [];
    for (const q of items) {
      const content = await this.buildUserContent(q.text, q.attachments, conversationId);
      const meta = { ...sourceMeta(q.from), ...(q.research ? { research: true } : {}) };
      out.push({ id: newId('msg'), role: 'user', content, createdAt: Date.now(), ...(Object.keys(meta).length ? { meta } : {}) });
    }
    return out;
  }

  /**
   * 运行结束后处理残留的排队项：正常答完说明这些是收尾时才到的，接着开一轮；
   * 被停止或出错则退回输入框，由用户决定还要不要发。
   */
  private settleQueue(conversationId: string, runId: string, reason: RunReason | undefined): void {
    const conv = this.d.store.getConversation(conversationId);
    const r = this.queue.settle(conversationId, conv ? reason : undefined);
    // 排在研究后面的这次还取不到，运行选项要用取得到的最后一条的
    const last = this.queue.items(conversationId)[this.nextBatch(conversationId, true) - 1];
    if (r.action === 'restart' && conv) this.start(conv, { ...(last ?? r.last).opts, drainQueued: true });
    else if (r.action === 'return') {
      this.emitQueue(conversationId, runId, r.items.filter((q) => !q.from).map((q) => q.id));
      const inbound = toInbound(r.items);
      if (conv && inbound.length) this.returnInbound(conversationId, inbound);
    }
  }

  /** 别的会话送来的消息与用户自己排队的同样处理：退回输入框。没有窗口能接时写进会话记录，否则就丢了 */
  private returnInbound(conversationId: string, items: InboundMessage[]): void {
    if (this.d.returnToComposer?.(conversationId, items)) return;
    const { store } = this.d;
    for (const { text, from } of items) {
      store.appendMessage(conversationId, { id: newId('msg'), role: 'user', content: [{ type: 'text', text }], createdAt: Date.now(), meta: sourceMeta(from) });
    }
    this.d.conversationUpdated(store.getConversation(conversationId)!);
  }

  private async buildUserContent(text: string, attachments: Attachment[], conversationId: string): Promise<ContentBlock[]> {
    const blocks: ContentBlock[] = [];
    for (const att of attachments) {
      const data = Buffer.from(att.data, 'base64');
      const asset = await this.d.assets.save(data, { mimeType: att.mimeType, name: att.name, conversationId });
      if (att.mimeType.startsWith('image/')) {
        blocks.push({ type: 'image', mimeType: att.mimeType, source: { kind: 'asset', assetId: asset.id } });
      } else if (TEXT_MIME.test(att.mimeType) || /\.(md|txt|csv|ts|tsx|js|jsx|py|java|go|rs|c|cpp|h|cs|json|ya?ml|toml|html|css|sql|sh|ps1)$/i.test(att.name)) {
        const content = data.toString('utf8').slice(0, TEXT_ATTACHMENT_MAX_CHARS);
        blocks.push({ type: 'text', text: fileBlock(att.name, content) });
      } else {
        const doc = await documentAttachmentText(att.name, data, TEXT_ATTACHMENT_MAX_CHARS);
        if (doc?.ok) {
          blocks.push({ type: 'text', text: fileBlock(att.name, doc.text) });
          continue;
        }
        blocks.push({ type: 'file', mimeType: att.mimeType, name: att.name, source: { kind: 'asset', assetId: asset.id } });
        // 读不出来时把原因告诉模型：否则它只会看到一个打不开的文件，没法向用户解释
        if (doc) blocks.push({ type: 'text', text: fileBlock(att.name, `（这个文件的内容没能读出来：${doc.reason}。）`) });
      }
    }
    if (text.trim()) blocks.push({ type: 'text', text });
    if (!blocks.length) throw new Error(mt('error.emptyMessage'));
    return blocks;
  }

  private resolveModel(conv: ConversationRecord, project?: ProjectRecord): { providerId: string; model: string } {
    const s = this.d.store.getSettings();
    const providerId = conv.providerId ?? project?.providerId ?? s.defaultProviderId;
    const model = conv.model ?? project?.model ?? s.defaultModel;
    if (!providerId || !model) throw new Error(mt('error.noModel'));
    return { providerId, model };
  }

  private async loadProjectMemory(root: string): Promise<string> {
    for (const name of ['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md']) {
      try {
        return await readFile(join(root, name), 'utf8');
      } catch {
        // 尝试下一个
      }
    }
    return '';
  }

  /** 远程项目的说明文件经文件接口读 */
  private async loadRemoteMemory(fs: GuardedFs): Promise<string> {
    for (const name of ['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md']) {
      try {
        return await fs.readText(name);
      } catch (e) {
        // 连接断了时不能当成「没有说明文件」继续跑：后面每个工具调用都会失败
        if (e instanceof RemoteSessionError || e instanceof RemoteConnectFailure) throw e;
      }
    }
    return '';
  }

  private start(conv: ConversationRecord, opts: RunOptions): RunState {
    const runId = newId('run');
    const ctrl = new AbortController();
    const interrupter = new StepInterrupter();
    this.runs.set(conv.id, { runId, conversationId: conv.id, ctrl, interrupter });
    let reason: RunReason | undefined;
    void this.execute(conv, runId, ctrl, interrupter, opts)
      .then((r) => {
        reason = r;
        if (r !== 'cancelled') this.markUnread(conv.id);
      })
      .finally(() => {
        this.runs.delete(conv.id);
        this.d.checkpoints.endRun(runId);
        for (const [id, p] of this.approvals) {
          if (p.request.runId === runId) {
            this.approvals.delete(id);
            p.reject(new Error('run ended'));
          }
        }
        // 放在 runs.delete 之后的同一同步块里：此后到达的 send 会直接开新一轮，不会再进这个队列
        this.settleQueue(conv.id, runId, reason);
      });
    return { conversationId: conv.id, runId };
  }

  /** 主进程不知道用户在看哪个会话，一律标未读；正看着的话界面会立刻标回已读 */
  private markUnread(conversationId: string): void {
    const { store } = this.d;
    // 运行期间会话可能已被删除
    if (!store.getConversation(conversationId)) return;
    this.d.conversationUpdated(store.setConversationUnread(conversationId, true));
  }

  private async execute(
    conv: ConversationRecord,
    runId: string,
    ctrl: AbortController,
    interrupter: StepInterrupter,
    opts: RunOptions,
  ): Promise<RunReason> {
    const { store } = this.d;
    const emit = (e: AgentEvent) => this.d.broadcast({ ...e, conversationId: conv.id });
    if (opts.drainQueued) {
      for (const m of await this.takeQueued(conv.id, runId, true)) store.appendMessage(conv.id, m);
      this.d.conversationUpdated(store.getConversation(conv.id) ?? conv);
    }

    let providerId: string;
    let model: string;
    const project = conv.projectId ? store.getProject(conv.projectId) : undefined;
    try {
      ({ providerId, model } = this.resolveModel(conv, project));
    } catch (e) {
      emit({ type: 'run_start', runId, conversationId: conv.id });
      this.saveError(conv.id, runId, (e as Error).message, emit);
      return 'error';
    }

    const history = store.listMessages(conv.id);
    const research = isResearchTurn(history) ? createResearchRun((summary) => emit({ type: 'research', runId, summary })) : null;
    let provider;
    try {
      provider = this.d.providers.get(providerId);
      // 重新生成、编辑重发、排队的都不经过 send 里的检查，期间设置也可能变了
      if (research) this.assertResearch(providerId, model);
    } catch (e) {
      emit({ type: 'run_start', runId, conversationId: conv.id });
      this.saveError(conv.id, runId, (e as Error).message, emit);
      return 'error';
    }

    // 远程项目先连上：连不上时这一轮没法做任何事，直接把原因告诉用户
    let remote: RemoteRuntime | null = null;
    const remoteLocation = remoteLocationOf(project);
    if (remoteLocation) {
      try {
        if (!this.d.remote) throw new RemoteUnsupportedError();
        remote = await this.d.remote.runtime(remoteLocation);
      } catch (e) {
        emit({ type: 'run_start', runId, conversationId: conv.id });
        this.saveError(conv.id, runId, (e as Error).message, emit);
        return 'error';
      }
    }

    const settings = store.getSettings();
    const info = this.d.providers.modelInfo(providerId, model);
    // 远程项目时是远程的绝对路径（POSIX），下面凡是拿它做路径运算的地方都要按 POSIX 规则
    const projectRoot = remote ? remote.root : (project?.path ?? null);
    const workspace = join(this.d.dataDir, 'workspace', conv.id);
    if (!projectRoot) mkdirSync(workspace, { recursive: true });
    const cwd = projectRoot ?? workspace;
    // 开跑时定下来：中途增删文件夹从下一轮起生效，免得同一轮里提示词、沙箱、权限各说各话
    const extraDirs = projectRoot && !remote ? await usableExtraDirs(projectRoot, conv.extraDirs) : [];

    const changed = project && this.d.remoteChanged ? (paths?: string[]) => this.d.remoteChanged?.(project.id, paths) : undefined;
    const remoteFs = remote && this.d.remote ? this.d.remote.fsOf(remote) : undefined;
    const baseFs = remote && remoteFs ? (changed ? withChangeNotice(remoteFs, remote.root, changed) : remoteFs) : createGuardedFs({
      cwd,
      readRoots: [],
      writeRoots: projectRoot ? [projectRoot, ...extraDirs] : [workspace],
      trash: async (p) => {
        const { shell } = await import('electron');
        await shell.trashItem(p);
      },
    });
    // 检查点里记的项目位置：远程项目记位置串，撤销时据它找回远程的文件接口
    const fs = projectRoot && project
      ? this.d.checkpoints.wrapFs(baseFs, { conversationId: conv.id, runId, projectRoot: project.path })
      : baseFs;
    const shellInfo = detectShell();
    const sandbox = project?.sandbox ?? 'host-restricted';
    const remoteExec = remote && this.d.remote ? this.d.remote.executorOf(remote) : undefined;
    const exec = remoteExec
      ? changed
        ? withRunNotice(remoteExec, () => changed())
        : remoteExec
      : projectRoot
        ? createExecutor(sandbox, { workspaceRoot: projectRoot, extraRoots: extraDirs })
        : null;
    // 权限判断要按远程的路径规则和主目录来：本机是 Windows 时，用本机的规则会把 /home/x 当成带盘符的路径
    const checker = remote
      ? createPermissionChecker({ platform: remote.platform, homeDir: remote.info.home, extraSensitivePaths: remote.deny })
      : this.checker;
    const extraDirInfo = extraDirs.map((path, i) => ({ path, ...(sandbox === 'docker' ? { commandPath: containerExtraPath(i) } : {}) }));

    const imageAvailable = this.d.media.imageAvailable();
    const videoAvailable = this.d.media.videoAvailable();
    const searchAvailable = this.d.web.searchAvailable();
    const tools = createBuiltinTools({
      files: !!projectRoot,
      shell: !!projectRoot,
      web: true,
      search: searchAvailable,
      image: imageAvailable,
      video: videoAvailable,
      deck: true,
    });
    // MCP 工具数量和 schema 都不可控，一律 deferred，按需加载
    for (const t of this.d.extraTools?.() ?? []) tools.register({ ...t, loading: 'deferred' });
    for (const t of this.d.hostTools?.({ conversationId: conv.id, projectId: project?.id, projectRoot: projectRoot ?? null, remote: !!remote }) ?? []) tools.register(t);
    const profile = selectProfile(model, provider.config.protocol);
    // 项目里的技能要读本机目录，远程项目只有用户自己的技能
    const skillSource = this.d.skills.source(remote ? null : projectRoot);
    const skills = skillSource.list();
    tools.register(createTodoWriteTool<ToolServices>());
    if (skills.length) tools.register(createSkillTool<ToolServices>(skillSource));
    if (tools.list().some((t) => t.loading === 'deferred')) tools.register(createToolSearchTool(tools, () => profile));

    const web = {
      fetch: (url: string, signal: AbortSignal) => this.d.web.fetch(url, signal),
      search: searchAvailable ? (q: string, signal: AbortSignal) => this.d.web.search(q, signal) : undefined,
    };
    const services: ToolServices = {
      assets: {
        save: (data, meta) => this.d.assets.save(data, { ...meta, conversationId: conv.id }),
        read: (id) => this.d.assets.read(id),
      },
      media: {
        imageAvailable: () => imageAvailable,
        videoAvailable: () => videoAvailable,
        generateImage: (req, signal) => this.d.media.generateImage(req, signal),
        generateVideo: (req, onProgress, signal) => this.d.media.generateVideo(req, onProgress, signal),
      },
      decks: {
        get: (id) => store.getDeck(id),
        save: (input) => store.saveDeck({ ...input, conversationId: conv.id }),
        latest: () => store.listDecks(conv.id)[0],
      },
      web: research ? research.track(web) : web,
      ...(this.d.documents ? { documents: this.d.documents } : {}),
    };

    let readState = this.readStates.get(conv.id);
    if (!readState) this.readStates.set(conv.id, (readState = new FileReadState()));

    let memory = '';
    try {
      memory = remote ? await this.loadRemoteMemory(baseFs) : projectRoot ? await this.loadProjectMemory(projectRoot) : '';
    } catch (e) {
      emit({ type: 'run_start', runId, conversationId: conv.id });
      this.saveError(conv.id, runId, (e as Error).message, emit);
      return 'error';
    }
    const systemInput: SystemPromptInput = {
      platform: remote ? remote.platform : process.platform,
      ...(remote ? { remoteHost: remote.label } : {}),
      projectRoot,
      projectName: project?.name,
      extraDirs: extraDirInfo,
      projectMemory: memory,
      shell: remote ? { kind: posix.basename(remote.info.shell) || 'sh', path: remote.info.shell } : projectRoot ? shellInfo : null,
      sandboxLevel: projectRoot && !remote ? project?.sandbox : undefined,
      globalInstructions: settings.globalInstructions,
      custom: conv.systemPrompt,
      profile,
      // 与 createRunHooks 的条件一致：没有项目或没有适用的钩子时不提
      hooks: !!project && !!exec && (settings.hooks ?? []).some((r) => hookApplies(r, ruleOwnerId(project))),
    };
    // 模型不能调用工具时只带记忆的内容，不教它存：说了也做不到
    // 研究的规程只给主代理：子代理的任务说明由主代理按规程写全
    const researchStyle: ResearchStyle | undefined = research ? 'orchestrate' : undefined;
    const system = buildSystemPrompt({ ...systemInput, memory: settings.memoryEnabled && info.capabilities.tools, research: researchStyle });

    const permissionContext = () => ({
      mode: conv.mode,
      projectRoot,
      extraWritableRoots: projectRoot ? extraDirs : [workspace],
      rules: [...rulesForProject(store.listRules(), project), ...(this.sessionRules.get(conv.id) ?? [])],
    });

    // info 来自存储时已合并用户的手动修正，所以手动开启「思考」的模型也会带上思考参数
    const thinkingOn = (opts.thinking ?? settings.thinkingEnabled) && info.capabilities.thinking;
    const thinkingEffort = opts.thinkingEffort ?? settings.thinkingEffort ?? 'medium';
    // 用户手动设过最大输出就照用（那是他们确认过网关能接受的值）；自动值再按是否思考封顶，避免默认预留过多
    const maxTokens = info.limitOverrides?.maxOutputTokens ?? Math.min(info.maxOutputTokens || 8192, thinkingOn ? 32000 : 16000);
    const compactionKey = `compaction:${conv.id}`;
    /** 模型实际该看到的历史：/clear 起点之后，并套用已有摘要。预算给到无穷大，不会发请求 */
    const visibleHistory = async () =>
      (
        await compactIfNeeded({
          messages: afterContextStart(history, this.contextStart(conv.id)),
          provider,
          model,
          contextWindow: info.contextWindow,
          previous: store.getKv<CompactionState | null>(compactionKey, null),
          triggerTokens: Number.POSITIVE_INFINITY,
          signal: ctrl.signal,
        })
      ).messages;
    const route = await this.chooseEngine(
      { protocol: provider.config.protocol, modelId: model, engine: info.engine, sandbox: project?.sandbox, remote: !!remote },
      visibleHistory,
    );
    const isFirstExchange = history.filter((m) => m.role === 'user' && !isHostCheckMessage(m)).length === 1;

    // 本轮环境快照写进用户消息的 meta.context，由 reminders 渲染（ADR 0002 §4）
    const turnUser = lastUserMessage(history);
    if (turnUser) {
      const firstUser = history.find((m) => m.role === 'user' && !m.content.some((b) => b.type === 'tool_result'));
      const isFirst = firstUser?.id === turnUser.id;
      const enabled = new Set(profile.enabledTools(tools.list().map((t) => t.name)));
      const deferred = tools
        .list()
        // CLI 直接列出全部工具，没有「加载」这一步
        .filter((t) => route.engine === 'builtin' && t.loading === 'deferred' && enabled.has(t.name))
        .map((t): [string, string] => [t.name, toolSummary(t as Tool<unknown, unknown>)])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const goal = this.goal(conv.id);
      // 远程项目的 Git 状态要在远程查，这里先不带（M7-13c）
      // 远程项目经远程的执行器问（只在会话的第一轮问一次）
      const gitWhere = remoteExec && remote ? remoteGit(remoteExec, remote.root) : projectRoot;
      const git = isFirst && gitWhere ? (turnUser.meta?.context?.git ?? (await gitSnapshot(gitWhere))) : undefined;
      const background = this.d.backgroundReminder?.(conv.id);
      const shownName = (name: string): string => (route.engine === 'cli' ? hostToolName(name) : externalName(profile, name));
      const readTool = info.capabilities.tools ? shownName(MEMORY_READ_TOOL) : undefined;
      // 模型不能调用工具时不给：说明里教的做法它都做不到
      const loop = info.capabilities.tools ? this.d.loopReminder?.(conv.id, shownName(SCHEDULE_WAKEUP_TOOL)) : undefined;
      const memories = settings.memoryEnabled ? renderMemories(store.listMemoriesFor(memoryOwnerId(store, project?.id)), readTool) : undefined;
      const context: TurnContext = {
        date: localDate(),
        mode: conv.mode,
        ...(git ? { git } : {}),
        ...(deferred.length ? { deferredTools: deferred } : {}),
        ...(skills.length ? { skills: skills.map((s): [string, string] => [s.name, s.description]) } : {}),
        ...(goal ? { goal } : {}),
        ...(background ? { background } : {}),
        ...(memories ? { memory: memories } : {}),
        ...(loop ? { loop } : {}),
      };
      if (JSON.stringify(turnUser.meta?.context) !== JSON.stringify(context)) {
        turnUser.meta = { ...turnUser.meta, context };
        store.updateMessage(turnUser);
      }
    }

    const describeContext = (): ToolDescribeContext => ({
      cwd,
      projectRoot,
      resolvePath: (p) => (remote ? (p.startsWith('/') ? p : posix.join(cwd, p)) : /^([a-zA-Z]:[\\/]|[\\/])/.test(p) ? p : join(cwd, p)),
    });
    const calls: CallLog = [];
    // 一轮一份：主代理和子代理共用计数，换着让子代理去试也算同一轮
    const reviewer = createRunReviewer({
      mode: () => permissionContext().mode,
      messages: () => afterContextStart(store.listMessages(conv.id), this.contextStart(conv.id)),
      calls,
      settings: () => store.getSettings(),
      isEnabled: (id) => !!store.getProvider(id)?.enabled,
      provider: (id) => this.metered(this.d.providers.get(id), conv.id, 'review', id),
      current: { providerId, model },
      projectRoot,
      platform: remote ? remote.platform : process.platform,
    });
    // 一轮一份：接着做的次数按轮计。副本里的会话按父项目算，与项目规则一致
    const hooks =
      project && exec
        ? createRunHooks({ rules: settings.hooks ?? [], projectId: ruleOwnerId(project), cwd, conversationId: conv.id, runId, exec, powershell: exec.level === 'host-restricted' && shellInfo.kind === 'powershell', emit })
        : {};
    // 先跑用户的钩子，它没有意见再核对引用：钩子可能让模型改写回答，改完的那一份才值得核对
    const beforeEnd: BeforeEnd | undefined = research
      ? async (signal, last) => {
          const objection = await hooks.beforeEnd?.(signal);
          // 被打断时结果不会有人用，不能白占一次退回的次数
          return objection ?? (signal.aborted ? null : research.check(last.text));
        }
      : hooks.beforeEnd;
    const makeDeps = (rs: FileReadState,emitEvent: (e: AgentEvent) => void, registry: ToolRegistry<ToolServices>): AgentDeps<ToolServices> => ({
      provider,
      tools: registry,
      permissions: checker,
      permissionContext,
      requestApproval: (request, signal) =>
        new Promise<ApprovalResponse>((resolve, reject) => {
          const suggested = suggestPattern(request.action, projectRoot);
          // 子代理的审批也挂在父运行上：UI 只认识父运行，运行结束时统一清理
          const req = { ...request, runId, suggestedPattern: suggested };
          this.approvals.set(request.id, { request: req, resolve, reject });
          signal.addEventListener('abort', () => {
            this.approvals.delete(request.id);
            reject(new Error('cancelled'));
          });
          if (settings.notifications) this.d.notify(mt('notify.approval'), mtText(request.action.summaryRef, request.action.summary));
        }),
      reviewer,
      ...(hooks.tool ? { hooks: hooks.tool } : {}),
      toolContext: (call, signal, progress): ToolContext<ToolServices> => ({
        cwd,
        projectRoot,
        conversationId: conv.id,
        runId,
        callId: call.id,
        fs,
        exec,
        signal,
        progress,
        readState: rs,
        services,
      }),
      describeContext,
      resolveMedia: (msgs) => this.d.assets.resolveMessages(msgs),
      saveImageOutput: async (mimeType, b64) =>
        (await this.d.assets.save(Buffer.from(b64, 'base64'), { mimeType, conversationId: conv.id })).id,
      audit: (action, decision, call, review) => {
        calls.push({ id: call.id, name: call.name, input: call.input });
        return store.addAudit({
          ts: Date.now(),
          conversationId: conv.id,
          runId,
          tool: action.tool,
          kind: action.kind,
          summary: action.summary,
          summaryRef: action.summaryRef,
          verdict: decision.verdict,
          reason: decision.reason,
          reasonRef: decision.reasonRef,
          detail: { callId: call.id, command: action.command, paths: action.paths, hosts: action.hosts, ...(review ? { review } : {}) },
        });
      },
      auditOutcome: (id, outcome) => store.setAuditOutcome(id, outcome),
      emit: emitEvent,
    });

    const turnMemory = turnUser?.meta?.context?.memory;
    // 子代理：独立上下文、独立读取状态，只把最终结论交回主代理（ADR 0002 §7）
    const runSubagent = async (input: TaskInput, tctx: ToolContext<ToolServices>, onStep: (steps: number, action: string) => void): Promise<ToolOutput> => {
      // 没有项目时（研究）只有只读的：没有检查点，改了什么用户也无从撤销
      const general = input.subagent_type === 'general' && !!projectRoot;
      const sub = new ToolRegistry<ToolServices>();
      for (const t of tools.list()) {
        // 等用户操作的工具也不给：子代理的调用不在界面上显示，用户看不到，会一直等下去
        if (t.name === 'task' || t.name === 'todo_write' || t.awaitsUser || t.mainAgentOnly) continue;
        if (!general && !t.readOnly) continue;
        sub.register(t);
      }
      // 不带记忆的用法：存和删的工具子代理没有。已有的记忆照样给它看
      const subSystem = `${buildSystemPrompt(systemInput)}\n\n## 子代理\n你是主代理派出的子代理，${general ? '可以读写文件和执行命令' : '只能读取和搜索，不能修改任何东西'}。独立完成下面的任务，不要向用户提问。完成后用简洁的文字汇报结论（相关文件路径与行号、关键发现、未解决的问题），这段汇报是你唯一会被看到的输出。`;
      const subUser: CanonicalMessage = {
        id: newId('msg'),
        role: 'user',
        content: [{ type: 'text', text: input.prompt }],
        createdAt: Date.now(),
        meta: { context: { date: localDate(), mode: conv.mode, ...(turnMemory ? { memory: turnMemory } : {}) } },
      };
      let steps = 0;
      const waiting = new Set<string>();
      const r = await runAgent<ToolServices>(
        {
          ...makeDeps(
            new FileReadState(),
            (e) => {
              if (e.type === 'approval_request') {
                waiting.add(e.request.id);
                emit({ ...e, runId, request: { ...e.request, runId } });
              } else if (e.type === 'approval_resolved') {
                waiting.delete(e.requestId);
                emit({ ...e, runId });
              } else if (e.type === 'message_end' && e.message.role === 'assistant') {
                for (const b of e.message.content) {
                  if (b.type !== 'tool_call') continue;
                  steps++;
                  onStep(steps, describeCall(sub, b.name, b.input, describeContext()));
                }
              }
            },
            sub,
          ),
          // 子代理的回复不进主对话、不落库，用量在这里单独记。不转发 usage 事件：界面拿它画主对话的上下文占用
          provider: this.metered(provider, conv.id, 'subagent', providerId),
          ...(hooks.tool ? { hooks: subagentHooks(hooks.tool) } : {}),
        },
        {
          conversationId: conv.id,
          model,
          system: subSystem,
          profile,
          history: [subUser],
          goal: input.description,
          maxSteps: 40,
          maxTokens,
          toolsEnabled: true,
          signal: tctx.signal,
        },
      );
      // 插话或超时只停掉子代理，这一轮还在继续：没等到回答的审批卡要在这里收起，子代理把它当成整轮取消，不会自己收
      if (!ctrl.signal.aborted) for (const requestId of waiting) emit({ type: 'approval_resolved', runId, requestId, choice: 'deny' });
      const last = [...r.messages].reverse().find((m) => m.role === 'assistant' && messageText(m).trim());
      const text = last ? messageText(last).trim() : '';
      if (r.reason === 'cancelled') throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
      if (!text) return textResult(`子代理没有给出结论（${r.error ?? r.reason}）。`, true);
      return textResult(r.reason === 'done' ? text : `${text}\n\n（子代理未正常结束：${r.error ?? r.reason}）`);
    };
    if (projectRoot && info.capabilities.tools) {
      tools.register(
        createTaskTool<ToolServices>((input, tctx) =>
          runSubagent(input, tctx, (step, action) => tctx.progress(mt('subagent.progress', { description: input.description, step, action }))),
        ),
      );
    }
    // 研究多半在没有项目的对话里做，这时也要能分头查
    if ((projectRoot || research) && info.capabilities.tools) {
      // 不另外报 progress：几个子代理会互相覆盖同一行文字，进度都在 orchestration 事件里
      tools.register(
        createOrchestrateTool<ToolServices>({
          runAgent: runSubagent,
          onState: (tctx, state) => emit({ type: 'orchestration', runId, callId: tctx.callId, state }),
        }),
      );
    }
    // 自动验证靠开发服务器和预览，远程项目没有
    if (project && this.d.autoVerify && !remote) {
      const state = this.d.autoVerify;
      const wrap = createAutoVerify<ToolServices>(() => state(project.id), (id) => externalName(profile, id));
      for (const t of tools.list()) tools.register(wrap(t));
    }

    let lastAssistant: CanonicalMessage | undefined;
    /** 这一轮产生的消息，结束时从里面取出最后的回答来算引用 */
    const turn: CanonicalMessage[] = [];
    const onEvent = (event: AgentEvent) => {
      const e = event.type === 'message_end' ? { ...event, message: tagEngine(event.message, route) } : event;
      if (e.type === 'message_end') {
        store.appendMessage(conv.id, e.message);
        turn.push(e.message);
        if (e.message.role === 'assistant') lastAssistant = e.message;
      }
      if (e.type === 'run_end') {
        const sources = research?.finish(trailingAnswer(turn));
        this.recordRunEnd(conv.id, runId, lastAssistant, e, route, emit, sources);
      }
      emit(e);
    };

    const runCli = async (command: CliCommand) => {
      const visible = await visibleHistory();
      const context = turnUser?.meta?.context;
      // 中途插话的消息没有环境信息，跳过它们才找得到上一轮的
      const previous = visible.findLast((m) => m.id !== turnUser?.id && !!m.meta?.context)?.meta?.context;
      const start = () => runCliTurn(makeDeps(readState, onEvent, tools), {
        runId,
        conversationId: conv.id,
        // CLI 自带的子代理不经过宿主的服务商，用量从它的账单里取。没跑子代理时剩下的零头是主对话自己的
        onExtraUsage: (u) => store.addUsage({ conversationId: conv.id, kind: u.subagent ? 'subagent' : 'chat', providerId, model: u.model, usage: u.usage, requests: u.requests }),
        command,
        provider: provider.config,
        model,
        info,
        cwd,
        projectRoot,
        extraDirs,
        configDir: join(this.d.dataDir, 'claude-cli'),
        systemPrompt: buildCliSystemPrompt({
          memory: settings.memoryEnabled,
          memories: context?.memory,
          research: researchStyle,
          globalInstructions: settings.globalInstructions,
          custom: conv.systemPrompt,
          extraDirs: extraDirsSection(extraDirInfo),
          projectMemory: memory,
        }),
        history: appendTurnNote(
          context ? withTurnContext(visible, context, previous) : visible,
          project && this.d.autoVerify && !remote ? autoVerifyTurnNote(this.d.autoVerify(project.id), hostToolName) : null,
        ),
        contextStart: this.contextStart(conv.id),
        session: store.getKv<CliSessionState | null>(cliSessionKey(conv.id), null),
        maxSteps: settings.maxSteps ?? MAX_STEPS_DEFAULT,
        thinking: { enabled: thinkingOn, effort: thinkingEffort },
        interrupter,
        takeQueued: () => this.takeQueued(conv.id, runId),
        ...(beforeEnd ? { beforeEnd } : {}),
        signal: ctrl.signal,
        fs: baseFs,
        snapshot: async (p) => {
          if (projectRoot) await this.d.checkpoints.snapshot({ conversationId: conv.id, runId, projectRoot }, p);
        },
      });
      const r = await this.d.cli.track(start, ctrl.signal);
      store.setKv(cliSessionKey(conv.id), r.session);
      if (r.reason === 'error') this.d.cli.invalidate();
      return r;
    };

    const runBuiltin = () => runAgent<ToolServices>(
      makeDeps(readState, onEvent, tools),
      {
        runId,
        conversationId: conv.id,
        model,
        system,
        profile,
        history,
        maxSteps: settings.maxSteps ?? MAX_STEPS_DEFAULT,
        maxTokens,
        thinking: thinkingOn ? { enabled: true, effort: thinkingEffort } : undefined,
        toolsEnabled: info.capabilities.tools,
        signal: ctrl.signal,
        takeQueued: () => this.takeQueued(conv.id, runId),
        interrupter,
        ...(beforeEnd ? { beforeEnd } : {}),
        prepareHistory: async (all, signal) => {
          // 每步现读：/clear 设的起点从下一次请求起生效
          const h = afterContextStart(all, this.contextStart(conv.id));
          const prev = store.getKv<CompactionState | null>(compactionKey, null);
          // 每轮现读：运行中途改了全局或会话设置，下一次请求就该按新值判断
          const s = store.getSettings();
          const triggerTokens = resolveCompactionTrigger(
            info.contextWindow,
            { ratio: s.compactRatio, maxTokens: s.compactMaxTokens },
            store.getConversation(conv.id)?.compaction,
          );
          const r = await compactIfNeeded({
            messages: h,
            provider: this.metered(provider, conv.id, 'compact', providerId),
            model,
            contextWindow: info.contextWindow,
            triggerTokens,
            previous: prev,
            signal,
          });
          if (r.compacted && r.state) {
            store.setKv(compactionKey, r.state);
            emit({ type: 'compacted', runId, summary: r.state.summary });
          }
          return r.messages;
        },
      },
    );

    const result = route.command ? await runCli(route.command) : await runBuiltin();

    // 标题
    const fresh = store.getConversation(conv.id);
    if (fresh && isFirstExchange && fresh.title === '新对话') {
      const userText = messageText(history.find((m) => m.role === 'user' && !isHostCheckMessage(m))!);
      const assistantText = result.messages.filter((m) => m.role === 'assistant').map(messageText).join('\n');
      // 不 await：标题要再走一次模型请求（慢模型可达数秒），放在运行生命周期内会让会话一直处于"运行中"，用户无法立刻追问
      void generateTitle({ provider: this.metered(provider, conv.id, 'title', providerId), model: settings.titleModel || model, userText, assistantText }).then((title) => {
        // 生成期间用户可能已手动改名
        if (store.getConversation(conv.id)?.title !== '新对话') return;
        this.d.conversationUpdated(store.updateConversation(conv.id, { title }));
      });
    } else if (fresh) {
      this.d.conversationUpdated(fresh);
    }

    if (result.reason === 'done' && settings.notifications && !this.queue.size(conv.id)) {
      this.d.notify(mt('notify.done'), fresh?.title ?? 'HuaYe Agent');
    }
    return result.reason;
  }

  /** 决定本轮引擎。检测 CLI 和整理历史都有代价，只在确实可能走 CLI 时才做 */
  private async chooseEngine(
    base: Pick<Parameters<typeof routeEngine>[0], 'protocol' | 'modelId' | 'engine' | 'sandbox' | 'remote'>,
    visibleHistory: () => Promise<CanonicalMessage[]>,
  ): Promise<EngineRoute & { command?: CliCommand }> {
    const optimistic = routeEngine({ ...base, unsupportedAttachments: false, cli: 'ok' });
    if (optimistic.engine === 'builtin') return optimistic;
    const detection = await this.d.cli.detect();
    const route = routeEngine({
      ...base,
      unsupportedAttachments: hasUnsupportedAttachments(await visibleHistory()),
      cli: detection.ok ? 'ok' : detection.reason,
    });
    return route.engine === 'cli' && detection.ok ? { ...route, command: detection.command } : route;
  }

  /** 结束原因先落库再广播 run_end：界面收到 run_end 时消息上已经带着原因 */
  private recordRunEnd(
    conversationId: string,
    runId: string,
    last: CanonicalMessage | undefined,
    end: RunEndEvent,
    route: EngineRoute,
    emit: (e: AgentEvent) => void,
    /** 研究的一轮的来源；和结束原因写在同一条消息上 */
    sources?: ResearchSummary,
  ): void {
    const placed = placeRunEnd(last, end);
    // 还没有回复就出错时，这里会新建一条消息，同样要带上引擎，否则看不出是谁报的错
    const message = tagEngine('update' in placed ? placed.update : placed.append, route);
    if (sources) message.meta = { ...message.meta, sources };
    if ('update' in placed) this.d.store.updateMessage(message);
    else this.d.store.appendMessage(conversationId, message);
    emit({ type: 'message_end', runId, message });
  }

  private saveError(conversationId: string, runId: string, error: string, emit: (e: AgentEvent) => void): void {
    const msg: CanonicalMessage = {
      id: newId('msg'),
      role: 'assistant',
      content: [],
      createdAt: Date.now(),
      meta: { error, stopReason: 'error', runEnd: { reason: 'error', error, steps: 0 } },
    };
    this.d.store.appendMessage(conversationId, msg);
    emit({ type: 'message_end', runId, message: msg });
    emit({ type: 'run_end', runId, reason: 'error', error });
  }
}
