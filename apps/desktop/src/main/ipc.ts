import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, dialog, ipcMain, Notification, shell, type WebContents } from 'electron';
import { z } from 'zod';
import { exportPptx, validateDeck, type ImageRef } from '@huaye/pptx';
import {
  KeybindingsSchema,
  messageText,
  compactMaxTokensSchema,
  compactRatioSchema,
  compactionConfigSchema,
  modelLimitOverridesSchema,
  taskScheduleSchema,
  QuestionResponseSchema,
  ComputerAccessAnswerSchema,
  MEMORY_CONTENT_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_MAX_PER_SCOPE,
  MEMORY_SCOPES,
  MEMORY_TITLE_MAX,
  MEMORY_TYPES,
  MemoryInputSchema,
  LoopStartSchema,
  HOOK_COMMAND_MAX,
  HOOK_EVENTS,
  HOOK_MATCHES,
  HOOK_MAX_RULES,
  HOOK_TIMEOUT_MAX_SEC,
  SPEECH_MAX_BYTES,
  type AppSettings,
  type ApprovalRequest,
  type CanonicalMessage,
  type ConversationRecord,
  type GuardedFs,
  type HookRule,
  type MemoryRecord,
  type PermissionMode,
  type QuestionResponse,
  type ThinkingEffort,
  formatProjectLocation,
  isRemoteProjectPath,
} from '@huaye/shared';
import { MemoryStoreError, type Store } from '@huaye/storage';
import type { ComputerAccess } from './computer/access';
import { API_SHAPE, EXTRA_DIRS_MAX, SIDE_HISTORY_LIMIT, SIDE_HISTORY_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, type EventName, type HuayeApi, type HuayeEvents } from '../shared/api';
import type { AgentService } from './agent-service';
import type { AssetStore } from './assets';
import type { CheckpointManager } from './checkpoints';
import { createEntry, listDir, locateInProject, readApprovalTarget,
  readRemoteApprovalTarget, readProjectFile, previewProjectDocument,
  readProjectPdf, renameEntry, searchFiles, writeProjectFile } from './files';
import { planLocalLink } from './local-link';
import { memoryOwnerId } from './memory-context';
import { gitBranches, gitCheckout, gitCommit, gitInit, gitShow, gitStage, gitStatus, gitUnstage, remoteGit, type GitWhere } from './git';
import {
  createRemoteEntry,
  deleteRemoteEntry,
  listRemoteDir,
  previewRemoteDocument,
  readRemoteFile,
  readRemotePdf,
  RemoteMissingError,
  renameRemoteEntry,
  writeRemoteFile,
  type RemoteFileSearch,
} from './remote-files';
import type { McpService } from './mcp-service';
import type { SkillsService } from './skills-service';
import { PluginError, type PluginService } from './plugin-service';
import type { MediaService } from './media-service';
import type { ClaudeCliService } from './claude-cli-service';
import type { ProviderService } from './provider-service';
import type { TerminalService } from './terminal-service';
import type { UpdateService } from './updater';
import type { SchedulerService } from './scheduler';
import type { LoopService } from './loops';
import type { SpeechService } from './speech-service';
import type { BackgroundTasks } from './background-tasks';
import { priceLookup } from './usage-pricing';
import { applyThemeSource, setTitleBarTheme } from './window';
import { mt } from './i18n';
import { createWorktree, removeWorktree, worktreeStatus } from './worktree';
import { WorkspaceCleanup } from './workspace-cleanup';
import { ExtraDirError, normalizeDir, resolveExtraDir, resolveExtraDirs } from './extra-dirs';
import * as gh from './gh';
import type { PrWatcher } from './pr-watch';
import type { BrowserService } from './browser-service';
import type { DevServers } from './dev-servers';
import { localProjectRoot, localProjectRootOrNull, remoteLabel, remoteLocationOf, RemoteProblemError, type RemoteProjects } from './remote-projects';
import type { QuickAskService } from './quick-ask';

export interface IpcDeps {
  store: Store;
  providers: ProviderService;
  cli: ClaudeCliService;
  agent: AgentService;
  assets: AssetStore;
  checkpoints: CheckpointManager;
  media: MediaService;
  mcp: McpService;
  terminal: TerminalService;
  skills: SkillsService;
  plugins: PluginService;
  updates: UpdateService;
  scheduler: SchedulerService;
  loops: LoopService;
  speech: SpeechService;
  backgroundTasks: BackgroundTasks;
  prWatch: PrWatcher;
  quickAsk: QuickAskService;
  browser: BrowserService;
  devServers: DevServers;
  remote: RemoteProjects;
  /** 电脑操作：这台电脑上能不能用，以及各会话的授权 */
  computer: { supported: boolean; access: ComputerAccess };
  /** 远程项目的文件清单缓存（@ 引用） */
  remoteSearch: RemoteFileSearch;
  /** 远程项目里应用自己改了文件：通知界面刷新。不给 paths 表示不知道哪些变了 */
  remoteChanged(projectId: string, paths?: string[]): void;
  dataDir: string;
  getWindow(): BrowserWindow | null;
  /** 会话里还在等批准的请求 */
  pendingApprovals(conversationId: string): ApprovalRequest[];
  /** 提问已作废、已回答过或回答不合规时返回 false */
  answerQuestion(resp: QuestionResponse): boolean;
  /** 会话正停下来等用户回答的提问的调用 id */
  askingQuestion(conversationId: string): string | undefined;
  /** 发起调用的窗口；不是本应用的窗口时返回 null */
  windowOf(sender: WebContents): BrowserWindow | null;
  /** 在新窗口显示一个会话；已经有窗口显示着它时提到前面 */
  openConversationWindow(conversationId: string, from: BrowserWindow | null): void;
  systemInfo(): { platform: string; version: string; dataDir: string; dockerAvailable: boolean; shell: string };
  onProjectsChanged(): void;
  /** 用户改了快捷键 */
  onKeybindingsChanged(): void;
  /** 广播 conversation:updated，让侧栏等处同步 */
  conversationUpdated(c: ConversationRecord): void;
  conversationDeleted(id: string): void;
  /** from：发起修改的窗口。它已经乐观更新过，再收一次旧值会让连续拖动的控件跳回去 */
  settingsChanged(s: AppSettings, from: BrowserWindow | null): void;
  /** 广播给 from 以外的所有窗口：发起修改的窗口已经自己更新过了 */
  notifyOthers<E extends EventName>(event: E, payload: HuayeEvents[E], from: BrowserWindow | null): void;
  /** 界面语言变化：主进程据此重建 macOS 菜单 */
  onLanguageChanged(): void;
}

