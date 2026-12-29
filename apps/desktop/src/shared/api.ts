/**
 * 主进程 ↔ 渲染进程的 IPC 契约。
 * 渲染进程通过 window.huaye 调用（preload 生成代理），主进程在 ipc.ts 中按同样结构注册实现。
 * 方法名会被拍平成 `命名空间.方法` 作为 channel。
 */
import type {
  AgentEvent,
  AppSettings,
  ApprovalResponse,
  Asset,
  AuditEntry,
  CanonicalMessage,
  CheckpointRecord,
  CompactionConfig,
  ConversationRecord,
  DeckRecord,
  McpServerRecord,
  CliAvailability,
  EngineKind,
  ModelCapabilityOverrides,
  ModelLimitOverrides,
  ModelInfo,
  ModelRecord,
  PermissionMode,
  PermissionRule,
  ProjectRecord,
  ProviderError,
  ProviderRecord,
  Protocol,
  ThinkingEffort,
  UsageQuery,
  UsageReport,
  UsageRequestRecord,
  UsageTotals,
} from '@huaye/shared';

export interface ProviderInput {
  id?: string;
  name: string;
  protocol: Protocol;
  baseURL?: string;
  openaiApi?: 'chat' | 'responses';
  extraHeaders?: Record<string, string>;
  enabled?: boolean;
  apiKey?: string;
}

/** IPC 结构化克隆后 undefined 与「没给」难以区分，可清空的字段显式用 null */
export type ConversationPatch = Partial<Omit<ConversationRecord, 'compaction'>> & {
  compaction?: CompactionConfig | null;
};
export type SettingsPatch = Partial<Omit<AppSettings, 'compactMaxTokens'>> & { compactMaxTokens?: number | null };

/** models 为远端清单里的模型数；added 为该服务商已添加的模型数（只有已保存的服务商才有） */
export type TestResult = { ok: true; models: number; added?: number } | { ok: false; error: ProviderError };

/** 远端清单里的一项，added 表示已加进模型列表 */
export type CatalogModel = ModelInfo & { added: boolean };

/** recommended：尚未添加的模型里最常用的一个，新建服务商时预选 */
export type CatalogResult = { ok: true; models: CatalogModel[]; recommended?: string } | { ok: false; error: ProviderError };

export interface Attachment {
  name: string;
  mimeType: string;
  /** base64 */
  data: string;
}

/** 文本附件内联进消息时保留的最大字数；渲染进程据此提前告知用户超出部分不会发送 */
export const TEXT_ATTACHMENT_MAX_CHARS = 200_000;

export interface SendInput {
  conversationId: string;
  text: string;
  attachments?: Attachment[];
  /** 本次覆盖会话的模型 / 模式 */
  providerId?: string;
  model?: string;
  mode?: PermissionMode;
  thinking?: boolean;
  thinkingEffort?: ThinkingEffort;
  /** 运行中发送时立即插话：打断当前步骤，马上交给模型；空闲时与普通发送相同 */
  steer?: boolean;
}

export interface FileNode {
  name: string;
  /** 相对项目根，/ 分隔 */
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

/** 点击对话里的本地文件链接后主进程做了什么 */
export type LocalLinkResult =
  /** 项目内的文本文件：交给文件面板打开（项目相对路径，/ 分隔） */
  | { action: 'panel'; path: string }
  | { action: 'opened' }
  | { action: 'revealed' }
  /** path 为链接里写的路径 */
  | { action: 'missing'; path: string }
  /** 不是本地路径（未知协议等） */
  | { action: 'ignored' };

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: Array<{ path: string; index: string; worktree: string }>;
}

export interface ChangeSummaryFile {
  /** 绝对路径 */
  path: string;
  /** 相对项目根，/ 分隔；不在项目内时等于 path */
  relPath: string;
  added: number;
  removed: number;
  status: 'added' | 'modified' | 'deleted';
}

