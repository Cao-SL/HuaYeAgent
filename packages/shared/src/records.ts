import { COMPACT_RATIO_DEFAULT, type CompactionConfig } from './compaction';
import type { EngineKind } from './engine';
import type { HookRule } from './hooks';
import type { LocalizedText } from './localized';
import type { ModelLimitOverrides } from './model-limits';
import type { Usage } from './messages';
import type { ModelCapabilityOverrides, ModelInfo, ModelPricing, Protocol, ThinkingEffort } from './models';
import type { PermissionMode, Verdict } from './permissions';
import type { SandboxLevel } from './runtime';

/** 发往渲染进程的服务商信息：不含明文 key。 */
export interface ProviderRecord {
  id: string;
  name: string;
  protocol: Protocol;
  baseURL?: string;
  openaiApi?: 'chat' | 'responses';
  extraHeaders?: Record<string, string>;
  enabled: boolean;
  hasKey: boolean;
  /** key 末 4 位，便于辨认 */
  keyHint?: string;
  sort: number;
  createdAt: number;
}

/** capabilities 为生效值（自动识别结果叠加 capabilityOverrides）。列表里的模型就是可用模型，不再有单独的启用状态。 */
export interface ModelRecord extends ModelInfo {
  sort: number;
  /** 用户手动修正过的能力；没有修正时不存在 */
  capabilityOverrides?: ModelCapabilityOverrides;
  /** 用户手动修正过的上下文 / 最大输出；contextWindow、maxOutputTokens 已是叠加后的生效值 */
  limitOverrides?: ModelLimitOverrides;
  /** 未叠加修正的自动值，界面用作「自动（…）」提示；旧调用方构造的记录可能没有 */
  autoLimits?: { contextWindow: number; maxOutputTokens: number };
  /** 用户手动选择的引擎；没有则跟随默认（见 defaultEngine） */
  engine?: EngineKind;
}

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  mode: PermissionMode;
  sandbox: SandboxLevel;
  network: boolean;
  providerId?: string;
  model?: string;
  createdAt: number;
  lastOpenedAt: number;
  /** 独立副本所属的项目；有值表示这条记录是一个 git worktree */
  parentId?: string;
  /** 独立副本所在的分支 */
  branch?: string;
}

export interface ConversationRecord {
  id: string;
  title: string;
  projectId?: string;
  providerId?: string;
  model?: string;
  mode: PermissionMode;
  systemPrompt?: string;
  /** 主文件夹之外，这个会话还可以读写的文件夹（绝对路径） */
  extraDirs?: string[];
  /** 覆盖全局的压缩设置；没有则完全跟随全局 */
  compaction?: CompactionConfig;
  pinned: boolean;
  /** 归档时间（毫秒）；没有表示未归档。归档只是从侧栏收起，不删除任何内容 */
  archivedAt?: number;
  /** 有回复在用户没看着的时候完成，还没被打开过 */
  unread: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DeckRecord {
  id: string;
  conversationId?: string;
  title: string;
  /** Deck DSL JSON（@huaye/pptx 定义） */
  deck: unknown;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuditEntry {
  id: number;
  ts: number;
  conversationId?: string;
  runId?: string;
  tool: string;
  kind: string;
  summary: string;
  /** 旧版本写入的记录没有结构化引用，界面退回 summary / reason 原文 */
  summaryRef?: LocalizedText;
  verdict: Verdict;
  reason: string;
  reasonRef?: LocalizedText;
  outcome?: 'ok' | 'error' | 'denied' | 'cancelled';
  detail?: unknown;
}

export interface CheckpointFile {
  /** 绝对路径 */
  path: string;
  /** 修改前内容的 blob 哈希；null 表示修改前文件不存在 */
  blob: string | null;
}

export interface CheckpointRecord {
  id: string;
  conversationId: string;
  runId: string;
  messageId?: string;
  projectRoot: string;
  files: CheckpointFile[];
  createdAt: number;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled: boolean;
  createdAt: number;
}

export type ThemeSetting = 'system' | 'light' | 'dark';
export type AccentSetting = 'indigo' | 'blue' | 'teal' | 'green' | 'orange' | 'rose';

export interface AppSettings {
  theme: ThemeSetting;
  accent: AccentSetting;
  language: 'zh-CN' | 'en-US';
  defaultProviderId?: string;
  defaultModel?: string;
  defaultMode: PermissionMode;
  /** 生成标题使用的模型（为空则用当前模型） */
  titleModel?: string;
  /** 自动模式下审核操作用的服务商和模型；两项都为空时用当前对话的模型 */
  reviewProviderId?: string;
  reviewModel?: string;
  imageProviderId?: string;
  imageModel?: string;
  videoProviderId?: string;
  videoModel?: string;
  /** 语音输入用哪个服务商和模型转写；没选时自动用第一个可用的 */
  speechProviderId?: string;
  speechModel?: string;
  /** 钩子：见 hooks.ts。只存在应用自己的数据里，不读项目里的文件 */
  hooks?: HookRule[];
  sendOnEnter: boolean;
  onboarded: boolean;
  thinkingEnabled: boolean;
  /** 开启思考时的强度 */
  thinkingEffort: ThinkingEffort;
  /** 网页搜索服务（M6） */
  searchProvider?: 'none' | 'tavily' | 'brave' | 'bing';
  searchApiKeySet?: boolean;
  notifications: boolean;
  /** 有任务在运行时不让电脑自动睡眠（M7-17） */
  keepAwake: boolean;
  /** 对所有会话生效的自定义指示（放在静态 system 中） */
  globalInstructions?: string;
  /** 自动压缩触发比例（占上下文窗口），见 resolveCompactionTrigger */
  compactRatio: number;
  /** 自动压缩的绝对上限（tokens），不填表示只看比例 */
  compactMaxTokens?: number;
  /** 单轮最多请求模型几次（每批工具调用算一次），不填用 MAX_STEPS_DEFAULT */
  maxSteps?: number;
  /** 独立副本（git worktree）的分支名前缀，可以为空 */
  worktreeBranchPrefix: string;
  /** 每轮结束后在空输入框里给出建议的下一步；会额外发起一次很小的请求 */
  inputSuggestions: boolean;
  /** 记忆：跨会话带上已存的笔记，并允许 AI 存新的。关掉后两样都停，已存的不删 */
  memoryEnabled: boolean;
  /** 电脑操作：AI 可以申请查看本机上别的程序的窗口（ADR 0005）。默认关；关着时这组工具不提供给模型 */
  computerUse: boolean;
  /** 用户改过的快捷键：命令 → 组合，空串表示不要快捷键；没写的用默认（见 keybindings.ts） */
  keybindings?: Record<string, string>;
}

/** 单轮最大步数：默认值与设置里可选的档位。编程任务一次只调一个工具很常见，50 步不够用 */
export const MAX_STEPS_DEFAULT = 100;
export const MAX_STEPS_OPTIONS = [30, 50, 100, 200, 500] as const;

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  accent: 'indigo',
  language: 'zh-CN',
  defaultMode: 'auto',
  sendOnEnter: true,
  onboarded: false,
  thinkingEnabled: false,
  thinkingEffort: 'medium',
  searchProvider: 'none',
  notifications: true,
  keepAwake: true,
  compactRatio: COMPACT_RATIO_DEFAULT,
  worktreeBranchPrefix: 'huaye/',
  inputSuggestions: true,
  memoryEnabled: true,
  computerUse: false,
};

/**
 * 一段时间 / 一个分组内的用量合计。口径同 Usage：inputTokens 不含缓存读写，
 * 总输入 = inputTokens + cacheReadTokens + cacheWriteTokens。一条带 usage 的助手消息算一次请求。
 */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  requests: number;
  /** 按公开价估算的费用；这一组里没有一个请求的模型有价格时没有这一项（不是 0） */
  cost?: UsageCost;
}

