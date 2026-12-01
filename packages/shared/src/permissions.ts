export type PermissionMode = 'plan' | 'ask' | 'auto' | 'full';

export const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; description: string }> = [
  { id: 'plan', label: '只读', description: '只能读取和调研，不修改文件、不执行命令' },
  { id: 'ask', label: '请求', description: '修改文件、执行命令前都会询问' },
  { id: 'auto', label: '自动', description: '自动修改工作区文件和执行安全命令，其余询问' },
  { id: 'full', label: '完全', description: '全部自动执行（仍受安全黑名单约束）' },
];

/** 工具的权限分类 */
export type ToolKind = 'read' | 'write' | 'execute' | 'network' | 'generate' | 'meta';

/** 一次工具调用对外部世界的影响描述，由工具根据入参生成。 */
export interface ActionDescriptor {
  tool: string;
  kind: ToolKind;
  /** 给人看的一句话，如「编辑 src/app.ts」 */
  summary: string;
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
  reason: string;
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
  /** 「总是允许」时建议写入的规则模式 */
  suggestedPattern?: string;
}

export interface ApprovalResponse {
  requestId: string;
  choice: ApprovalChoice;
  /** 拒绝时反馈给模型的理由 */
  feedback?: string;
}