/** 二进制或过大的文件也列在 files 里，但行数记 0 */
export interface ChangeSummary {
  files: ChangeSummaryFile[];
  added: number;
  removed: number;
}

export interface CheckpointInfo extends CheckpointRecord {
  /** 相对项目根的文件列表 */
  relFiles: string[];
}

export interface McpStatus {
  id: string;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  tools: string[];
}

export interface WindowState {
  maximized: boolean;
  focused: boolean;
}

export interface MediaModelOption {
  id: string;
  displayName: string;
  kind: 'image' | 'video';
  supportsReference: boolean;
  providerId: string;
  providerName: string;
}

export interface RunState {
  conversationId: string;
  runId: string;
}

/** 运行中发送不会打断当前运行，而是排队；此时 queuedId 为排队项 ID，runId 为正在进行的运行 */
export interface SendResult extends RunState {
  queuedId?: string;
  /** 要求立即插话，但当前引擎做不到，只能等本轮结束后发送 */
  steerDeferred?: boolean;
}

/** deferred：当前引擎不支持插话，排队内容等本轮结束后发送；none：没有运行或队列为空 */
export type SteerResult = 'interrupted' | 'deferred' | 'none';

/** 本机 Claude CLI 的检测结果 */
export interface CliStatus {
  state: CliAvailability;
  version?: string;
  minVersion: string;
  /** state 为 unusable 时的具体原因 */
  detail?: string;
}

/** 每个会话最多排队的条数：再多通常是误操作，也会让一次插话的上下文过长 */
export const QUEUE_LIMIT = 10;

/** 自动更新状态机：后台下载完成后停在 ready，等用户点「重启并更新」 */
export type UpdateStatus =
  | { state: 'disabled'; reason: string }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'latest'; checkedAt: number }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string };

