import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildSystemPrompt,
  compactIfNeeded,
  generateTitle,
  runAgent,
  type CompactionState,
  type ToolContext,
} from '@huaye/agent-core';
import { createPermissionChecker, suggestPattern } from '@huaye/permissions';
import { createExecutor, createGuardedFs, detectShell } from '@huaye/sandbox';
import { createBuiltinTools, type ToolServices } from '@huaye/tools';
import { DECK_AUTHORING_GUIDE } from '@huaye/pptx';
import {
  messageText,
  newId,
  type AgentEvent,
  type ApprovalRequest,
  type ApprovalResponse,
  type CanonicalMessage,
  type ContentBlock,
  type ConversationRecord,
  type PermissionRule,
  type ProjectRecord,
} from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { Attachment, RunState, SendInput } from '../shared/api';
import type { AssetStore } from './assets';
import type { CheckpointManager } from './checkpoints';
import type { MediaService } from './media-service';
import type { ProviderService } from './provider-service';
import type { WebService } from './web-service';

interface ActiveRun {
  runId: string;
  conversationId: string;
  ctrl: AbortController;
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
  media: MediaService;
  web: WebService;
  dataDir: string;
  broadcast(event: AgentEvent & { conversationId: string }): void;
  conversationUpdated(c: ConversationRecord): void;
  notify(title: string, body: string): void;
  extraTools?(): import('@huaye/agent-core').Tool<unknown, ToolServices>[];
}

const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|typescript|x-yaml|yaml|toml|x-sh))/;

export class AgentService {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly approvals = new Map<string, PendingApproval>();
  /** 会话级「本会话允许」规则，存在内存中 */
  private readonly sessionRules = new Map<string, PermissionRule[]>();
  private readonly checker = createPermissionChecker();

  constructor(private readonly d: AgentServiceDeps) {}

  activeRuns(): RunState[] {
    return [...this.runs.values()].map((r) => ({ conversationId: r.conversationId, runId: r.runId }));
  }

  // ───────────────────────── 入口 ─────────────────────────

  async send(input: SendInput): Promise<RunState> {
    const { store } = this.d;
    let conv = store.getConversation(input.conversationId);
    if (!conv) throw new Error('会话不存在');
    if (this.runs.has(conv.id)) throw new Error('当前会话正在运行，请先停止或等待完成');

    const patch: Partial<ConversationRecord> = {};
    if (input.providerId && input.providerId !== conv.providerId) patch.providerId = input.providerId;
    if (input.model && input.model !== conv.model) patch.model = input.model;
    if (input.mode && input.mode !== conv.mode) patch.mode = input.mode;
    if (Object.keys(patch).length) conv = store.updateConversation(conv.id, patch);

    const content = await this.buildUserContent(input.text, input.attachments ?? [], conv.id);
    const userMsg: CanonicalMessage = { id: newId('msg'), role: 'user', content, createdAt: Date.now() };
    store.appendMessage(conv.id, userMsg);
    this.d.conversationUpdated(store.getConversation(conv.id)!);
    return this.start(conv, { thinking: input.thinking });
  }

  async regenerate(conversationId: string, fromMessageId?: string): Promise<RunState | null> {
    const { store } = this.d;
    const conv = store.getConversation(conversationId);
    if (!conv || this.runs.has(conversationId)) return null;
    const msgs = store.listMessages(conversationId);
    let cutId = fromMessageId;
    if (!cutId) {
      // 最后一条用户消息之后的所有内容
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user' && !m.content.some((b) => b.type === 'tool_result'));
      const idx = lastUser ? msgs.indexOf(lastUser) : -1;
      cutId = msgs[idx + 1]?.id;
    }
    if (cutId) store.truncateFrom(conversationId, cutId);
    return this.start(conv, {});
  }