// ───────────── 入参 schema（渲染进程视为不可信输入） ─────────────
const id = z.string().min(1).max(200);
const relPath = z.string().max(4096);
const modeSchema = z.enum(['plan', 'ask', 'auto', 'smart', 'full']) satisfies z.ZodType<PermissionMode>;
const thinkingEffortSchema = z.enum(['low', 'medium', 'high']) satisfies z.ZodType<ThinkingEffort>;
const protocolSchema = z.enum(['openai', 'anthropic', 'gemini', 'mock']);
const providerInput = z.object({
  id: id.optional(),
  name: z.string().min(1).max(100),
  protocol: protocolSchema,
  baseURL: z.string().max(2000).optional(),
  openaiApi: z.enum(['chat', 'responses']).optional(),
  extraHeaders: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
  apiKey: z.string().max(10_000).optional(),
});
const WAV_HEADER_BYTES = 44;
const ascii = (b: Uint8Array, start: number, end: number): string => String.fromCharCode(...b.subarray(start, end));
/** 录音会原样发给服务商，所以先确认它真是一段 WAV，别的内容不能从这里发出去 */
const wavAudio = z
  .instanceof(Uint8Array)
  .refine((b) => b.length > WAV_HEADER_BYTES && b.length <= SPEECH_MAX_BYTES, '录音长度不对')
  .refine((b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE', '不是 WAV 录音');
const attachment = z.object({ name: z.string().max(500), mimeType: z.string().max(200), data: z.string() });
const convPatch = z
  .object({
    title: z.string().max(500),
    projectId: z.string().nullable(),
    providerId: z.string().nullable(),
    model: z.string().nullable(),
    mode: modeSchema,
    pinned: z.boolean(),
    systemPrompt: z.string().max(100_000).nullable(),
    // null = 恢复跟随全局，由 conversations.update 转成 undefined
    compaction: compactionConfigSchema.nullable(),
  })
  .partial();
const dirPath = z.string().min(1).max(4096);
const extraDirs = z.array(dirPath).max(EXTRA_DIRS_MAX);
const hookRule = z.object({
  id,
  enabled: z.boolean(),
  event: z.enum(HOOK_EVENTS),
  match: z.enum(HOOK_MATCHES),
  command: z.string().trim().min(1).max(HOOK_COMMAND_MAX),
  projectId: id.optional(),
  timeoutSec: z.number().int().min(1).max(HOOK_TIMEOUT_MAX_SEC).optional(),
}) satisfies z.ZodType<HookRule>;
const settingsPatch = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    accent: z.enum(['indigo', 'blue', 'teal', 'green', 'orange', 'rose']),
    language: z.enum(['zh-CN', 'en-US']),
    defaultProviderId: z.string().optional(),
    defaultModel: z.string().optional(),
    defaultMode: modeSchema,
    titleModel: z.string().optional(),
    reviewProviderId: z.string().optional(),
    reviewModel: z.string().optional(),
    imageProviderId: z.string().optional(),
    imageModel: z.string().optional(),
    videoProviderId: z.string().optional(),
    videoModel: z.string().optional(),
    speechProviderId: z.string().optional(),
    speechModel: z.string().optional(),
    sendOnEnter: z.boolean(),
    onboarded: z.boolean(),
    thinkingEnabled: z.boolean(),
    thinkingEffort: thinkingEffortSchema,
    searchProvider: z.enum(['none', 'tavily', 'brave', 'bing']),
    searchApiKeySet: z.boolean(),
    notifications: z.boolean(),
    keepAwake: z.boolean(),
    globalInstructions: z.string().max(20000).optional(),
    compactRatio: compactRatioSchema,
    // null = 不设上限；转成 undefined 让 updateSettings 删除该键
    compactMaxTokens: compactMaxTokensSchema.nullable().transform((v) => v ?? undefined),
    maxSteps: z.number().int().min(10).max(1000),
    worktreeBranchPrefix: z.string().max(40).regex(/^[A-Za-z0-9._/-]*$/),
    inputSuggestions: z.boolean(),
    memoryEnabled: z.boolean(),
    computerUse: z.boolean(),
    keybindings: KeybindingsSchema,
    hooks: z
      .array(hookRule)
      .max(HOOK_MAX_RULES)
      .refine((list) => new Set(list.map((h) => h.id)).size === list.length, '钩子的 ID 重复'),
  })
  .partial();
const projectPatch = z
  .object({
    name: z.string().min(1).max(200),
    mode: modeSchema,
    sandbox: z.enum(['host-restricted', 'docker']),
    network: z.boolean(),
    providerId: z.string().optional(),
    model: z.string().optional(),
  })
  .partial();
const rule = z.object({
  effect: z.enum(['allow', 'deny', 'ask']),
  pattern: z.string().min(1).max(2000),
  scope: z.enum(['global', 'project', 'session']),
  scopeId: z.string().optional(),
});
const mcpInput = z.object({
  id: id.optional(),
  name: z.string().min(1).max(64).regex(/^[\w-]+$/, '名称只能包含字母、数字、下划线和短横线'),
  transport: z.enum(['stdio', 'http']),
  command: z.string().max(2000).optional(),
  args: z.array(z.string().max(2000)).max(100).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().url().optional(),
  enabled: z.boolean(),
});

const scheduledTaskInput = z.object({
  id: id.optional(),
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  projectId: id.optional(),
  providerId: id.optional(),
  model: z.string().min(1).max(200).optional(),
  mode: modeSchema,
  schedule: taskScheduleSchema,
  enabled: z.boolean().optional(),
});