export interface HuayeApi {
  system: {
    info(): Promise<{ platform: string; version: string; dataDir: string; dockerAvailable: boolean; shell: string }>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    setTitleBarTheme(theme: 'light' | 'dark'): Promise<void>;
    notify(title: string, body: string): Promise<void>;
  };
  settings: {
    get(): Promise<AppSettings>;
    /** compactMaxTokens 传 null 表示不设上限 */
    update(patch: SettingsPatch): Promise<AppSettings>;
    setSecret(key: string, value: string | null): Promise<void>;
    getKv<T>(key: string): Promise<T | null>;
    setKv(key: string, value: unknown): Promise<void>;
  };
  providers: {
    list(): Promise<ProviderRecord[]>;
    upsert(input: ProviderInput): Promise<ProviderRecord>;
    delete(id: string): Promise<void>;
    /** 测试连接；成功时更新已添加模型的元数据，不增删模型 */
    test(id: string): Promise<TestResult>;
    /** 未保存时测试（向导用） */
    testDraft(input: ProviderInput): Promise<TestResult>;
    guessProtocol(key: string): Promise<Protocol | null>;
    models(providerId?: string): Promise<ModelRecord[]>;
    /** 手动修正识图 / 思考能力；null 恢复自动识别。返回更新后的记录（模型不存在时为 null） */
    setModelCapabilities(providerId: string, modelId: string, overrides: ModelCapabilityOverrides | null): Promise<ModelRecord | null>;
    /** 选择由哪个引擎运行；null 恢复默认 */
    setModelEngine(providerId: string, modelId: string, engine: EngineKind | null): Promise<ModelRecord | null>;
    /** 本机 Claude CLI 是否可用；refresh 为 true 时重新检测，否则用缓存 */
    cliStatus(refresh?: boolean): Promise<CliStatus>;
    /** 修正上下文窗口 / 最大输出；null 恢复自动值 */
    setModelLimits(providerId: string, modelId: string, overrides: ModelLimitOverrides | null): Promise<ModelRecord | null>;
    /** 可添加的模型清单；refresh 为 true 时重新拉取，否则优先用主进程内存里的缓存 */
    catalog(providerId: string, refresh?: boolean): Promise<CatalogResult>;
    /** 批量添加（已添加的跳过），返回新增的 ID */
    addModels(providerId: string, modelIds: string[]): Promise<string[]>;
    /** 手动输入 ID 添加单个模型 */
    addModel(providerId: string, modelId: string): Promise<ModelRecord>;
    deleteModel(providerId: string, modelId: string): Promise<void>;
  };
  conversations: {
    list(opts?: { projectId?: string | null; query?: string }): Promise<ConversationRecord[]>;
    get(id: string): Promise<ConversationRecord | null>;
    create(input?: Partial<ConversationRecord>): Promise<ConversationRecord>;
    /** compaction 传 null 表示恢复跟随全局 */
    update(id: string, patch: ConversationPatch): Promise<ConversationRecord>;
    /** 归档 / 取消归档；不改 updatedAt */
    setArchived(id: string, archived: boolean): Promise<ConversationRecord>;
    /** 标为未读 / 已读；不改 updatedAt */
    setUnread(id: string, unread: boolean): Promise<ConversationRecord>;
    /** 返回撤销令牌 */
    delete(id: string): Promise<string>;
    undoDelete(token: string): Promise<ConversationRecord | null>;
    messages(id: string): Promise<CanonicalMessage[]>;
    exportMarkdown(id: string): Promise<boolean>;
    /** 当前线上的分叉点：anchor（分叉处前一条消息 ID，开头为 "^"）→ 版本数与当前版本 */
    branches(id: string): Promise<Record<string, BranchInfo>>;
    /** /compact：立即把较早的历史压缩成摘要 */
    compact(id: string): Promise<CompactResult>;
    /** /goal：会话目标；null 表示没有 */
    goal(id: string): Promise<string | null>;
    /** 设置目标（空串或 null 清除），返回规范化后的目标 */
    setGoal(id: string, goal: string | null): Promise<string | null>;
    /** /clear：上下文起点（该消息及之前的内容不再发给模型）；null 表示没有清空过 */
    contextStart(id: string): Promise<string | null>;
    /** 设置上下文起点；运行中或消息不在会话里时返回 false */
    setContextStart(id: string, messageId: string | null): Promise<boolean>;
  };
  chat: {
    /** 会话空闲时开始新一轮；运行中则排队，在下一个工具间隙或答完后交给模型 */
    send(input: SendInput): Promise<SendResult>;
    /** 撤回排队项；已被取走（已交给模型）时返回 false */
    unqueue(conversationId: string, id: string): Promise<boolean>;
    /** 把已排队的输入立即插话（打断当前步骤） */
    steer(conversationId: string): Promise<SteerResult>;
    stop(conversationId: string): Promise<void>;
    /** 从某条 assistant 消息处重新生成（不传则最后一条） */
    regenerate(conversationId: string, fromMessageId?: string): Promise<RunState | null>;
    /** 编辑某条用户消息并重新发送 */
    editAndResend(conversationId: string, messageId: string, text: string): Promise<RunState | null>;
    /** 切换回复分支，返回切换后的消息；运行中或无效时返回 null */
    switchBranch(conversationId: string, anchor: string, index: number): Promise<CanonicalMessage[] | null>;
    respondApproval(resp: ApprovalResponse): Promise<void>;
    activeRuns(): Promise<RunState[]>;
  };
  projects: {
    list(): Promise<ProjectRecord[]>;
    /** 不传路径则弹出选择文件夹对话框 */
    add(path?: string): Promise<ProjectRecord | null>;
    update(id: string, patch: Partial<ProjectRecord>): Promise<ProjectRecord>;
    remove(id: string): Promise<void>;
  };
  files: {
    list(projectId: string, dir: string): Promise<FileNode[]>;
    read(projectId: string, path: string): Promise<{ content: string; binary: boolean; size: number }>;
    /** PDF 原始字节，交给渲染进程的 pdf.js；只接受项目内 .pdf */
    readPdf(projectId: string, path: string): Promise<Uint8Array>;
    write(projectId: string, path: string, content: string): Promise<void>;
    create(projectId: string, path: string, type: 'file' | 'dir'): Promise<void>;
    rename(projectId: string, from: string, to: string): Promise<void>;
    delete(projectId: string, path: string): Promise<void>;
    reveal(projectId: string, path: string): Promise<void>;
    /** 用系统默认程序打开项目内文件 */
    open(projectId: string, path: string): Promise<void>;
    search(projectId: string, query: string): Promise<string[]>;
    /** 打开对话里的本地文件链接；相对路径按该会话的工作目录解析 */
    openLink(conversationId: string, href: string): Promise<LocalLinkResult>;
  };
  assets: {
    import(att: Attachment, conversationId?: string): Promise<Asset>;
    get(id: string): Promise<Asset | null>;
    list(opts?: { kind?: Asset['kind'][]; conversationId?: string }): Promise<Asset[]>;
    saveAs(id: string): Promise<boolean>;
    delete(id: string): Promise<void>;
  };
  decks: {
    get(id: string): Promise<DeckRecord | null>;
    list(conversationId?: string): Promise<DeckRecord[]>;
    save(id: string, deck: unknown): Promise<DeckRecord>;
    exportPptx(id: string): Promise<boolean>;
  };
  permissions: {
    rules(): Promise<PermissionRule[]>;
    addRule(rule: Omit<PermissionRule, 'id' | 'createdAt'>): Promise<PermissionRule>;
    deleteRule(id: string): Promise<void>;
    audit(opts?: { limit?: number; conversationId?: string }): Promise<AuditEntry[]>;
  };
  checkpoints: {
    list(conversationId: string): Promise<CheckpointInfo[]>;
    /** 回滚到该检查点之前的状态（撤销此检查点及其后的所有改动） */
    revert(checkpointId: string): Promise<{ restored: number }>;
    diff(checkpointId: string, path: string): Promise<{ before: string; after: string }>;
    /** 本会话的改动合计：每个文件拿「第一次被改之前的内容」和「现在磁盘上的内容」比。给 runId 时只算那一轮 */
    summary(conversationId: string, runId?: string): Promise<ChangeSummary>;
  };
  git: {
    status(projectId: string): Promise<GitStatus>;
    diff(projectId: string, path: string, staged?: boolean): Promise<{ before: string; after: string }>;
    stage(projectId: string, paths: string[]): Promise<void>;
    unstage(projectId: string, paths: string[]): Promise<void>;
    commit(projectId: string, message: string): Promise<void>;
    branches(projectId: string): Promise<{ current: string; all: string[] }>;
    checkout(projectId: string, branch: string): Promise<void>;
    init(projectId: string): Promise<void>;
  };
  terminal: {
    create(projectId: string | null): Promise<string>;
    write(id: string, data: string): Promise<void>;
    resize(id: string, cols: number, rows: number): Promise<void>;
    kill(id: string): Promise<void>;
  };
  media: {
    /** 已配置服务中可用的图片 / 视频模型 */
    options(kind: 'image' | 'video'): Promise<MediaModelOption[]>;
  };
  mcp: {
    list(): Promise<McpServerRecord[]>;
    upsert(s: Omit<McpServerRecord, 'id' | 'createdAt'> & { id?: string }): Promise<McpServerRecord>;
    delete(id: string): Promise<void>;
    status(): Promise<McpStatus[]>;
    reconnect(id: string): Promise<void>;
  };
  skills: {
    /** 用户级技能与（传入项目时）项目级技能 */
    list(projectId?: string): Promise<SkillSummary[]>;
    /** 在系统文件管理器中打开用户技能目录（不存在则创建） */
    openDir(): Promise<void>;
  };
  updates: {
    /** 立即检查（有新版本会在后台下载），返回检查后的状态 */
    check(): Promise<UpdateStatus>;
    status(): Promise<UpdateStatus>;
    /** 仅在 ready 时生效：退出并安装 */
    install(): Promise<void>;
  };
  usage: {
    /** 时间范围内的用量报表（合计 / 按天 / 按模型 / 按会话） */
    report(q?: UsageQuery): Promise<UsageReport>;
    /** 单个会话的累计用量 */
    conversation(id: string): Promise<UsageTotals>;
    /** 单个会话的逐次请求明细，新的在前 */
    requests(id: string): Promise<UsageRequestRecord[]>;
  };
}

