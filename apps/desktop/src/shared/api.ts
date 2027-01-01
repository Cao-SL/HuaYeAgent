/**
 * 主进程 ↔ 渲染进程的 IPC 契约。
 * 渲染进程通过 window.huaye 调用（preload 生成代理），主进程在 ipc.ts 中按同样结构注册实现。
 * 方法名会被拍平成 `命名空间.方法` 作为 channel。
 */
import type {
  AgentEvent,
  AppSettings,
  ApprovalRequest,
  ApprovalResponse,
  QuestionResponse,
  ComputerAccessAnswer,
  ComputerAccessRequest,
  ComputerApp,
  MemoryInput,
  MemoryRecord,
  LoopChange,
  LoopStartInput,
  LoopState,
  SpeechModelOption,
  SpeechTarget,
  TranscribeRequest,
  TranscribeResult,
  Asset,
  AuditEntry,
  CanonicalMessage,
  CheckpointRecord,
  CompactionConfig,
  ConversationRecord,
  DeckRecord,
  InboundMessage,
  McpServerRecord,
  CliAvailability,
  EngineKind,
  ModelCapabilityOverrides,
  ModelLimitOverrides,
  ModelInfo,
  ModelRecord,
  DocumentPreview,
  PermissionMode,
  ResearchAvailability,
  PermissionRule,
  ProjectRecord,
  ProviderError,
  ProviderRecord,
  Protocol,
  ScheduledRun,
  ScheduledTask,
  ThinkingEffort,
  UsageQuery,
  UsageReport,
  UsageRequestRecord,
  UsageTotals,
} from '@huaye/shared';

/** 远程项目连到哪里：一台 SSH 主机，或本机 WSL 的一个发行版 */
export type RemoteTargetInput = { kind: 'ssh'; host: string; port?: number } | { kind: 'wsl'; distro: string };

/**
 * 远程项目连不上或不能用的原因，界面按它给出不同的提示：
 * auth 没有配好免密登录；host-key 主机指纹没确认过或变了；unreachable 连不上；no-client 本机没有 ssh 或 WSL；
 * no-distro 发行版不存在；missing-commands 远程缺必需的命令；no-folder 文件夹不存在；not-folder 不是文件夹；
 * invalid 填的内容不合规
 */
export type RemoteProblem = 'auth' | 'host-key' | 'unreachable' | 'no-client' | 'no-distro' | 'missing-commands' | 'no-folder' | 'not-folder' | 'invalid' | 'unknown';

export type RemoteAddResult =
  | { ok: true; project: ProjectRecord }
  /** message 是按界面语言写好、可以直接显示的一句话；detail 是 ssh / wsl.exe 的原话或缺少的命令 */
  | { ok: false; problem: RemoteProblem; message: string; detail: string };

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

/** 一个会话最多添加几个额外的文件夹 */
export const EXTRA_DIRS_MAX = 8;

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
  /** 这一轮做深度研究（/research）。text 是问题本身，不带命令 */
  research?: boolean;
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
  /** 项目在远程，链接指的是那边的文件，本机上打不开 */
  | { action: 'remote' }
  /** 不是本地路径（未知协议等） */
  | { action: 'ignored' };

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: Array<{ path: string; index: string; worktree: string }>;
}

/** 独立副本（git worktree）的状态 */
export interface WorktreeStatus {
  exists: boolean;
  dirty: boolean;
  changedFiles: number;
  /** 还没推送的提交数；没有上游分支时，只在这个分支上的提交都算 */
  unpushed: number;
  /** 副本不在任何分支上（分离头指针），且有这么多提交不属于任何分支：删掉副本就找不回来了。没有时不给 */
  detachedCommits?: number;
}

/** 按 .worktreeinclude 复制文件时的上限 */
export const WORKTREE_COPY_LIMITS = { files: 2000, fileMB: 50, totalGB: 1 } as const;

export type WorktreeSkipReason = 'outside' | 'invalid' | 'nestedRepo' | 'notFile' | 'tooLarge' | 'tooMany' | 'overTotal' | 'error';