/** 估算的费用。按官方公开价算，第三方服务的实际收费可能不同 */
export interface UsageCost {
  /** 美元 */
  usd: number;
  /** 这一组里有的请求所用的模型没有价格，金额只是有价格的那一部分 */
  partial: boolean;
}

/**
 * 一次模型请求是为了什么。chat 是产生了助手消息的请求（主对话的每一步）；
 * 其余的不产生消息，单独记在用量流水里（M7-18）。
 */
export const USAGE_KINDS = ['chat', 'subagent', 'title', 'review', 'compact', 'quick'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/**
 * 一条没有挂在助手消息上的用量。
 * kind 为 chat 的是主对话自己的零头：CLI 引擎的附带请求、被打断而没留下消息的回复。
 */
export interface ExtraUsageInput {
  conversationId: string;
  kind: UsageKind;
  providerId?: string;
  model: string;
  usage: Usage;
  /** 这条记录合计了几次请求，默认 1（CLI 自带的子代理一轮只报一个合计） */
  requests?: number;
  /** 毫秒时间戳，默认现在 */
  at?: number;
}

/** 查某个服务商的某个模型的价格；没有价格返回 undefined。providerId 可能已经不存在 */
export type PriceLookup = (providerId: string | undefined, model: string) => Required<ModelPricing> | undefined;

/** 一次请求（或一组请求的合计）按给定价格是多少美元 */
export function usageCostUsd(u: Pick<Usage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>, p: Required<ModelPricing>): number {
  return (u.inputTokens * p.input + u.outputTokens * p.output + (u.cacheReadTokens ?? 0) * p.cacheRead + (u.cacheWriteTokens ?? 0) * p.cacheWrite) / 1_000_000;
}

export interface UsageQuery {
  /** 毫秒时间戳，含 */
  since?: number;
  /** 毫秒时间戳，不含 */
  until?: number;
  /** 按天分组用的本地时区偏移（分钟，东八区为 480）；由界面传入，结果不依赖主进程时区 */
  tzOffsetMinutes?: number;
}

export interface UsageReport {
  totals: UsageTotals;
  /** day 为本地日期 YYYY-MM-DD，升序；没有请求的日子不出现 */
  byDay: Array<UsageTotals & { day: string }>;
  /** 按总 token 降序 */
  byModel: Array<UsageTotals & { model: string }>;
  /** 按总 token 降序，最多 USAGE_REPORT_CONVERSATION_LIMIT 个 */
  byConversation: Array<UsageTotals & { conversationId: string; title: string; lastAt: number }>;
  /** 按用途，顺序同 USAGE_KINDS；没有请求的用途不出现 */
  byKind: Array<UsageTotals & { kind: UsageKind }>;
}

export const USAGE_REPORT_CONVERSATION_LIMIT = 50;

/** 一次请求的明细 */
export interface UsageRequestRecord {
  /** 助手消息的 ID，或流水记录的 ID */
  id: string;
  kind: UsageKind;
  createdAt: number;
  model: string;
  /** 估算的费用（美元）；模型没有价格时没有 */
  costUsd?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}