export type CompactResult =
  | { status: 'compacted'; before: number; after: number }
  /** 历史太短，没有可以压缩的部分 */
  | { status: 'nothing' }
  | { status: 'running' }
  | { status: 'error'; message: string };

export interface BranchInfo {
  count: number;
  active: number;
}

export interface SkillSummary {
  name: string;
  description: string;
  dir: string;
  scope: 'user' | 'project';
}

/** 主进程主动推送的事件 */
export interface HuayeEvents {
  'agent:event': AgentEvent & { conversationId: string };
  'conversation:updated': ConversationRecord;
  'files:changed': { projectId: string; paths: string[] };
  'terminal:data': { id: string; data: string };
  'terminal:exit': { id: string; code: number | null };
  'window:state': WindowState;
  'mcp:status': McpStatus[];
  'app:command': { command: string };
  'updates:status': UpdateStatus;
}

export type EventName = keyof HuayeEvents;

export interface HuayeBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on<E extends EventName>(event: E, cb: (payload: HuayeEvents[E]) => void): () => void;
  platform: string;
  /** 窗口是否启用了系统材质（Mica / vibrancy），决定根背景是否透明 */
  material: boolean;
}

/** API 命名空间与方法名，用于在 preload 中生成代理、在 main 中校验注册完整性 */
export const API_SHAPE: { [K in keyof HuayeApi]: Array<keyof HuayeApi[K]> } = {
  system: ['info', 'openExternal', 'showItemInFolder', 'minimize', 'toggleMaximize', 'close', 'setTitleBarTheme', 'notify'],
  settings: ['get', 'update', 'setSecret', 'getKv', 'setKv'],
  providers: ['list', 'upsert', 'delete', 'test', 'testDraft', 'guessProtocol', 'models', 'setModelCapabilities', 'setModelEngine', 'cliStatus', 'setModelLimits', 'catalog', 'addModels', 'addModel', 'deleteModel'],
  conversations: ['list', 'get', 'create', 'update', 'setArchived', 'setUnread', 'delete', 'undoDelete', 'messages', 'exportMarkdown', 'branches', 'compact', 'goal', 'setGoal', 'contextStart', 'setContextStart'],
  chat: ['send', 'unqueue', 'steer', 'stop', 'regenerate', 'editAndResend', 'switchBranch', 'respondApproval', 'activeRuns'],
  projects: ['list', 'add', 'update', 'remove'],
  files: ['list', 'read', 'readPdf', 'write', 'create', 'rename', 'delete', 'reveal', 'open', 'search', 'openLink'],
  assets: ['import', 'get', 'list', 'saveAs', 'delete'],
  decks: ['get', 'list', 'save', 'exportPptx'],
  permissions: ['rules', 'addRule', 'deleteRule', 'audit'],
  checkpoints: ['list', 'revert', 'diff', 'summary'],
  git: ['status', 'diff', 'stage', 'unstage', 'commit', 'branches', 'checkout', 'init'],
  terminal: ['create', 'write', 'resize', 'kill'],
  media: ['options'],
  mcp: ['list', 'upsert', 'delete', 'status', 'reconnect'],
  skills: ['list', 'openDir'],
  updates: ['check', 'status', 'install'],
  usage: ['report', 'conversation', 'requests'],
};