  async editAndResend(conversationId: string, messageId: string, text: string): Promise<RunState | null> {
    const { store } = this.d;
    const conv = store.getConversation(conversationId);
    if (!conv || this.runs.has(conversationId)) return null;
    const original = store.listMessages(conversationId).find((m) => m.id === messageId);
    if (!original || original.role !== 'user') return null;
    store.truncateFrom(conversationId, messageId);
    const content: ContentBlock[] = [
      ...original.content.filter((b) => b.type !== 'text'),
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
    ];
    store.appendMessage(conversationId, { id: newId('msg'), role: 'user', content, createdAt: Date.now() });
    return this.start(conv, {});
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
      const pattern = request.suggestedPattern ?? suggestPattern(request.action, project?.path ?? null);
      if (resp.choice === 'allow_session') {
        const list = this.sessionRules.get(request.conversationId) ?? [];
        list.push({ id: newId('srule'), effect: 'allow', pattern, scope: 'session', scopeId: request.conversationId, createdAt: Date.now() });
        this.sessionRules.set(request.conversationId, list);
      } else {
        this.d.store.addRule({
          effect: 'allow',
          pattern,
          scope: project ? 'project' : 'global',
          scopeId: project?.id,
        });
      }
    }
    p.resolve(resp);
  }

  // ───────────────────────── 内部 ─────────────────────────

  private async buildUserContent(text: string, attachments: Attachment[], conversationId: string): Promise<ContentBlock[]> {
    const blocks: ContentBlock[] = [];
    for (const att of attachments) {
      const data = Buffer.from(att.data, 'base64');
      const asset = await this.d.assets.save(data, { mimeType: att.mimeType, name: att.name, conversationId });
      if (att.mimeType.startsWith('image/')) {
        blocks.push({ type: 'image', mimeType: att.mimeType, source: { kind: 'asset', assetId: asset.id } });
      } else if (TEXT_MIME.test(att.mimeType) || /\.(md|txt|csv|ts|tsx|js|jsx|py|java|go|rs|c|cpp|h|cs|json|ya?ml|toml|html|css|sql|sh|ps1)$/i.test(att.name)) {
        const content = data.toString('utf8').slice(0, 200_000);
        blocks.push({ type: 'text', text: `<file name="${att.name}">\n${content}\n</file>` });
      } else {
        blocks.push({ type: 'file', mimeType: att.mimeType, name: att.name, source: { kind: 'asset', assetId: asset.id } });
      }
    }
    if (text.trim()) blocks.push({ type: 'text', text });
    if (!blocks.length) throw new Error('消息内容为空');
    return blocks;
  }

  private resolveModel(conv: ConversationRecord, project?: ProjectRecord): { providerId: string; model: string } {
    const s = this.d.store.getSettings();
    const providerId = conv.providerId ?? project?.providerId ?? s.defaultProviderId;
    const model = conv.model ?? project?.model ?? s.defaultModel;
    if (!providerId || !model) throw new Error('还没有选择模型。请先在设置中添加模型服务，并在输入框下方选择模型。');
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

  private start(conv: ConversationRecord, opts: { thinking?: boolean }): RunState {
    const runId = newId('run');
    const ctrl = new AbortController();
    this.runs.set(conv.id, { runId, conversationId: conv.id, ctrl });
    void this.execute(conv, runId, ctrl, opts).finally(() => {
      this.runs.delete(conv.id);
      this.d.checkpoints.endRun(runId);
      for (const [id, p] of this.approvals) {
        if (p.request.runId === runId) {
          this.approvals.delete(id);
          p.reject(new Error('run ended'));
        }
      }
    });
    return { conversationId: conv.id, runId };
  }

  private async execute(conv: ConversationRecord, runId: string, ctrl: AbortController, opts: { thinking?: boolean }): Promise<void> {
    const { store } = this.d;
    const emit = (e: AgentEvent) => this.d.broadcast({ ...e, conversationId: conv.id });

    let providerId: string;
    let model: string;
    const project = conv.projectId ? store.getProject(conv.projectId) : undefined;
    try {
      ({ providerId, model } = this.resolveModel(conv, project));
    } catch (e) {
      emit({ type: 'run_start', runId, conversationId: conv.id });
      this.saveError(conv.id, runId, (e as Error).message, emit);
      return;
    }

    let provider;
    try {
      provider = this.d.providers.get(providerId);
    } catch (e) {
      emit({ type: 'run_start', runId, conversationId: conv.id });
      this.saveError(conv.id, runId, (e as Error).message, emit);
      return;
    }

    const settings = store.getSettings();
    const info = this.d.providers.modelInfo(providerId, model);
    const projectRoot = project?.path ?? null;
    const workspace = join(this.d.dataDir, 'workspace', conv.id);
    if (!projectRoot) mkdirSync(workspace, { recursive: true });
    const cwd = projectRoot ?? workspace;

    const baseFs = createGuardedFs({
      cwd,
      readRoots: [],
      writeRoots: projectRoot ? [projectRoot] : [workspace],
      trash: async (p) => {
        const { shell } = await import('electron');
        await shell.trashItem(p);
      },
    });
    const fs = projectRoot
      ? this.d.checkpoints.wrapFs(baseFs, { conversationId: conv.id, runId, projectRoot })
      : baseFs;
    const shellInfo = detectShell();
    const exec = projectRoot ? createExecutor(project?.sandbox ?? 'host-restricted', { workspaceRoot: projectRoot, allowedRoots: [projectRoot] }) : null;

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
    for (const t of this.d.extraTools?.() ?? []) tools.register(t);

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
      web: {
        fetch: (url, signal) => this.d.web.fetch(url, signal),
        search: searchAvailable ? (q, signal) => this.d.web.search(q, signal) : undefined,
      },
    };

    const memory = projectRoot ? await this.loadProjectMemory(projectRoot) : '';
    const system = buildSystemPrompt({
      mode: conv.mode,
      date: new Date().toISOString().slice(0, 10),
      platform: process.platform,
      projectRoot,
      projectName: project?.name,
      projectMemory: memory,
      shell: projectRoot ? shellInfo : null,
      sandboxLevel: projectRoot ? project?.sandbox : undefined,
      custom: conv.systemPrompt,
      capabilities: { imageGen: imageAvailable, videoGen: videoAvailable, ppt: true, web: true, search: searchAvailable },
      extraGuides: [DECK_AUTHORING_GUIDE],
    });

    const permissionContext = () => {
      const rules = store
        .listRules()
        .filter((r) => r.scope === 'global' || (r.scope === 'project' && r.scopeId === project?.id));
      return {
        mode: conv.mode,
        projectRoot,
        extraWritableRoots: projectRoot ? [] : [workspace],
        rules: [...rules, ...(this.sessionRules.get(conv.id) ?? [])],
      };
    };

    const thinkingOn = (opts.thinking ?? settings.thinkingEnabled) && info.capabilities.thinking;
    const maxTokens = Math.min(info.maxOutputTokens || 8192, thinkingOn ? 32000 : 16000);
    const compactionKey = `compaction:${conv.id}`;
    const history = store.listMessages(conv.id);
    const isFirstExchange = history.filter((m) => m.role === 'user').length === 1;

    const result = await runAgent<ToolServices>(
      {
        provider,
        tools,
        permissions: this.checker,
        permissionContext,
        requestApproval: (request, signal) =>
          new Promise<ApprovalResponse>((resolve, reject) => {
            const suggested = suggestPattern(request.action, projectRoot);
            const req = { ...request, suggestedPattern: suggested };
            this.approvals.set(request.id, { request: req, resolve, reject });
            signal.addEventListener('abort', () => {
              this.approvals.delete(request.id);
              reject(new Error('cancelled'));
            });
            if (settings.notifications) this.d.notify('需要你的批准', request.action.summary);
          }),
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
          services,
        }),
        describeContext: () => ({
          cwd,
          projectRoot,
          resolvePath: (p) => (/^([a-zA-Z]:[\\/]|[\\/])/.test(p) ? p : join(cwd, p)),
        }),
        resolveMedia: (msgs) => this.d.assets.resolveMessages(msgs),
        saveImageOutput: async (mimeType, b64) =>
          (await this.d.assets.save(Buffer.from(b64, 'base64'), { mimeType, conversationId: conv.id })).id,
        audit: (action, decision, call) =>
          store.addAudit({
            ts: Date.now(),
            conversationId: conv.id,
            runId,
            tool: action.tool,
            kind: action.kind,
            summary: action.summary,
            verdict: decision.verdict,
            reason: decision.reason,
            detail: { callId: call.id, command: action.command, paths: action.paths, hosts: action.hosts },
          }),
        auditOutcome: (id, outcome) => store.setAuditOutcome(id, outcome),
        emit: (e) => {
          if (e.type === 'message_end') store.appendMessage(conv.id, e.message);
          emit(e);
        },
      },
      {
        runId,
        conversationId: conv.id,
        model,
        system,
        history,
        maxTokens,
        thinking: thinkingOn ? { enabled: true, budgetTokens: 10000 } : undefined,
        toolsEnabled: info.capabilities.tools,
        signal: ctrl.signal,
        prepareHistory: async (h, signal) => {
          const prev = store.getKv<CompactionState | null>(compactionKey, null);
          const r = await compactIfNeeded({
            messages: h,
            provider,
            model,
            contextWindow: info.contextWindow,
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

    // 标题
    const fresh = store.getConversation(conv.id);
    if (fresh && isFirstExchange && fresh.title === '新对话') {
      const userText = messageText(history[history.length - 1]!);
      const assistantText = result.messages.filter((m) => m.role === 'assistant').map(messageText).join('\n');
      // 不 await：标题要再走一次模型请求（慢模型可达数秒），放在运行生命周期内会让会话一直处于"运行中"，用户无法立刻追问
      void generateTitle({ provider, model: settings.titleModel || model, userText, assistantText }).then((title) => {
        // 生成期间用户可能已手动改名
        if (store.getConversation(conv.id)?.title !== '新对话') return;
        this.d.conversationUpdated(store.updateConversation(conv.id, { title }));
      });
    } else if (fresh) {
      this.d.conversationUpdated(fresh);
    }

    if (result.reason === 'done' && settings.notifications) {
      this.d.notify('任务完成', fresh?.title ?? 'HuaYe Agent');
    }
  }

  private saveError(conversationId: string, runId: string, error: string, emit: (e: AgentEvent) => void): void {
    const msg: CanonicalMessage = {
      id: newId('msg'),
      role: 'assistant',
      content: [],
      createdAt: Date.now(),
      meta: { error, stopReason: 'error' },
    };
    this.d.store.appendMessage(conversationId, msg);
    emit({ type: 'message_end', runId, message: msg });
    emit({ type: 'run_end', runId, reason: 'error', error });
  }
}