const memoryRecord = z
  .object({
    id: z.string().regex(/^[a-z0-9]{1,32}$/),
    scope: z.enum(MEMORY_SCOPES),
    projectId: id.optional(),
    type: z.enum(MEMORY_TYPES),
    title: z.string().min(1).max(MEMORY_TITLE_MAX),
    description: z.string().max(MEMORY_DESCRIPTION_MAX),
    content: z.string().min(1).max(MEMORY_CONTENT_MAX),
    source: z.enum(['ai', 'user']),
    conversationId: id.optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((m) => (m.scope === 'project') === (m.projectId !== undefined), { path: ['projectId'] }) satisfies z.ZodType<MemoryRecord>;

type Impl = { [K in keyof HuayeApi]: { [M in keyof HuayeApi[K]]: HuayeApi[K][M] } };
type Schemas = { [K in keyof HuayeApi]: { [M in keyof HuayeApi[K]]: z.ZodType<unknown[]> } };

const t = (...items: z.ZodType[]) => z.tuple(items as [z.ZodType, ...z.ZodType[]]) as unknown as z.ZodType<unknown[]>;
const none = z.tuple([]).rest(z.unknown()) as unknown as z.ZodType<unknown[]>;

const SCHEMAS: Schemas = {
  system: {
    info: none,
    openExternal: t(z.string().url()),
    showItemInFolder: t(z.string().max(4096)),
    minimize: none,
    toggleMaximize: none,
    close: none,
    setTitleBarTheme: t(z.enum(['light', 'dark'])),
    ignoreMenuShortcuts: t(z.boolean()),
    notify: t(z.string().max(200), z.string().max(1000)),
  },
  settings: {
    get: none,
    update: t(settingsPatch),
    setSecret: t(z.string().max(100), z.string().max(10_000).nullable()),
    getKv: t(z.string().max(200)),
    setKv: t(z.string().max(200), z.unknown()),
  },
  providers: {
    list: none,
    upsert: t(providerInput),
    delete: t(id),
    test: t(id),
    testDraft: t(providerInput),
    guessProtocol: t(z.string().max(10_000)),
    models: t(id.optional()),
    catalog: t(id, z.boolean().optional()),
    addModels: t(id, z.array(z.string().min(1).max(200)).min(1).max(500)),
    setModelCapabilities: t(id, z.string().min(1), z.object({ vision: z.boolean().optional(), thinking: z.boolean().optional() }).strict().nullable()),
    setModelEngine: t(id, z.string().min(1), z.enum(['cli', 'builtin']).nullable()),
    cliStatus: t(z.boolean().optional()),
    setModelLimits: t(id, z.string().min(1), modelLimitOverridesSchema.nullable()),
    addModel: t(id, z.string().min(1).max(200)),
    deleteModel: t(id, z.string().min(1)),
  },
  conversations: {
    list: t(z.object({ projectId: z.string().nullable().optional(), query: z.string().max(500).optional() }).optional()),
    get: t(id),
    create: t(convPatch.extend({ extraDirs: extraDirs.optional() }).optional()),
    update: t(id, convPatch),
    setArchived: t(id, z.boolean()),
    setUnread: t(id, z.boolean()),
    addDir: t(id, dirPath.optional()),
    removeDir: t(id, dirPath),
    delete: t(id),
    undoDelete: t(id),
    finalizeDelete: t(id),
    finishDeletes: t(z.boolean()),
    messages: t(id),
    exportMarkdown: t(id),
    branches: t(id),
    compact: t(id),
    goal: t(id),
    // 超长的目标在主进程截断，这里只挡明显异常的输入
    setGoal: t(id, z.string().max(100_000).nullable()),
    contextStart: t(id),
    setContextStart: t(id, id.nullable()),
  },
  chat: {
    send: t(
      z.object({
        conversationId: id,
        text: z.string().max(1_000_000),
        attachments: z.array(attachment).max(20).optional(),
        providerId: z.string().optional(),
        model: z.string().optional(),
        mode: modeSchema.optional(),
        thinking: z.boolean().optional(),
        thinkingEffort: thinkingEffortSchema.optional(),
        steer: z.boolean().optional(),
        research: z.boolean().optional(),
      }),
    ),
    unqueue: t(id, id),
    steer: t(id),
    stop: t(id),
    regenerate: t(id, id.optional()),
    editAndResend: t(id, id, z.string().max(1_000_000)),
    switchBranch: t(id, id, z.number().int().min(0).max(1000)),
    respondApproval: t(
      z.object({
        requestId: id,
        choice: z.enum(['allow_once', 'allow_session', 'allow_always', 'deny']),
        feedback: z.string().max(5000).optional(),
      }),
    ),
    answerQuestion: t(QuestionResponseSchema),
    activeRuns: none,
    suggestNext: t(id),
  },
  side: {
    ask: t(
      z.object({
        requestId: id,
        conversationId: id,
        question: z.string().trim().min(1).max(SIDE_QUESTION_MAX_CHARS),
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(SIDE_HISTORY_MAX_CHARS) }))
          .max(SIDE_HISTORY_LIMIT),
      }),
    ),
    cancel: t(id),
  },
  projects: {
    list: none,
    add: t(z.string().max(4096).optional()),
    update: t(id, projectPatch),
    remove: t(id),
    pickDir: t(z.object({ projectId: id, dirs: extraDirs }).strict().optional()),
  },
  remote: {
    wslDistros: none,
    addProject: t(
      z.union([
        z.object({ kind: z.literal('ssh'), host: z.string().min(1).max(255), port: z.number().int().min(1).max(65535).optional(), path: z.string().min(1).max(4096) }).strict(),
        z.object({ kind: z.literal('wsl'), distro: z.string().min(1).max(255), path: z.string().min(1).max(4096) }).strict(),
      ]),
    ),
  },
  files: {
    list: t(id, relPath),
    read: t(id, relPath),
    readForApproval: t(id, id),
    readPdf: t(id, relPath),
    previewDocument: t(id, relPath),
    write: t(id, relPath, z.string().max(20_000_000)),
    create: t(id, relPath, z.enum(['file', 'dir'])),
    rename: t(id, relPath, relPath),
    delete: t(id, relPath),
    reveal: t(id, relPath),
    open: t(id, relPath),
    search: t(id, z.string().max(500)),
    openLink: t(id, z.string().max(4096)),
  },
  assets: {
    import: t(attachment, id.optional()),
    get: t(id),
    list: t(
      z
        .object({ kind: z.array(z.enum(['image', 'video', 'file', 'pptx'])).optional(), conversationId: z.string().optional() })
        .optional(),
    ),
    saveAs: t(id),
    delete: t(id),
  },
  decks: {
    get: t(id),
    list: z.union([z.tuple([]), z.tuple([id.optional()])]) as unknown as z.ZodType<unknown[]>,
    save: t(id, z.unknown()),
    exportPptx: t(id),
  },
  permissions: {
    rules: none,
    addRule: t(rule),
    deleteRule: t(id),
    audit: t(z.object({ limit: z.number().int().min(1).max(5000).optional(), conversationId: z.string().optional() }).optional()),
  },
  checkpoints: {
    list: t(id),
    revert: t(id),
    diff: t(id, z.string().max(4096)),
    summary: t(id, id.optional()),
  },
  git: {
    status: t(id),
    diff: t(id, relPath, z.boolean().optional()),
    stage: t(id, z.array(relPath).max(10_000)),
    unstage: t(id, z.array(relPath).max(10_000)),
    commit: t(id, z.string().min(1).max(100_000)),
    branches: t(id),
    checkout: t(id, z.string().min(1).max(500)),
    init: t(id),
  },
  terminal: {
    create: t(z.string().nullable()),
    write: t(id, z.string().max(1_000_000)),
    resize: t(id, z.number().int().min(1).max(1000), z.number().int().min(1).max(1000)),
    kill: t(id),
  },
  media: {
    options: t(z.enum(['image', 'video'])),
  },
  mcp: {
    list: none,
    upsert: t(mcpInput),
    delete: t(id),
    status: none,
    reconnect: t(id),
  },
  skills: {
    list: z.union([z.tuple([]), z.tuple([id.optional()])]) as unknown as z.ZodType<unknown[]>,
    openDir: none,
  },
  plugins: {
    list: none,
    choose: none,
    install: t(z.string().min(1).max(4000)),
    setEnabled: t(z.string().min(1).max(64), z.boolean()),
    uninstall: t(z.string().min(1).max(64)),
    undoUninstall: t(z.string().min(1).max(64)),
    commands: none,
    expand: t(z.string().min(1).max(200), z.string().max(100_000)),
    openDir: none,
  },
  computer: {
    supported: none,
    pending: t(id),
    answer: t(ComputerAccessAnswerSchema),
    grants: t(id),
    revoke: t(id, z.string().min(1).max(1024)),
  },
  memory: {
    list: none,
    save: t(MemoryInputSchema),
    delete: t(id),
    restore: t(memoryRecord),
  },
  cli: {
    info: t(z.boolean().optional()),
    checkLatest: t(z.boolean().optional()),
    update: none,
  },
  updates: {
    check: none,
    status: none,
    install: none,
  },
  usage: {
    report: t(
      z
        .object({
          since: z.number().int().nonnegative().optional(),
          until: z.number().int().nonnegative().optional(),
          tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
        })
        .strict()
        .optional(),
    ),
    conversation: t(id),
    requests: t(id),
  },
  pr: {
    status: t(id),
    create: t(id, z.object({ title: z.string().min(1).max(500).optional(), body: z.string().max(60_000).optional(), draft: z.boolean().optional() }).strict().optional()),
    merge: t(
      id,
      z
        .object({ auto: z.boolean().optional(), method: z.enum(['merge', 'squash', 'rebase']).optional(), number: z.number().int().positive().optional() })
        .strict()
        .optional(),
    ),
    failedLogs: t(id),
    autoFix: t(id),
    setAutoFix: t(id, z.boolean()),
  },
  worktrees: {
    create: t(id, z.string().max(500).optional()),
    status: t(id),
    remove: t(id, z.boolean().optional()),
  },
  scheduled: {
    list: none,
    upsert: t(scheduledTaskInput),
    delete: t(id),
    setEnabled: t(id, z.boolean()),
    runNow: t(id),
    runs: t(id),
  },
  research: {
    availability: t(z.string().max(200), z.string().max(500)),
  },
  loops: {
    list: none,
    start: t(LoopStartSchema),
    stop: t(id),
    runNow: t(id),
  },
  speech: {
    target: none,
    options: none,
    transcribe: t(z.object({ id, audio: wavAudio }).strict()),
    cancel: t(id),
  },
  tasks: {
    list: t(id),
    output: t(id, id),
    kill: t(id, id),
  },
  window: {
    openConversation: t(id),
  },
  browser: {
    state: none,
    navigate: t(z.string().min(1).max(4096)),
    back: none,
    forward: none,
    reload: none,
    stop: none,
    setBounds: t(
      z
        .object({
          x: z.number().min(-100_000).max(100_000),
          y: z.number().min(-100_000).max(100_000),
          width: z.number().min(0).max(100_000),
          height: z.number().min(0).max(100_000),
        })
        .strict()
        .nullable(),
    ),
    openExternal: none,
  },
  devServers: {
    list: t(id),
    start: t(id, z.string().min(1).max(100)),
    stop: t(id, z.string().min(1).max(100)),
    logs: t(id, z.string().min(1).max(100), z.number().int().min(1).max(2000).optional()),
    setAutoVerify: t(id, z.boolean()),
  },
};