/** .worktreeinclude 里因为同一个原因没有复制的内容；examples 是其中几个的相对路径或规则 */
export interface WorktreeSkip {
  reason: WorktreeSkipReason;
  count: number;
  examples: string[];
}

export interface CreatedWorktreeProject {
  /** 登记好的项目记录，parentId 指向原项目 */
  project: ProjectRecord;
  /** 按 .worktreeinclude 复制了多少个文件 */
  copied: number;
  skipped: WorktreeSkip[];
}

/** 会话删除或项目移除后没有清理的独立副本，以及原因 */
export interface KeptWorktree {
  path: string;
  /** changes：有没提交的改动；commits：有没合并的提交；busy：里面的会话还在运行；failed：清理时出错 */
  reason: 'changes' | 'commits' | 'busy' | 'failed';
  /** changes 为文件数，commits 为提交数 */
  count?: number;
  /** failed 的具体原因 */
  detail?: string;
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
  /** 正在等批准的请求，只在 chat.activeRuns 里给：后打开的窗口没收到过对应的事件 */
  approvals?: ApprovalRequest[];
  /** 正停下来等用户回答的提问（调用 id），理由同上；侧栏据此显示「等你回应」 */
  asking?: string;
  /** 别的会话送来、还在排队的消息，理由同上 */
  inbound?: InboundMessage[];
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
  /** 可执行文件的位置（解析符号链接之后）；没找到时没有 */
  path?: string;
  installMethod?: CliInstallMethod;
}

/**
 * Claude CLI 是怎么装上的。决定「更新」能不能由应用代劳，以及手动更新该用哪条命令：
 * npm 和官方安装由 `claude update` 处理；Homebrew / WinGet 要走各自的包管理器。
 */
export type CliInstallMethod = 'npm' | 'native' | 'homebrew' | 'winget' | 'unknown';

/** 最新版本的检查结果。unknown：还没查过（或测试环境里没有配置查询地址） */
export type CliLatest =
  | { state: 'unknown' }
  | { state: 'ok'; version: string; checkedAt: number }
  | { state: 'error'; message: string; checkedAt: number };

/** 一次更新的进展。done.changed 为 false 表示本来就是最新 */
export type CliUpdateState =
  | { state: 'idle' }
  | { state: 'running'; startedAt: number }
  | { state: 'done'; from?: string; to?: string; changed: boolean; finishedAt: number }
  | { state: 'failed'; message: string; /** 命令输出的最后几行，给用户排查用 */ output: string; finishedAt: number };

/** 设置页展示 Claude CLI 所需的全部信息 */
export interface CliInfo extends CliStatus {
  latest: CliLatest;
  update: CliUpdateState;
  /** 有会话正在由 CLI 运行。Windows 上运行中的程序文件被锁住，此时更新会失败甚至装坏，所以不让更新 */
  busy: boolean;
  /** 手动更新时在终端执行的命令，按安装方式给出；没安装时是安装命令 */
  manualCommand: string;
}

/** 官方更新日志，更新成功后给用户看 */
export const CLI_CHANGELOG_URL = 'https://code.claude.com/docs/en/changelog';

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

/** 当前项目能不能用 PR 功能；除 ok 外都是界面要说明的前置条件 */
export type PrAvailability = 'ok' | 'no-repo' | 'no-gh' | 'not-logged-in' | 'not-github';

export interface PrCheck {
  name: string;
  state: 'pending' | 'success' | 'failure' | 'skipped' | 'cancelled';
  url?: string;
  /** 本次结果的完成时间；重跑后会变，持续修复据此区分「同一次失败」和「又失败了一次」 */
  completedAt?: string;
}

export interface PrInfo {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  branch: string;
  base: string;
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  autoMerge: boolean;
  checks: PrCheck[];
  /** GitHub 的 mergeStateStatus 原值；刚推送时可能还没算出来 */
  mergeState?: string;
  /** 创建时间（ISO） */
  createdAt?: string;
}

