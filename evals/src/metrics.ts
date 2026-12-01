export type AgentKind = 'huaye' | 'claude-code';

export interface ToolErrorDetail {
  tool: string;
  /** 截断后的错误文本，用来归类 harness 的薄弱点 */
  message: string;
}

export interface RunMetrics {
  task: string;
  agent: AgentKind;
  /** 第几次重复（从 1 开始）；`--repeat N` 时同一任务会有 N 条记录 */
  attempt: number;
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

export function emptyMetrics(task: string, agent: AgentKind, attempt = 1): RunMetrics {
  return {
    task,
    agent,
    attempt,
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

/** 均值与样本标准差：重复运行时用来看步数、token 的离散程度，单次结果说明不了问题。 */
export interface Spread {
  mean: number;
  /** 样本标准差（n-1）；只有一个样本时为 0 */
  sd: number;
  min: number;
  max: number;
}

export function spread(values: number[]): Spread {
  if (!values.length) return { mean: 0, sd: 0, min: 0, max: 0 };
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  const variance = values.length > 1 ? values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1) : 0;
  return { mean, sd: Math.sqrt(variance), min: Math.min(...values), max: Math.max(...values) };
}

/** 同一任务、同一 agent 的 N 次重复汇总。 */
export interface TaskAggregate {
  task: string;
  agent: AgentKind;
  runs: number;
  passed: number;
  /** passed / runs */
  passRate: number;
  /** pass@N：N 次里至少一次通过 */
  passAny: boolean;
  /** pass^N：N 次全部通过，衡量稳定性 */
  passAll: boolean;
  errors: number;
  steps: Spread;
  inputTokens: Spread;
  outputTokens: Spread;
  wallSec: Spread;
  /** Claude Code 没有工具明细时为 null */
  toolErrors: Spread | null;
}

export function aggregateRuns(results: RunMetrics[]): TaskAggregate[] {
  const groups = new Map<string, RunMetrics[]>();
  for (const r of results) {
    // skipped 不计入：对照组缺席时不应把成功率拉成 0
    if (r.status === 'skipped') continue;
    const key = `${r.task}::${r.agent}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.values()].map((rs) => {
    const first = rs[0]!;
    const passed = rs.filter((r) => r.success).length;
    const toolErrs = rs.map((r) => r.toolErrors);
    return {
      task: first.task,
      agent: first.agent,
      runs: rs.length,
      passed,
      passRate: passed / rs.length,
      passAny: passed > 0,
      passAll: passed === rs.length,
      errors: rs.filter((r) => r.status === 'error').length,
      steps: spread(rs.map((r) => r.steps)),
      inputTokens: spread(rs.map((r) => r.inputTokens)),
      outputTokens: spread(rs.map((r) => r.outputTokens)),
      wallSec: spread(rs.map((r) => r.wallMs / 1000)),
      toolErrors: toolErrs.some((e) => e === null) ? null : spread(toolErrs.map((e) => e ?? 0)),
    };
  });
}