function toMarkdown(conv: ConversationRecord, messages: CanonicalMessage[]): string {
  const out = [`# ${conv.title}`, ''];
  for (const m of messages) {
    if (m.role === 'tool' || (m.role === 'user' && m.content.every((b) => b.type === 'tool_result'))) continue;
    const text = messageText(m).trim();
    const tools = m.content.filter((b) => b.type === 'tool_call').map((b) => (b.type === 'tool_call' ? `> 🔧 ${b.name}` : ''));
    if (!text && !tools.length) continue;
    out.push(`## ${mt(m.meta?.hook ? 'export.hook' : m.meta?.check ? 'export.check' : m.role === 'user' ? 'export.user' : 'export.assistant')}`, '');
    if (tools.length) out.push(...tools, '');
    if (text) out.push(text, '');
  }
  return out.join('\n');
}

export function registerIpc(d: IpcDeps): void {
  const { store } = d;
  // 对话框要挂在发起调用的那个窗口上；有的处理函数先 await 再弹框，所以不能只记一个「当前窗口」变量
  const caller = new AsyncLocalStorage<BrowserWindow>();
  const callerWindow = (): BrowserWindow | null => {
    const w = caller.getStore();
    return w && !w.isDestroyed() ? w : d.getWindow();
  };
  // 不用 callerWindow：发起的窗口中途关掉时它会换成主窗口，主窗口就收不到这次变化了
  const notifyOthers = <E extends EventName>(event: E, payload: HuayeEvents[E]): void => d.notifyOthers(event, payload, caller.getStore() ?? null);
  const providersChanged = (): void => notifyOthers('providers:changed', null);
  // 副窗口关掉后没有地方再看它的终端，里面的进程不能一直留着
  const terminals = new WeakMap<BrowserWindow, Set<string>>();
  const ownTerminal = (w: BrowserWindow, tid: string): void => {
    let owned = terminals.get(w);
    if (!owned) {
      const ids = new Set<string>();
      owned = ids;
      terminals.set(w, ids);
      w.once('closed', () => ids.forEach((x) => d.terminal.kill(x)));
    }
    owned.add(tid);
  };
  /** 终端 → 所在项目：清理独立副本前要先关掉停在里面的终端 */
  const terminalProjects = new Map<string, string>();
  const closeTerminals = (pid: string): void => {
    for (const [tid, owner] of terminalProjects) {
      if (owner !== pid) continue;
      terminalProjects.delete(tid);
      d.terminal.kill(tid);
    }
  };
  // 窗口关闭时页面里的调用不一定送得到，送到时窗口也可能已经注销，所以由主进程盯着
  const undoWindows = new Set<number>();
  const watchUndoWindow = (w: BrowserWindow): number => {
    const { id } = w;
    if (!undoWindows.has(id)) {
      undoWindows.add(id);
      w.once('closed', () => {
        undoWindows.delete(id);
        d.notifyOthers('conversation:undo-lost', null, w);
      });
    }
    return id;
  };
  const cleanup = new WorkspaceCleanup({
    store,
    activeRuns: () => d.agent.activeRuns(),
    stopServers: (pid) => d.devServers.stopProject(pid),
    stopTasks: (cid) => d.backgroundTasks.stopAll(cid),
    closeTerminals,
    isWindowOpen: (wid) => undoWindows.has(wid),
    onProjectsChanged: () => d.onProjectsChanged(),
  });

  const projectRoot = (projectId: string): string => {
    const p = store.getProject(projectId);
    if (!p) throw new Error(mt('error.projectMissing'));
    // 远程项目没有本机目录：下面用到它的功能（工作树、PR、开发服务器等）对远程项目一律报「暂不支持」
    return localProjectRoot(p);
  };

  /** 远程项目的文件接口；本机项目为 null。key 是项目的位置串，给文件清单的缓存用 */
  const remoteFiles = async (projectId: string): Promise<{ fs: GuardedFs; key: string } | null> => {
    const p = store.getProject(projectId);
    const location = remoteLocationOf(p);
    return p && location ? { fs: await d.remote.fs(location), key: p.path } : null;
  };

  /** 在哪里跑 git：本机项目是目录，远程项目经远程的执行器 */
  const gitAt = async (projectId: string): Promise<GitWhere> => {
    const location = remoteLocationOf(store.getProject(projectId));
    if (!location) return projectRoot(projectId);
    const rt = await d.remote.runtime(location);
    return remoteGit(d.remote.executorOf(rt), rt.root);
  };
  const isRemote = (projectId: string): boolean => !!remoteLocationOf(store.getProject(projectId));

  /** 选一个要添加到会话的文件夹；取消返回 null */
  const chooseExtraDir = async (): Promise<string | null> => {
    const w = callerWindow();
    const title = { 'zh-CN': '选择要添加的文件夹', 'en-US': 'Choose a Folder to Add' }[store.getSettings().language];
    const opts = { properties: ['openDirectory' as const], title };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  };
  /** 检查失败的原因直接显示给用户，按界面语言给出 */
  const localized = async <T,>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (e) {
      throw e instanceof ExtraDirError ? new Error(e.text(store.getSettings().language)) : e;
    }
  };

  /** 改完记忆通知所有窗口，发起的也在内：接口约定是收到通知就重新拉列表 */
  const changeMemory = <T,>(change: () => T): T => {
    try {
      const r = change();
      d.notifyOthers('memory:changed', null, null);
      return r;
    } catch (e) {
      if (!(e instanceof MemoryStoreError)) throw e;
      throw new Error(e.code === 'full' ? mt('error.memoryFull', { count: MEMORY_MAX_PER_SCOPE }) : mt('error.memoryMissing'));
    }
  };

  const impl: Impl = {
    system: {
      info: async () => d.systemInfo(),
      openExternal: async (url) => {
        if (!/^https?:|^mailto:/i.test(url)) throw new Error('只允许打开 http/https 链接');
        await shell.openExternal(url);
      },
      showItemInFolder: async (p) => shell.showItemInFolder(p),
      minimize: async () => callerWindow()?.minimize(),
      toggleMaximize: async () => {
        const w = callerWindow();
        if (!w) return;
        if (w.isMaximized()) w.unmaximize();
        else w.maximize();
      },
      close: async () => callerWindow()?.close(),
      setTitleBarTheme: async (theme) => {
        const w = callerWindow();
        if (w) setTitleBarTheme(w, theme);
      },
      ignoreMenuShortcuts: async (ignore) => callerWindow()?.webContents.setIgnoreMenuShortcuts(ignore),
      notify: async (title, body) => {
        if (Notification.isSupported()) new Notification({ title, body }).show();
      },
    },
    settings: {
      get: async () => store.getSettings(),
      update: async (patch) => {
        const before = store.getSettings();
        const next = store.updateSettings(patch as Parameters<Store['updateSettings']>[0]);
        // 关掉电脑操作：已经给出去的授权一并作废，等着的申请按拒绝处理
        if (before.computerUse && !next.computerUse) d.computer.access.clear();
        if (next.language !== before.language) d.onLanguageChanged();
        // macOS 菜单的加速键先于页面收到按键：不跟着改的话，改掉的旧键位还会生效
        else if (JSON.stringify(next.keybindings ?? {}) !== JSON.stringify(before.keybindings ?? {})) d.onKeybindingsChanged();
        if (next.theme !== before.theme) applyThemeSource(next.theme);
        d.settingsChanged(next, callerWindow());
        return next;
      },
      setSecret: async (key, value) => store.setSecret(key, value),
      getKv: async <T,>(key: string) => store.getKv<T | null>(key, null),
      setKv: async (key, value) => store.setKv(key, value),
    },
    providers: {
      list: async () => store.listProviders(),
      upsert: async (input) => {
        const rec = store.upsertProvider(input);
        d.providers.invalidate(rec.id);
        providersChanged();
        return rec;
      },
      delete: async (pid) => {
        store.deleteProvider(pid);
        d.providers.invalidate(pid);
        providersChanged();
      },
      test: async (pid) => {
        const r = await d.providers.test(pid);
        // 测试成功会顺带更新已添加模型的名称、上限等
        if (r.ok) providersChanged();
        return r;
      },
      testDraft: (input) => d.providers.testDraft(input),
      guessProtocol: async (key) => d.providers.guessProtocol(key),
      models: async (pid) => store.listModels(pid),
      setModelCapabilities: async (pid, mid, overrides) => {
        store.setModelCapabilityOverrides(pid, mid, overrides);
        providersChanged();
        return store.getModel(pid, mid) ?? null;
      },
      setModelEngine: async (pid, mid, engine) => {
        store.setModelEngine(pid, mid, engine);
        providersChanged();
        return store.getModel(pid, mid) ?? null;
      },
      cliStatus: (refresh) => d.cli.status(refresh),
      setModelLimits: async (pid, mid, overrides) => {
        store.setModelLimitOverrides(pid, mid, overrides);
        providersChanged();
        return store.getModel(pid, mid) ?? null;
      },
      catalog: (pid, refresh) => d.providers.catalog(pid, refresh),
      addModels: async (pid, mids) => {
        const added = d.providers.addModels(pid, mids);
        providersChanged();
        return added;
      },
      addModel: async (pid, mid) => {
        d.providers.addModels(pid, [mid]);
        providersChanged();
        return store.getModel(pid, mid)!;
      },
      deleteModel: async (pid, mid) => {
        store.deleteModel(pid, mid);
        providersChanged();
      },
    },
    conversations: {
      list: async (opts) => store.listConversations(opts ?? {}),
      get: async (cid) => store.getConversation(cid) ?? null,
      create: async (input) => {
        const s = store.getSettings();
        const project = input?.projectId ? store.getProject(input.projectId) : undefined;
        const dirs = await localized(resolveExtraDirs(input?.extraDirs ?? [], localProjectRootOrNull(project) ?? undefined));
        const conv = store.createConversation({
          mode: project?.mode ?? s.defaultMode,
          providerId: project?.providerId ?? s.defaultProviderId,
          model: project?.model ?? s.defaultModel,
          ...input,
          extraDirs: dirs,
        });
        d.conversationUpdated(conv);
        return conv;
      },
      update: async (cid, { compaction, ...rest }) => {
        const conv = store.updateConversation(
          cid,
          // 只有显式传了 compaction 才改；null 表示清掉会话覆盖
          compaction === undefined ? rest : { ...rest, compaction: compaction ?? undefined },
          { touch: false },
        );
        d.conversationUpdated(conv);
        return conv;
      },
      setArchived: async (cid, archived) => {
        const conv = store.setConversationArchived(cid, archived);
        if (archived) d.loops.remove(cid);
        d.conversationUpdated(conv);
        return conv;
      },
      setUnread: async (cid, unread) => {
        const conv = store.setConversationUnread(cid, unread);
        d.conversationUpdated(conv);
        return conv;
      },
      addDir: async (cid, dir) => {
        const main = (c: ConversationRecord): string => {
          const root = c.projectId ? localProjectRootOrNull(store.getProject(c.projectId)) : null;
          if (!root) throw new ExtraDirError('noFolder', { dir: dir ?? '' });
          return root;
        };
        const add = async (): Promise<ConversationRecord | null> => {
          const before = store.getConversation(cid);
          if (!before) throw new Error(mt('error.conversationMissing'));
          main(before);
          const picked = dir ?? (await chooseExtraDir());
          if (!picked) return null;
          // 对话框开着的时候会话可能变了，重新读
          const now = store.getConversation(cid);
          if (!now) throw new Error(mt('error.conversationMissing'));
          const checked = await resolveExtraDir(picked, main(now), now.extraDirs ?? []);
          return store.setConversationExtraDirs(cid, [...(now.extraDirs ?? []), checked]);
        };
        const conv = await localized(add());
        if (conv) d.conversationUpdated(conv);
        return conv;
      },
      removeDir: async (cid, dir) => {
        const target = normalizeDir(dir);
        const dirs = store.getConversation(cid)?.extraDirs ?? [];
        const conv = store.setConversationExtraDirs(cid, dirs.filter((x) => x !== dir && normalizeDir(x) !== target));
        d.conversationUpdated(conv);
        return conv;
      },
      delete: async (cid) => {
        const conv = store.getConversation(cid);
        if (!conv) return '';
        // 要在停止运行之前：否则循环会先因为「停止生成」结束，提示的原因就不对了
        d.loops.remove(cid);
        d.agent.stop(cid);
        void d.backgroundTasks.forget(cid);
        // 撤销删除能把会话找回来，授权不跟着回来：要看就重新申请
        d.computer.access.clear(cid);
        const w = callerWindow();
        const token = cleanup.deleteConversation(conv, w ? watchUndoWindow(w) : undefined);
        d.conversationDeleted(cid);
        return token;
      },
      undoDelete: async (token) => {
        const conv = cleanup.undoDelete(token);
        if (conv) d.conversationUpdated(conv);
        return conv;
      },
      finalizeDelete: (token) => cleanup.finalizeDelete(token),
      finishDeletes: (fresh) => cleanup.finishDeletes(fresh ? callerWindow()?.id : undefined),
      messages: async (cid) => store.listMessages(cid),
      exportMarkdown: async (cid) => {
        const conv = store.getConversation(cid);
        // false 表示用户取消；内容不在了要报错，否则界面上看起来像没点到
        if (!conv) throw new Error(mt('error.conversationMissing'));
        const w = callerWindow();
        const opts = { defaultPath: `${conv.title.replace(/[\\/:*?"<>|]/g, '_')}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] };
        const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
        if (r.canceled || !r.filePath) return false;
        await writeFile(r.filePath, toMarkdown(conv, store.listMessages(cid)), 'utf8');
        return true;
      },
      branches: async (cid) => d.agent.branches(cid),
      compact: async (cid) => d.agent.compact(cid),
      goal: async (cid) => d.agent.goal(cid),
      setGoal: async (cid, goal) => {
        const saved = d.agent.setGoal(cid, goal);
        notifyOthers('conversation:state-changed', { id: cid, part: 'session' });
        return saved;
      },
      contextStart: async (cid) => d.agent.contextStart(cid),
      setContextStart: async (cid, mid) => {
        const ok = d.agent.setContextStart(cid, mid);
        if (ok) notifyOthers('conversation:state-changed', { id: cid, part: 'session' });
        return ok;
      },
    },
    chat: {
      send: (input) => d.agent.send(input),
      unqueue: async (cid, qid) => d.agent.unqueue(cid, qid),
      steer: async (cid) => d.agent.steer(cid),
      stop: async (cid) => d.agent.stop(cid),
      regenerate: (cid, mid) => d.agent.regenerate(cid, mid),
      editAndResend: (cid, mid, text) => d.agent.editAndResend(cid, mid, text),
      // 编辑重发、重新生成产生的分支不用在这里通知：它们会开始一轮运行，各窗口收到 run_start 时已经会重新拉取
      switchBranch: async (cid, anchor, index) => {
        const messages = d.agent.switchBranch(cid, anchor, index);
        if (messages) notifyOthers('conversation:state-changed', { id: cid, part: 'messages' });
        return messages;
      },
      respondApproval: async (resp) => d.agent.respondApproval(resp),
      answerQuestion: async (resp) => d.answerQuestion(resp),
      activeRuns: async () =>
        d.agent.activeRuns().map((r) => {
          // 提问卡和电脑操作的授权卡都是在等用户点
          const asking = d.askingQuestion(r.conversationId) ?? d.computer.access.current(r.conversationId)?.callId;
          return { ...r, approvals: d.pendingApprovals(r.conversationId), ...(asking ? { asking } : {}) };
        }),
      suggestNext: (cid) => d.quickAsk.suggestNext(cid),
    },
    side: {
      ask: async (input) => d.quickAsk.ask(input),
      cancel: async (requestId) => d.quickAsk.cancel(requestId),
    },
    projects: {
      list: async () => store.listProjects(),
      add: async (path) => {
        let dir = path;
        if (!dir) {
          const w = callerWindow();
          const opts = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>, title: mt('dialog.chooseProject') };
          const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
          if (r.canceled || !r.filePaths[0]) return null;
          dir = r.filePaths[0];
        }
        // 远程的位置串不能从这里进来：它没有经过连接检查
        if (isRemoteProjectPath(dir)) throw new Error(mt('error.remoteOnlyViaConnect'));
        const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
        const p = store.addProject({ name, path: dir, mode: store.getSettings().defaultMode });
        d.onProjectsChanged();
        return p;
      },
      update: async (pid, patch) => {
        const p = store.updateProject(pid, patch as Parameters<Store['updateProject']>[1]);
        d.onProjectsChanged();
        return p;
      },
      remove: (pid) => cleanup.removeProject(pid),
      pickDir: async (extraFor) => {
        const dir = await chooseExtraDir();
        if (!dir || !extraFor) return dir;
        return localized(resolveExtraDir(dir, projectRoot(extraFor.projectId), extraFor.dirs));
      },
    },
    remote: {
      wslDistros: () => d.remote.wslDistros(),
      addProject: async (input) => {
        const { path, ...target } = input;
        try {
          const { root } = await d.remote.checkFolder(target, path);
          const location = formatProjectLocation({ ...target, root });
          const name = root.split('/').filter(Boolean).pop() ?? remoteLabel({ ...target, root });
          const project = store.addProject({ name, path: location, mode: store.getSettings().defaultMode });
          d.onProjectsChanged();
          return { ok: true, project };
        } catch (e) {
          if (e instanceof RemoteProblemError) return { ok: false, problem: e.problem, message: e.message, detail: e.detail };
          throw e;
        }
      },
    },
    files: {
      list: async (pid, dir) => {
        const r = await remoteFiles(pid);
        return r ? listRemoteDir(r.fs, dir) : listDir(projectRoot(pid), dir);
      },
      read: async (pid, p) => {
        const r = await remoteFiles(pid);
        return r ? readRemoteFile(r.fs, p) : readProjectFile(projectRoot(pid), p);
      },
      readForApproval: async (cid, requestId) => {
        const request = d.pendingApprovals(cid).find((r) => r.id === requestId);
        const pid = store.getConversation(cid)?.projectId;
        const location = remoteLocationOf(pid ? store.getProject(pid) : undefined);
        return location ? readRemoteApprovalTarget(await d.remote.fs(location), request) : readApprovalTarget(request);
      },
      readPdf: async (pid, p) => {
        const r = await remoteFiles(pid);
        return r ? readRemotePdf(r.fs, p) : readProjectPdf(projectRoot(pid), p);
      },
      previewDocument: async (pid, p) => {
        const r = await remoteFiles(pid);
        return r ? previewRemoteDocument(r.fs, p) : previewProjectDocument(projectRoot(pid), p);
      },
      // 远程没有文件监听，下面几个写操作做完后自己通知一声
      write: async (pid, p, content) => {
        const r = await remoteFiles(pid);
        if (!r) return writeProjectFile(projectRoot(pid), p, content);
        await writeRemoteFile(r.fs, p, content);
        d.remoteChanged(pid, [p]);
      },
      create: async (pid, p, type) => {
        const r = await remoteFiles(pid);
        if (!r) return createEntry(projectRoot(pid), p, type);
        await createRemoteEntry(r.fs, p, type);
        d.remoteChanged(pid, [p]);
      },
      rename: async (pid, from, to) => {
        const r = await remoteFiles(pid);
        if (!r) return renameEntry(projectRoot(pid), from, to);
        await renameRemoteEntry(r.fs, from, to);
        d.remoteChanged(pid, [from, to]);
      },
      delete: async (pid, p) => {
        const r = await remoteFiles(pid);
        if (r) {
          // 远程没有回收站，是直接删；界面上先做了就地的二次确认
          await deleteRemoteEntry(r.fs, p);
          return d.remoteChanged(pid, [p]);
        }
        const abs = await locateInProject(projectRoot(pid), p);
        // 移到回收站而不是永久删除，误删可恢复
        await shell.trashItem(abs);
      },
      reveal: async (pid, p) => shell.showItemInFolder(await locateInProject(projectRoot(pid), p)),
      open: async (pid, p) => {
        const abs = await locateInProject(projectRoot(pid), p);
        // 没有关联程序时 openPath 返回错误文本而不是抛错：退回到在文件夹中定位
        if (await shell.openPath(abs)) shell.showItemInFolder(abs);
      },
      search: async (pid, q) => {
        const r = await remoteFiles(pid);
        return r ? d.remoteSearch.search(r.key, r.fs, q) : searchFiles(projectRoot(pid), q);
      },
      openLink: async (cid, href) => {
        const conv = store.getConversation(cid);
        const project = conv?.projectId ? store.getProject(conv.projectId) : undefined;
        const root = localProjectRootOrNull(project) ?? undefined;
        const plan = await planLocalLink(href, { projectRoot: root, workspace: join(d.dataDir, 'workspace', cid), remote: !!remoteLocationOf(project) });
        switch (plan.kind) {
          case 'remote':
            return { action: 'remote' };
          case 'ignored':
            return { action: 'ignored' };
          case 'missing':
            return { action: 'missing', path: plan.path };
          case 'panel':
            return { action: 'panel', path: plan.rel };
          case 'reveal':
            shell.showItemInFolder(plan.abs);
            return { action: 'revealed' };
          case 'open': {
            // 没有关联程序等情况下 openPath 返回错误文本而不是抛错：退回到在文件夹中定位
            const err = await shell.openPath(plan.abs);
            if (!err) return { action: 'opened' };
            shell.showItemInFolder(plan.abs);
            return { action: 'revealed' };
          }
        }
      },
    },
    assets: {
      import: async (att, cid) =>
        d.assets.save(Buffer.from(att.data, 'base64'), { mimeType: att.mimeType, name: att.name, conversationId: cid }),
      get: async (aid) => store.getAsset(aid) ?? null,
      list: async (opts) => store.listAssets(opts ?? {}),
      saveAs: async (aid) => {
        const a = await d.assets.read(aid);
        if (!a) throw new Error(mt('error.assetMissing'));
        const w = callerWindow();
        const opts = { defaultPath: a.asset.name ?? a.asset.path };
        const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
        if (r.canceled || !r.filePath) return false;
        await writeFile(r.filePath, a.data);
        return true;
      },
      delete: async (aid) => d.assets.delete(aid),
    },
    decks: {
      get: async (did) => store.getDeck(did) ?? null,
      list: async (cid) => store.listDecks(cid),
      save: async (did, deck) => {
        const cur = store.getDeck(did);
        if (!cur) throw new Error(mt('error.deckMissing'));
        const r = validateDeck(deck);
        if (!r.ok) throw new Error(r.errors.join('\n'));
        return store.saveDeck({ id: did, title: r.deck.title, deck: r.deck });
      },
      exportPptx: async (did) => {
        const rec = store.getDeck(did);
        if (!rec) throw new Error(mt('error.deckMissing'));
        const r = validateDeck(rec.deck);
        if (!r.ok) throw new Error(mt('error.deckInvalid'));
        const w = callerWindow();
        const opts = { defaultPath: `${rec.title.replace(/[\\/:*?"<>|]/g, '_')}.pptx`, filters: [{ name: 'PowerPoint', extensions: ['pptx'] }] };
        const sr = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
        if (sr.canceled || !sr.filePath) return false;
        const bytes = await exportPptx(r.deck, {
          author: 'HuaYe Agent',
          resolveImage: async (ref: ImageRef) => {
            if ('assetId' in ref) {
              const a = await d.assets.read(ref.assetId);
              return a ? { data: Buffer.from(a.data).toString('base64'), mimeType: a.asset.mimeType } : null;
            }
            if ('url' in ref) {
              try {
                const { net } = await import('electron');
                const res = await net.fetch(ref.url);
                if (!res.ok) return null;
                const buf = Buffer.from(await res.arrayBuffer());
                return { data: buf.toString('base64'), mimeType: res.headers.get('content-type') ?? 'image/png' };
              } catch {
                return null;
              }
            }
            return null;
          },
        });
        await writeFile(sr.filePath, bytes);
        shell.showItemInFolder(sr.filePath);
        return true;
      },
    },
    permissions: {
      rules: async () => store.listRules(),
      addRule: async (r) => store.addRule(r),
      deleteRule: async (rid) => store.deleteRule(rid),
      audit: async (opts) => store.listAudit(opts ?? {}),
    },
    checkpoints: {
      list: (cid) => d.checkpoints.list(cid),
      revert: (cpid) => d.checkpoints.revert(cpid),
      diff: (cpid, p) => d.checkpoints.diff(cpid, p),
      summary: (cid, runId) => d.checkpoints.summary(cid, runId),
    },
    git: {
      status: async (pid) => gitStatus(await gitAt(pid)),
      diff: async (pid, p, staged) => {
        const where = await gitAt(pid);
        const current = async (): Promise<string> => {
          const r = await remoteFiles(pid);
          if (!r) return (await readProjectFile(projectRoot(pid), p).catch(() => ({ content: '' }))).content;
          // 文件删掉了是正常情况；读不到别的原因（连不上）要报出来，不然对比会显示成整个文件被删
          return (await readRemoteFile(r.fs, p).catch((e: unknown) => (e instanceof RemoteMissingError ? { content: '' } : Promise.reject(e)))).content;
        };
        // 两边各是一次往返（远程是各一次连接），一起发
        const [before, after] = await Promise.all([gitShow(where, 'HEAD', p), staged ? gitShow(where, '', p) : current()]);
        return { before, after };
      },
      stage: async (pid, paths) => gitStage(await gitAt(pid), paths),
      unstage: async (pid, paths) => gitUnstage(await gitAt(pid), paths),
      commit: async (pid, msg) => gitCommit(await gitAt(pid), msg),
      branches: async (pid) => gitBranches(await gitAt(pid)),
      checkout: async (pid, b) => {
        await gitCheckout(await gitAt(pid), b);
        // 切分支会换掉一批文件；本机靠文件监听，远程要自己说
        if (isRemote(pid)) d.remoteChanged(pid);
      },
      init: async (pid) => {
        await gitInit(await gitAt(pid));
        if (isRemote(pid)) d.remoteChanged(pid);
      },
    },
    terminal: {
      create: async (pid) => {
        const location = pid ? remoteLocationOf(store.getProject(pid)) : undefined;
        // 远程项目：在本机的伪终端里启动 ssh / wsl.exe，连上后进到项目目录。本机这一头的工作目录用主目录就行
        const tid = location
          ? d.terminal.create(homedir(), d.remote.terminalLaunch(location))
          : d.terminal.create(pid ? projectRoot(pid) : join(d.dataDir, 'workspace'));
        const w = callerWindow();
        if (w) ownTerminal(w, tid);
        if (pid) terminalProjects.set(tid, pid);
        return tid;
      },
      write: async (tid, data) => d.terminal.write(tid, data),
      resize: async (tid, cols, rows) => d.terminal.resize(tid, cols, rows),
      kill: async (tid) => {
        terminalProjects.delete(tid);
        d.terminal.kill(tid);
      },
    },
    media: {
      options: async (kind) => d.media.listOptions(kind),
    },
    mcp: {
      list: async () => store.listMcpServers(),
      upsert: async (s) => {
        const rec = store.upsertMcpServer(s);
        void d.mcp.reconnect(rec.id);
        return rec;
      },
      delete: async (mid) => {
        await d.mcp.disconnect(mid);
        store.deleteMcpServer(mid);
      },
      status: async () => d.mcp.status(),
      reconnect: (mid) => d.mcp.reconnect(mid),
    },
    plugins: {
      list: async () => d.plugins.list(),
      choose: async () => {
        const w = callerWindow();
        const opts = { properties: ['openDirectory' as const], title: mt('plugin.chooseTitle'), buttonLabel: mt('plugin.chooseButton') };
        const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
        const dir = r.canceled ? undefined : r.filePaths[0];
        if (!dir) return null;
        try {
          return d.plugins.preview(dir);
        } catch (e) {
          if (e instanceof PluginError) return { problem: e.problem, ...(e.detail ? { detail: e.detail } : {}) };
          throw e;
        }
      },
      install: async (source) => {
        try {
          return await d.plugins.install(source);
        } catch (e) {
          throw e instanceof PluginError ? new Error(e.text()) : e;
        }
      },
      setEnabled: async (name, enabled) => d.plugins.setEnabled(name, enabled),
      uninstall: (name) => d.plugins.uninstall(name),
      undoUninstall: (token) => d.plugins.undoUninstall(token),
      commands: async () => d.plugins.commands(),
      expand: async (name, args) => d.plugins.expand(name, args),
      openDir: async () => {
        mkdirSync(d.plugins.root(), { recursive: true });
        await shell.openPath(d.plugins.root());
      },
    },
    skills: {
      list: async (pid) => d.skills.list(pid ? localProjectRootOrNull(store.getProject(pid)) : null),
      openDir: async () => {
        mkdirSync(d.skills.userDir(), { recursive: true });
        await shell.openPath(d.skills.userDir());
      },
    },
    computer: {
      supported: async () => d.computer.supported,
      pending: async (cid) => d.computer.access.current(cid),
      answer: async (a) => d.computer.access.answer(a),
      grants: async (cid) => d.computer.access.grants(cid),
      revoke: async (cid, appId) => d.computer.access.revoke(cid, appId),
    },
    memory: {
      list: async () => store.listMemories(),
      save: async (input) => {
        let projectId: string | undefined;
        if (input.scope === 'project') {
          // 项目从列表里移除后，它的记忆还在，仍然可以改；新建则必须是现有的项目
          const kept = input.id ? store.getMemory(input.id)?.projectId : undefined;
          projectId = memoryOwnerId(store, input.projectId) ?? (kept === input.projectId ? kept : undefined);
          if (!projectId) throw new Error(mt('error.projectMissing'));
        }
        return changeMemory(() => store.saveMemory({ ...input, description: input.description ?? '', projectId, source: 'user' }));
      },
      delete: async (mid) => void changeMemory(() => store.deleteMemory(mid)),
      restore: async (record) => changeMemory(() => store.restoreMemory(record)),
    },
    cli: {
      info: (refresh) => d.cli.info(refresh),
      checkLatest: (force) => d.cli.checkLatest(force),
      update: () => d.cli.update(),
    },
    updates: {
      check: () => d.updates.check(),
      status: async () => d.updates.getStatus(),
      install: () => d.updates.install(),
    },
    usage: {
      // 每次查询新建一份价格查找：服务商可能刚被改过协议或删掉
      report: async (q) => store.usageReport(q, priceLookup(store)),
      conversation: async (cid) => store.conversationUsage(cid, priceLookup(store)),
      requests: async (cid) => store.usageRequests(cid, undefined, priceLookup(store)),
    },
    pr: {
      status: async (pid) => gh.status(projectRoot(pid)),
      create: async (pid, opts) => gh.create(projectRoot(pid), opts),
      merge: async (pid, opts) => gh.merge(projectRoot(pid), opts),
      failedLogs: async (pid) => gh.failedLogs(projectRoot(pid)),
      autoFix: async (cid) => d.prWatch.isEnabled(cid),
      setAutoFix: async (cid, enabled) => {
        const on = d.prWatch.setEnabled(cid, enabled);
        notifyOthers('pr:autofix-changed', { conversationId: cid, enabled: on });
        return on;
      },
    },
    worktrees: {
      create: async (pid, name) => {
        const p = store.getProject(pid);
        // 在副本里再开副本，仍然从原项目分出来，不一层套一层
        const parent = p?.parentId ? store.getProject(p.parentId) : p;
        if (!parent) throw new Error(mt('error.projectMissing'));
        const wt = await createWorktree({ projectPath: localProjectRoot(parent), name: name ?? '', branchPrefix: store.getSettings().worktreeBranchPrefix });
        const project = store.addWorktreeProject(parent.id, { name: wt.branch.split('/').pop() || wt.branch, path: wt.path, branch: wt.branch });
        d.onProjectsChanged();
        return { project, copied: wt.copied, skipped: wt.skipped };
      },
      status: async (pid) => worktreeStatus(projectRoot(pid)),
      remove: async (pid, force) => {
        const p = store.getProject(pid);
        const parent = p?.parentId ? store.getProject(p.parentId) : undefined;
        if (!p || !parent) throw new Error(mt('error.projectMissing'));
        // AI 还在里面改文件时不能抽走目录
        if (d.agent.activeRuns().some((r) => store.getConversation(r.conversationId)?.projectId === pid)) {
          throw new Error(mt('error.conversationBusy'));
        }
        // 服务器还在副本里运行时，Windows 上删不掉目录
        await d.devServers.stopProject(pid);
        // 归档不会停后台命令，它们的工作目录就在副本里
        for (const c of store.listConversations({ projectId: pid })) await d.backgroundTasks.stopAll(c.id);
        await removeWorktree({ projectPath: parent.path, path: p.path, branch: p.branch, force });
        store.removeProject(pid);
        d.onProjectsChanged();
      },
    },
    scheduled: {
      list: async () => d.scheduler.list(),
      upsert: async (input) => d.scheduler.upsert(input),
      delete: async (sid) => d.scheduler.delete(sid),
      setEnabled: async (sid, enabled) => d.scheduler.setEnabled(sid, enabled),
      runNow: (sid) => d.scheduler.runNow(sid),
      runs: async (sid) => d.scheduler.runs(sid),
    },
    research: {
      availability: async (providerId, model) => d.agent.researchAvailability(providerId, model),
    },
    loops: {
      list: async () => d.loops.list(),
      start: async (input) => {
        if (!store.getConversation(input.conversationId)) throw new Error(mt('error.conversationMissing'));
        return d.loops.start(input);
      },
      stop: async (cid) => d.loops.stop(cid),
      runNow: async (cid) => d.loops.runNow(cid),
    },
    speech: {
      target: async () => d.speech.target(),
      options: async () => d.speech.options(),
      transcribe: (req) => d.speech.transcribe(req.id, req.audio),
      cancel: async (rid) => d.speech.cancel(rid),
    },
    tasks: {
      list: async (cid) => d.backgroundTasks.list(cid),
      output: async (cid, tid) => d.backgroundTasks.output(cid, tid),
      kill: (cid, tid) => d.backgroundTasks.kill(cid, tid),
    },
    window: {
      openConversation: async (cid) => {
        if (!store.getConversation(cid)) throw new Error(mt('error.conversationMissing'));
        d.openConversationWindow(cid, callerWindow());
      },
    },
    browser: {
      state: async () => d.browser.state(callerWindow()?.id),
      navigate: async (url) => d.browser.navigate(url, callerWindow()?.id),
      back: async () => d.browser.back(callerWindow()?.id),
      forward: async () => d.browser.forward(callerWindow()?.id),
      reload: async () => d.browser.reload(callerWindow()?.id),
      stop: async () => d.browser.stop(callerWindow()?.id),
      setBounds: async (rect) => {
        const w = callerWindow();
        if (w) d.browser.setBounds(w.id, rect);
      },
      openExternal: async () => {
        const { url } = d.browser.state(callerWindow()?.id);
        if (/^https?:/i.test(url)) await shell.openExternal(url);
      },
    },
    devServers: {
      list: async (pid) => d.devServers.list(pid),
      start: (pid, name) => d.devServers.start(pid, name),
      stop: (pid, name) => d.devServers.stop(pid, name),
      logs: async (pid, name, tail) => d.devServers.logs(pid, name, tail),
      setAutoVerify: async (pid, enabled) => d.devServers.setAutoVerify(pid, enabled),
    },
  };

  const handlers = new Map<string, { schema: z.ZodType<unknown[]>; fn: (...args: unknown[]) => unknown }>();
  for (const ns of Object.keys(API_SHAPE) as Array<keyof HuayeApi>) {
    for (const m of API_SHAPE[ns] as string[]) {
      const fn = (impl[ns] as Record<string, (...a: unknown[]) => unknown>)[m];
      const schema = (SCHEMAS[ns] as Record<string, z.ZodType<unknown[]>>)[m];
      if (!fn || !schema) throw new Error(`IPC 未实现：${ns}.${m}`);
      handlers.set(`${ns}.${m}`, { schema, fn });
    }
  }

  ipcMain.handle('huaye:invoke', async (event, channel: unknown, ...args: unknown[]) => {
    // 只接受来自本应用窗口的调用
    const from = d.windowOf(event.sender);
    if (!from) throw new Error('forbidden');
    const h = typeof channel === 'string' ? handlers.get(channel) : undefined;
    if (!h) throw new Error(`未知调用：${String(channel)}`);
    // 去掉末尾 undefined，便于可选参数通过 tuple 校验
    while (args.length && args[args.length - 1] === undefined) args.pop();
    const parsed = h.schema.safeParse(args);
    if (!parsed.success) {
      throw new Error(`参数无效（${channel}）：${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    }
    return caller.run(from, () => h.fn(...parsed.data));
  });
}
