export type AgentKind = 'huaye' | 'claude-code';

export interface ToolErrorDetail {
  tool: string;
  /** 截断后的错误文本，用来归类 harness 的薄弱点 */
  message: string;
}

export interface RunMetrics {
  task: string;
  agent: AgentKind;
  /** 判定脚本通过 */
  success: boolean;
  /** skipped：对照组不可用；error：运行器本身出错（不是模型做错） */
  status: 'pass' | 'fail' | 'error' | 'skipped';
  /** agent 循环的结束原因：done / max_steps / timeout / error / cancelled */
  endReason: string;
  error?: string;
  /** 模型请求次数（HuaYe：assistant 消息数；Claude Code：num_turns） */
  steps: number;
  /** 总输入 token（含缓存读写），cacheReadTokens 是其中命中缓存的部分 */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  wallMs: number;
  /** Claude Code 的 json 输出不含工具明细，记为 null */
  toolCalls: number | null;
  toolErrors: number | null;
  toolErrorDetails: ToolErrorDetail[];
  toolUsage: Record<string, number>;
  approvals: number;
  costUsd?: number;
  judgeOutput: string;
  finalText: string;
  workDir?: string;
}

export function emptyMetrics(task: string, agent: AgentKind): RunMetrics {
  return {
    task,
    agent,
    success: false,
    status: 'error',
    endReason: '',
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    wallMs: 0,
    toolCalls: 0,
    toolErrors: 0,
    toolErrorDetails: [],
    toolUsage: {},
    approvals: 0,
    judgeOutput: '',
    finalText: '',
  };
}
