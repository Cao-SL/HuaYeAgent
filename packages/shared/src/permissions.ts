import type { LocalizedText } from './localized';

/**
 * smart（界面上叫「自动」）：规则部分和 auto（界面上叫「接受编辑」）完全一样，
 * 区别只在规则给出「询问」之后——先交给模型判断器，它放行就做、拦下就不做、判断不了才问用户。
 * auto 这个名字早先已经用掉了，改名要迁移存量数据，所以新模式另起一个内部名
 */
export type PermissionMode = 'plan' | 'ask' | 'auto' | 'smart' | 'full';

/** 一轮里判断器连续拦下这么多次，余下的「询问」改为直接问用户：多半是 AI 在换着写法硬闯，或者判断器误会了任务 */
export const REVIEW_MAX_CONSECUTIVE_BLOCKS = 3;
/** 一轮里累计拦下这么多次，同样改为问用户 */
export const REVIEW_MAX_BLOCKS_PER_RUN = 20;

export const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; description: string }> = [
  { id: 'plan', label: '只读', description: '只能读取和调研，不修改文件、不执行命令' },
  { id: 'ask', label: '请求', description: '修改文件、执行命令前都会询问' },
  { id: 'auto', label: '接受编辑', description: '自动修改工作区文件和执行安全命令，其余询问' },
  { id: 'smart', label: '自动', description: '自动修改工作区文件和执行安全命令，其余由 AI 判断：安全的直接做，有风险的拦下' },
  { id: 'full', label: '完全', description: '全部自动执行（仍受安全黑名单约束）' },
];

/** 工具的权限分类 */
export type ToolKind = 'read' | 'write' | 'execute' | 'network' | 'generate' | 'meta';

/** 一次工具调用对外部世界的影响描述，由工具根据入参生成。 */
export interface ActionDescriptor {
  tool: string;
  kind: ToolKind;
  /** 给人看的一句话，如「编辑 src/app.ts」；始终是中文，写入审计库，也会出现在发给模型的文字里 */
  summary: string;
  /** summary 的结构化版本，界面据此按当前语言渲染；缺省时（如第三方工具）界面退回 summary */
  summaryRef?: LocalizedText;
  /** 涉及的绝对路径 */
  paths?: string[];
  /** shell 命令原文 */
  command?: string;
  /** 网络目标主机 */
  hosts?: string[];
}

export type Verdict = 'allow' | 'deny' | 'ask';

export interface Decision {
  verdict: Verdict;
  /** 中文原因：写入审计库，拒绝时反馈给模型 */
  reason: string;
  /** reason 的结构化版本，供界面按当前语言渲染 */
  reasonRef?: LocalizedText;
  ruleId?: string;
}

export type RuleScope = 'global' | 'project' | 'session';

/**
 * 规则模式语法：`Tool(pattern)`，例：
 *  - `Shell(git status*)`  命令前缀/通配
 *  - `Write(src/**)`       相对项目根的 glob
 *  - `Read(*)`             所有读取
 *  - `Network(api.github.com)`
 *  - `Tool(mcp__github__*)` 按工具名
 */
export interface PermissionRule {
  id: string;
  effect: 'allow' | 'deny';
  pattern: string;
  scope: RuleScope;
  /** scope=project 时的项目 ID；scope=session 时的会话 ID */
  scopeId?: string;
  createdAt: number;
}

export interface PermissionContext {
  mode: PermissionMode;
  projectRoot: string | null;
  /** 允许写入的额外根目录（如数据目录中的产物目录） */
  extraWritableRoots?: string[];
  /** 已按作用域筛选好的、对本次运行生效的规则 */
  rules: PermissionRule[];
}

export interface PermissionChecker {
  check(action: ActionDescriptor, ctx: PermissionContext): Decision;
}

export type ApprovalChoice = 'allow_once' | 'allow_session' | 'allow_always' | 'deny';

export interface ApprovalRequest {
  id: string;
  runId: string;
  conversationId: string;
  callId: string;
  action: ActionDescriptor;
  reason: string;
  reasonRef?: LocalizedText;
  /** 「总是允许」时建议写入的规则模式 */
  suggestedPattern?: string;
}

export interface ApprovalResponse {
  requestId: string;
  choice: ApprovalChoice;
  /** 拒绝时反馈给模型的理由 */
  feedback?: string;
}