/** availability 为 ok 但没有 pr：当前分支还没有对应的 PR */
export interface PrStatus {
  availability: PrAvailability;
  branch?: string;
  pr?: PrInfo;
  /** 当前分支就是仓库的默认分支，不能从它创建 PR。只在没有打开的 PR 时才查；查不到时不给 */
  onDefaultBranch?: boolean;
}

export interface PrFailedCheck {
  name: string;
  url?: string;
  /** 失败日志的末尾一段；取不到时为空串 */
  log: string;
}

/** nextRunAt 为计划时间；多个任务同时到点时，实际启动会错开最多两分钟。暂停、仅手动时为 null */
export type ScheduledTaskInfo = ScheduledTask & { nextRunAt: number | null; running: boolean };

/** 整体覆盖：没给的 projectId / 模型表示不使用。enabled 不给时，新建为启用，修改则保持不变 */
export type ScheduledTaskInput = Pick<ScheduledTask, 'name' | 'prompt' | 'projectId' | 'providerId' | 'model' | 'mode' | 'schedule'> & {
  id?: string;
  enabled?: boolean;
};

/** 旁聊的一次提问。history 是这次旁聊里之前的问答（不落库，由界面保存） */
export interface SideAskInput {
  requestId: string;
  conversationId: string;
  question: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
}

/** 一次旁聊提问最多带几条之前的问答 */
export const SIDE_HISTORY_LIMIT = 20;
export const SIDE_QUESTION_MAX_CHARS = 8000;
/** 带回去的单条问答的长度上限；界面按它截断，主进程按它校验 */
export const SIDE_HISTORY_MAX_CHARS = 40_000;

/** AI 放到后台运行的命令。只在应用运行期间存在 */
export interface BackgroundTaskInfo {
  /** 会话内唯一，如 bg_1 */
  id: string;
  conversationId: string;
  command: string;
  description?: string;
  status: 'running' | 'exited' | 'failed' | 'killed' | 'timed-out';
  /** 结束后才有；null 表示被终止，没有退出码 */
  exitCode?: number | null;
  startedAt: number;
  endedAt?: number;
  /** 最近的输出（末尾约 4000 字符），面板展示用 */
  tail: string;
}

/** 内置浏览器当前页面；url 为空串表示还没打开过页面 */
export interface BrowserState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** 页面打不开的原因 */
  error?: string;
}

/** .claude/launch.json 里配置的一个开发服务器 */
export interface DevServerInfo {
  name: string;
  status: 'stopped' | 'starting' | 'running' | 'failed';
  port?: number;
  url?: string;
  error?: string;
  /** 启动时运行的命令；服务由别处启动、这里只连接时没有 */
  command?: string;
}

export interface HuayeApi {
  system: {
    info(): Promise<{ platform: string; version: string; dataDir: string; dockerAvailable: boolean; shell: string }>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    setTitleBarTheme(theme: 'light' | 'dark'): Promise<void>;
    /** 录制新快捷键期间让原生菜单别处理按键：macOS 上菜单的加速键先于页面收到，不关掉就录不到已经绑在菜单上的组合 */
    ignoreMenuShortcuts(ignore: boolean): Promise<void>;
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
    /**
     * 给会话添加一个额外的文件夹（见 ConversationRecord.extraDirs），下一轮生效；路径不合规时抛错并说明原因。
     * 不传路径则弹出选择文件夹的对话框，用户取消返回 null
     */
    addDir(id: string, dir?: string): Promise<ConversationRecord | null>;
    removeDir(id: string, dir: string): Promise<ConversationRecord>;
    /** 返回撤销令牌 */
    delete(id: string): Promise<string>;
    undoDelete(token: string): Promise<ConversationRecord | null>;
    /**
     * 撤销提示消失后调用：之后不能再撤销，会话独占的独立副本这时才清理。
     * 副本里有没提交或没合并的内容（或清理失败）时保留，返回保留的副本；没有要告诉用户的返回 null
     */
    finalizeDelete(token: string): Promise<KeptWorktree | null>;
    /**
     * 收尾撤销提示已经不在了的删除：提示所在的窗口关掉了，或者应用上次在提示还在时就退出了。
     * fresh：发起的窗口刚加载完，它之前页面上的提示也不在了。返回保留的副本
     */
    finishDeletes(fresh: boolean): Promise<KeptWorktree[]>;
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
    /** 回答 AI 用提问卡提出的问题；提问已经作废（运行停了）时返回 false */
    answerQuestion(resp: QuestionResponse): Promise<boolean>;
    activeRuns(): Promise<RunState[]>;
    /** 用户最可能发的下一条消息，显示在空输入框里；没有合适的、关闭了设置或请求失败时为 null */
    suggestNext(conversationId: string): Promise<string | null>;
  };
  /** 旁聊：基于会话内容问一句，不写入会话、不调用工具，主会话运行中也能用 */
  side: {
    /** 回答通过 side:event 流式返回 */
    ask(input: SideAskInput): Promise<void>;
    cancel(requestId: string): Promise<void>;
  };
  projects: {
    list(): Promise<ProjectRecord[]>;
    /** 不传路径则弹出选择文件夹对话框 */
    add(path?: string): Promise<ProjectRecord | null>;
    update(id: string, patch: Partial<ProjectRecord>): Promise<ProjectRecord>;
    /** 从列表移除，项目文件不动；它的独立副本按 conversations.finalizeDelete 同样的规则清理，返回保留下来的 */
    remove(id: string): Promise<KeptWorktree[]>;
    /**
     * 只选择文件夹，不登记为项目；取消返回 null。给还没创建会话的草稿添加额外的文件夹用：
     * 带上 extraFor 时按同样的规则检查，不合规抛错，不必等到发送才知道
     */
    pickDir(extraFor?: { projectId: string; dirs: string[] }): Promise<string | null>;
  };
  remote: {
    /** 本机装了哪些 WSL 发行版；不是 Windows、或没装 WSL 时是空数组 */
    wslDistros(): Promise<string[]>;
    /**
     * 连到远程并确认文件夹存在，成功才登记为项目（已经添加过的返回原来那个）。
     * path 是远程的绝对路径，可以用 ~ 开头。连不上、文件夹不对时不抛错，返回原因
     */
    addProject(input: RemoteTargetInput & { path: string }): Promise<RemoteAddResult>;
  };
  files: {
    list(projectId: string, dir: string): Promise<FileNode[]>;
    read(projectId: string, path: string): Promise<{ content: string; binary: boolean; size: number }>;
    /** 一次待批准的写入将要覆盖的文件现在的内容；文件可以在项目之外。文件还不存在（要新建）时返回 null */
    readForApproval(conversationId: string, requestId: string): Promise<{ content: string; binary: boolean; size: number } | null>;
    /** PDF 原始字节，交给渲染进程的 pdf.js；只接受项目内 .pdf */
    readPdf(projectId: string, path: string): Promise<Uint8Array>;
    /** Word / Excel 文件的只读预览；只接受项目内的 .docx / .xlsx。文件损坏、加密或太大时抛出带说明的错误 */
    previewDocument(projectId: string, path: string): Promise<DocumentPreview>;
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
  speech: {
    /** 现在会用哪个服务转写；没有可用的（只有 Anthropic 协议的服务商等）返回 null */
    target(): Promise<SpeechTarget | null>;
    /** 已配置服务中可用的转写模型，供设置页选择 */
    options(): Promise<SpeechModelOption[]>;
    /** 把一段录音转成文字。被 cancel 时以错误结束 */
    transcribe(req: TranscribeRequest): Promise<TranscribeResult>;
    /** 取消还没返回的那一次；已经结束或不存在时什么也不做 */
    cancel(id: string): Promise<void>;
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
  /** 插件：一个文件夹里的技能、斜杠命令、MCP 服务，一次装上（M7-15） */
  plugins: {
    list(): Promise<PluginInfo[]>;
    /**
     * 让用户选一个文件夹，读出里面有什么，不安装。用户取消返回 null；
     * 文件夹不能当插件装时返回 { problem }（detail 是补充说明，如清单里哪一项不对）。
     */
    choose(): Promise<PluginPreview | { problem: PluginProblem; detail?: string } | null>;
    /** 安装 choose 返回过的那个文件夹（source 原样传回）。同名的已装插件会被替换。失败时抛错 */
    install(source: string): Promise<PluginInfo>;
    setEnabled(name: string, enabled: boolean): Promise<PluginInfo>;
    /** 卸载，返回撤销用的凭据 */
    uninstall(name: string): Promise<string>;
    /** 撤销卸载；已经撤不回来了返回 null */
    undoUninstall(token: string): Promise<PluginInfo | null>;
    /** 启用的插件提供的斜杠命令 */
    commands(): Promise<PluginCommand[]>;
    /** 把一条插件命令展开成要发给模型的文字（参数填进正文）；没有这条命令返回 null */
    expand(name: string, args: string): Promise<string | null>;
    /** 在系统文件管理器里打开插件目录 */
    openDir(): Promise<void>;
  };
  memory: {
    /** 全部记忆：全局的和各项目的，最近修改的在前 */
    list(): Promise<MemoryRecord[]>;
    /** 新建（不带 id）或修改（带 id）；用户在设置里写的记为 source: 'user' */
    save(input: MemoryInput): Promise<MemoryRecord>;
    delete(id: string): Promise<void>;
    /** 撤销删除：把刚删掉的那条原样放回去 */
    restore(record: MemoryRecord): Promise<void>;
  };
  /** 电脑操作（ADR 0005）：授权只在一个会话里有效，存在主进程的内存里 */
  computer: {
    /** 这台电脑上能不能用（现在只有 Windows） */
    supported(): Promise<boolean>;
    /** 这个会话里正在等用户决定的授权申请 */
    pending(conversationId: string): Promise<ComputerAccessRequest | null>;
    /** 用户的决定；申请已经不在了（运行被停止、点了两次）返回 false */
    answer(answer: ComputerAccessAnswer): Promise<boolean>;
    /** 这个会话已经授权的程序 */
    grants(conversationId: string): Promise<ComputerApp[]>;
    /** 撤回一个程序的授权 */
    revoke(conversationId: string, appId: string): Promise<void>;
  };
  research: {
    /** 用这个模型现在能不能做深度研究：要配置了搜索服务，模型要能用工具 */
    availability(providerId: string, model: string): Promise<ResearchAvailability>;
  };
  loops: {
    /** 所有会话里正在进行的循环 */
    list(): Promise<LoopState[]>;
    /** 开启循环并立刻发起第一轮（会话正忙时等它空闲）。这个会话已有循环时替换它 */
    start(input: LoopStartInput): Promise<LoopState>;
    /** 用户停止；没有循环时什么也不做 */
    stop(conversationId: string): Promise<void>;
    /** 不等到点，现在就发起下一轮；会话正忙或没有循环时返回 null */
    runNow(conversationId: string): Promise<LoopState | null>;
  };
  cli: {
    /** refresh 为 true 时重新检测本机的 CLI（不联网） */
    info(refresh?: boolean): Promise<CliInfo>;
    /** 查最新版本号。默认 6 小时内不重复查；force 为 true 时立即查。查不到不抛错，结果在 latest 里 */
    checkLatest(force?: boolean): Promise<CliInfo>;
    /** 执行更新，结束（成功或失败）后返回；不能更新时（忙、安装方式不支持、已在更新）直接返回当前信息 */
    update(): Promise<CliInfo>;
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
  /** 当前分支的 GitHub PR，通过本机的 gh 命令访问。失败原因可能是 shared/pr.ts 里的固定代码 */
  pr: {
    status(projectId: string): Promise<PrStatus>;
    /** 不给标题 / 正文时由提交记录生成；分支没有上游时会先推送 */
    create(projectId: string, opts?: { title?: string; body?: string; draft?: boolean }): Promise<PrStatus>;
    /** 默认 squash。number 用来保证合并的就是界面上确认过的那个 PR（期间可能切换了分支） */
    merge(projectId: string, opts?: { auto?: boolean; method?: 'merge' | 'squash' | 'rebase'; number?: number }): Promise<PrStatus>;
    failedLogs(projectId: string): Promise<PrFailedCheck[]>;
    /** 持续修复：开着时，这个会话所在分支的检查一旦失败就自动把失败信息发给 AI */
    autoFix(conversationId: string): Promise<boolean>;
    setAutoFix(conversationId: string, enabled: boolean): Promise<boolean>;
  };
  worktrees: {
    /** 在项目里新建独立副本并登记为项目 */
    create(projectId: string, name?: string): Promise<CreatedWorktreeProject>;
    status(projectId: string): Promise<WorktreeStatus>;
    /** 删除副本和它的项目记录；有未提交改动且 force 不为 true 时抛错 */
    remove(projectId: string, force?: boolean): Promise<void>;
  };
  /** 本地定时任务：只在应用开着时运行 */
  scheduled: {
    list(): Promise<ScheduledTaskInfo[]>;
    /** 新建或修改；id 为空表示新建 */
    upsert(input: ScheduledTaskInput): Promise<ScheduledTaskInfo>;
    /** 运行历史一起删除，产生的会话保留 */
    delete(id: string): Promise<void>;
    setEnabled(id: string, enabled: boolean): Promise<ScheduledTaskInfo>;
    /** 立即运行；返回这次运行的记录（可能是 skipped） */
    runNow(id: string): Promise<ScheduledRun>;
    /** 最近的运行历史，新的在前 */
    runs(id: string): Promise<ScheduledRun[]>;
  };
  /** 会话的后台命令 */
  tasks: {
    list(conversationId: string): Promise<BackgroundTaskInfo[]>;
    /** 保留着的全部输出 */
    output(conversationId: string, id: string): Promise<string>;
    /** 停止并等它真正结束；已经结束的不受影响 */
    kill(conversationId: string, id: string): Promise<void>;
  };
  window: {
    /** 在新窗口显示一个会话；已经有窗口显示着它时把那个窗口提到前面 */
    openConversation(conversationId: string): Promise<void>;
  };
  /** 内置浏览器：每个窗口一个，网页画面由主进程贴在窗口上，界面只负责告诉它位置 */
  browser: {
    state(): Promise<BrowserState>;
    navigate(url: string): Promise<void>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    stop(): Promise<void>;
    /** 面板占位元素在窗口里的位置（CSS 像素）；null 表示面板不可见 */
    setBounds(rect: { x: number; y: number; width: number; height: number } | null): Promise<void>;
    /** 在系统浏览器打开当前地址 */
    openExternal(): Promise<void>;
  };
  devServers: {
    list(projectId: string): Promise<{ servers: DevServerInfo[]; autoVerify: boolean; configError?: string; hasConfig: boolean }>;
    start(projectId: string, name: string): Promise<DevServerInfo>;
    stop(projectId: string, name: string): Promise<void>;
    logs(projectId: string, name: string, tail?: number): Promise<string>;
    /** 用户在面板里开关自动验证（按项目记在 kv 里，覆盖 launch.json 的默认值） */
    setAutoVerify(projectId: string, enabled: boolean): Promise<void>;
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
  scope: 'user' | 'project' | 'plugin';
  /** scope 为 plugin 时：来自哪个插件 */
  plugin?: string;
}

/** 插件带的一个 MCP 服务。只给人看：安装之前要让用户看清它会运行什么 */
export interface PluginMcpServer {
  /** 连接的编号，和 mcp.status() / 'mcp:status' 里的 id 对应：plugin:<插件>:<服务> */
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  /** stdio：要运行的命令和参数（${CLAUDE_PLUGIN_ROOT} 保持原样，不展开） */
  command?: string;
  args?: string[];
  /** 它要设置的环境变量的名字（不带值） */
  envKeys?: string[];
  url?: string;
}

/** 一个插件里有什么 */
export interface PluginContents {
  /** 清单里的名字，也是插件的身份：小写字母、数字、连字符 */
  name: string;
  version?: string;
  description: string;
  author?: string;
  skills: Array<{ name: string; description: string }>;
  commands: Array<{ name: string; description: string; argumentHint?: string }>;
  mcpServers: PluginMcpServer[];
  /** 包里有、但这个应用不支持的部分（会被忽略）：'agents' | 'hooks' | 'output-styles' | 'lsp' 等目录或清单字段的名字 */
  unsupported: string[];
}

/** 选了文件夹、还没安装 */
export interface PluginPreview extends PluginContents {
  /** 选中的文件夹；安装时原样传回 */
  source: string;
  /** 已经装着同名的插件：安装会替换它 */
  replaces?: { version?: string };
}

export interface PluginInfo extends PluginContents {
  enabled: boolean;
  installedAt: number;
  /** 装到了哪个目录 */
  dir: string;
}

/** 插件提供的一条斜杠命令 */
export interface PluginCommand {
  /** 完整的命令名，不带斜杠：<插件>:<命令> */
  name: string;
  plugin: string;
  description: string;
  argumentHint?: string;
}

/** 选的文件夹不能当插件装时的原因 */
export type PluginProblem = 'no-manifest' | 'bad-manifest' | 'bad-name' | 'too-large' | 'too-many-files' | 'unreadable';

/** 主进程主动推送的事件 */
export interface HuayeEvents {
  'agent:event': AgentEvent & { conversationId: string };
  /** 运行被停止或出错，别的会话送来的排队消息退回输入框；只发给一个窗口 */
  'queue:returned': { conversationId: string; items: InboundMessage[] };
  'conversation:updated': ConversationRecord;
  'conversation:deleted': { id: string };
  /** 有窗口带着删除会话的撤销提示关掉了，剩下的窗口要调用 conversations.finishDeletes 收尾 */
  'conversation:undo-lost': null;
  /**
   * 别的窗口改了会话记录之外的内容，正打开着它的窗口要重新拉取；发起修改的窗口自己不会收到。
   * messages：换了回复分支；session：会话目标或 /clear 的起点
   */
  'conversation:state-changed': { id: string; part: 'messages' | 'session' };
  /** 项目增删改（含独立副本）；内容要重新拉取 */
  'projects:changed': null;
  /** 别的窗口改了设置；发起修改的窗口自己不会收到 */
  'settings:changed': AppSettings;
  /** 别的窗口增删改了服务商或模型，列表要重新拉取；发起修改的窗口自己不会收到 */
  'providers:changed': null;
  /** CLI 的检测结果、最新版本、更新进展或忙闲变了；发给所有窗口 */
  'cli:changed': CliInfo;
  'files:changed': { projectId: string; paths: string[] };
  'terminal:data': { id: string; data: string };
  'terminal:exit': { id: string; code: number | null };
  'window:state': WindowState;
  'mcp:status': McpStatus[];
  /** 插件装了、卸了、启停了：插件列表、技能列表、斜杠命令都要重新读 */
  'plugins:changed': null;
  'app:command': { command: string };
  'updates:status': UpdateStatus;
  'scheduled:changed': null;
  /** 某个会话的循环开始、进入下一轮、改了下次时间或结束 */
  'loops:changed': LoopChange;
  /** 记忆增删改了（AI 存的，或任何窗口里改的）；列表要重新拉取 */
  'memory:changed': null;
  /** 这个会话的电脑操作授权变了：有新的申请在等、申请有了结果、授权被撤回 */
  'computer:changed': { conversationId: string };
  'browser:state': BrowserState;
  /** AI 打开了网页，把浏览器面板显示出来 */
  'browser:reveal': { conversationId: string };
  'browser:notice': { kind: 'download-blocked'; name: string };
  /** 焦点在网页里时按了 Ctrl+L */
  'browser:focus-address': null;
  'devserver:changed': { projectId: string };
  /** 有后台命令开始或结束；输出增长不通知 */
  'tasks:changed': { conversationId: string };
  /** 持续修复多次修不好，主进程把这些会话的开关关掉了 */
  'pr:autofix-stopped': { conversationIds: string[] };
  /** 别的窗口手动切换了持续修复；发起修改的窗口自己不会收到 */
  'pr:autofix-changed': { conversationId: string; enabled: boolean };
  'side:event':
    | { requestId: string; type: 'delta'; text: string }
    | { requestId: string; type: 'done' }
    | { requestId: string; type: 'error'; message: string };
}

export type EventName = keyof HuayeEvents;

export interface HuayeBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on<E extends EventName>(event: E, cb: (payload: HuayeEvents[E]) => void): () => void;
  platform: string;
  /** 窗口是否启用了系统材质（Mica / vibrancy），决定根背景是否透明 */
  material: boolean;
  /** 这台机器上 backdrop-filter 不生效（没有 GPU 合成），浮层要用接近不透明的底色 */
  noBlur: boolean;
}

/** API 命名空间与方法名，用于在 preload 中生成代理、在 main 中校验注册完整性 */
export const API_SHAPE: { [K in keyof HuayeApi]: Array<keyof HuayeApi[K]> } = {
  system: ['info', 'openExternal', 'showItemInFolder', 'minimize', 'toggleMaximize', 'close', 'setTitleBarTheme', 'ignoreMenuShortcuts', 'notify'],
  settings: ['get', 'update', 'setSecret', 'getKv', 'setKv'],
  providers: ['list', 'upsert', 'delete', 'test', 'testDraft', 'guessProtocol', 'models', 'setModelCapabilities', 'setModelEngine', 'cliStatus', 'setModelLimits', 'catalog', 'addModels', 'addModel', 'deleteModel'],
  conversations: ['list', 'get', 'create', 'update', 'setArchived', 'setUnread', 'addDir', 'removeDir', 'delete', 'undoDelete', 'finalizeDelete', 'finishDeletes', 'messages', 'exportMarkdown', 'branches', 'compact', 'goal', 'setGoal', 'contextStart', 'setContextStart'],
  chat: ['send', 'unqueue', 'steer', 'stop', 'regenerate', 'editAndResend', 'switchBranch', 'respondApproval', 'answerQuestion', 'activeRuns', 'suggestNext'],
  side: ['ask', 'cancel'],
  projects: ['list', 'add', 'update', 'remove', 'pickDir'],
  remote: ['wslDistros', 'addProject'],
  files: ['list', 'read', 'readForApproval', 'readPdf', 'previewDocument', 'write', 'create', 'rename', 'delete', 'reveal', 'open', 'search', 'openLink'],
  assets: ['import', 'get', 'list', 'saveAs', 'delete'],
  decks: ['get', 'list', 'save', 'exportPptx'],
  permissions: ['rules', 'addRule', 'deleteRule', 'audit'],
  checkpoints: ['list', 'revert', 'diff', 'summary'],
  git: ['status', 'diff', 'stage', 'unstage', 'commit', 'branches', 'checkout', 'init'],
  terminal: ['create', 'write', 'resize', 'kill'],
  media: ['options'],
  mcp: ['list', 'upsert', 'delete', 'status', 'reconnect'],
  skills: ['list', 'openDir'],
  plugins: ['list', 'choose', 'install', 'setEnabled', 'uninstall', 'undoUninstall', 'commands', 'expand', 'openDir'],
  memory: ['list', 'save', 'delete', 'restore'],
  computer: ['supported', 'pending', 'answer', 'grants', 'revoke'],
  cli: ['info', 'checkLatest', 'update'],
  updates: ['check', 'status', 'install'],
  usage: ['report', 'conversation', 'requests'],
  pr: ['status', 'create', 'merge', 'failedLogs', 'autoFix', 'setAutoFix'],
  worktrees: ['create', 'status', 'remove'],
  scheduled: ['list', 'upsert', 'delete', 'setEnabled', 'runNow', 'runs'],
  loops: ['list', 'start', 'stop', 'runNow'],
  research: ['availability'],
  speech: ['target', 'options', 'transcribe', 'cancel'],
  tasks: ['list', 'output', 'kill'],
  window: ['openConversation'],
  browser: ['state', 'navigate', 'back', 'forward', 'reload', 'stop', 'setBounds', 'openExternal'],
  devServers: ['list', 'start', 'stop', 'logs', 'setAutoVerify'],
};
