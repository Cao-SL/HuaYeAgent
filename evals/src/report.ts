import { aggregateRuns, spread, type AgentKind, type RunMetrics, type Spread, type TaskAggregate } from './metrics';

export interface AgentSummary {
  agent: AgentKind;
  /** 每个任务重复的次数（`--repeat`），取实际出现的最大 attempt */
  repeat: number;
  runs: number;
  passed: number;
  /** 按运行次数算的通过率：passed / runs */
  successRate: number;
  tasks: number;
  /** pass@N：至少通过一次的任务数 */
  tasksPassedAny: number;
  /** pass^N：N 次全部通过的任务数 */
  tasksPassedAll: number;
  avgSteps: number;
  /** 每次运行的步数分布 */
  steps: Spread;
  /** 每次运行的输入 / 输出 token 分布 */
  inputTokens: Spread;
  outputTokens: Spread;
  totalInputTokens: number;
  totalOutputTokens: number;
  avgWallSec: number;
  totalToolErrors: number | null;
  totalCostUsd?: number;
}

export function summarize(results: RunMetrics[]): AgentSummary[] {
  const aggregates = aggregateRuns(results);
  const agents = [...new Set(results.filter((r) => r.status !== 'skipped').map((r) => r.agent))];
  return agents.map((agent) => {
    // skipped 不计入：对照组缺席时不应把成功率拉成 0
    const rs = results.filter((r) => r.agent === agent && r.status !== 'skipped');
    const perTask = aggregates.filter((a) => a.agent === agent);
    const n = rs.length || 1;
    const passed = rs.filter((r) => r.success).length;
    const errs = rs.map((r) => r.toolErrors);
    const costs = rs.map((r) => r.costUsd).filter((c): c is number => c !== undefined);
    return {
      agent,
      repeat: rs.reduce((a, r) => Math.max(a, r.attempt), 1),
      runs: rs.length,
      passed,
      successRate: rs.length ? passed / rs.length : 0,
      tasks: perTask.length,
      tasksPassedAny: perTask.filter((a) => a.passAny).length,
      tasksPassedAll: perTask.filter((a) => a.passAll).length,
      avgSteps: rs.reduce((a, r) => a + r.steps, 0) / n,
      steps: spread(rs.map((r) => r.steps)),
      inputTokens: spread(rs.map((r) => r.inputTokens)),
      outputTokens: spread(rs.map((r) => r.outputTokens)),
      totalInputTokens: rs.reduce((a, r) => a + r.inputTokens, 0),
      totalOutputTokens: rs.reduce((a, r) => a + r.outputTokens, 0),
      avgWallSec: rs.reduce((a, r) => a + r.wallMs, 0) / n / 1000,
      totalToolErrors: errs.some((e) => e === null) ? null : errs.reduce<number>((a, e) => a + (e ?? 0), 0),
      ...(costs.length ? { totalCostUsd: costs.reduce((a, c) => a + c, 0) } : {}),
    };
  });
}

function k(n: number): string {
  const v = Math.round(n);
  return v >= 10_000 ? `${(v / 1000).toFixed(0)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

function pct(x: number): string {
  return `${(x * 100).toFixed(0)}%`;
}

/** 「均值±标准差」；标准差为 0（单次或完全一致）时只显示均值，表格更好读。 */
function ms(s: Spread, fmt: (n: number) => string): string {
  return s.sd > 0 ? `${fmt(s.mean)}±${fmt(s.sd)}` : fmt(s.mean);
}

const oneDecimal = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function renderTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i] ?? 0) : c.padStart(widths[i] ?? 0))).join('  ');
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

function runCells(r: RunMetrics | undefined): string[] {
  if (!r) return ['', '', '', '', '', '', ''];
  if (r.status === 'skipped') return ['skip', '', '', '', '', '', ''];
  const ok = r.success ? 'PASS' : r.status === 'error' ? 'ERR' : 'FAIL';
  return [ok, r.endReason, String(r.steps), k(r.inputTokens), k(r.outputTokens), (r.wallMs / 1000).toFixed(0), r.toolErrors === null ? '-' : String(r.toolErrors)];
}

const RUN_COLS = ['result', 'end', 'steps', 'in', 'out', 'sec', 'toolErr'];

function aggCells(a: TaskAggregate | undefined, runs: RunMetrics[]): string[] {
  if (!a) return runs.length ? ['skip', '', '', '', '', '', ''] : ['', '', '', '', '', '', ''];
  // 结束原因按出现次数列出，例如 done×1,max_steps×1：一眼看出失败是做错了还是步数不够
  const ends = new Map<string, number>();
  for (const r of runs) ends.set(r.endReason, (ends.get(r.endReason) ?? 0) + 1);
  const end = [...ends].map(([e, c]) => (ends.size === 1 ? e : `${e}×${c}`)).join(',');
  return [
    `${a.passed}/${a.runs}${a.errors ? ` (${a.errors} ERR)` : ''}`,
    end,
    ms(a.steps, oneDecimal),
    ms(a.inputTokens, k),
    ms(a.outputTokens, k),
    a.wallSec.mean.toFixed(0),
    a.toolErrors === null ? '-' : oneDecimal(a.toolErrors.mean),
  ];
}

const AGG_COLS = ['pass', 'end', 'steps', 'in', 'out', 'sec', 'toolErr'];

/**
 * 单次运行时每任务一行原始结果；`--repeat N` 时每任务一行汇总（k/N 通过、均值±标准差）。
 * A/B 时同一任务两组列并排，方便直接看差距。
 */
export function formatResults(results: RunMetrics[], taskOrder: string[]): string {
  const agents = [...new Set(results.map((r) => r.agent))];
  const repeated = results.some((r) => r.attempt > 1);
  const cols = repeated ? AGG_COLS : RUN_COLS;
  const header = agents.length === 1 ? ['task', ...cols] : ['task', ...agents.flatMap((a) => cols.map((c) => `${a === 'huaye' ? 'HY' : 'CC'}:${c}`))];
  if (!repeated) {
    const byKey = new Map(results.map((r) => [`${r.task}::${r.agent}`, r]));
    return renderTable(header, taskOrder.map((t) => [t, ...agents.flatMap((a) => runCells(byKey.get(`${t}::${a}`)))]));
  }
  const aggs = new Map(aggregateRuns(results).map((a) => [`${a.task}::${a.agent}`, a]));
  const rows = taskOrder.map((t) => [
    t,
    ...agents.flatMap((a) => aggCells(aggs.get(`${t}::${a}`), results.filter((r) => r.task === t && r.agent === a && r.status !== 'skipped'))),
  ]);
  return renderTable(header, rows);
}

export function formatSummary(summary: AgentSummary[]): string {
  const repeated = summary.some((s) => s.repeat > 1);
  const rows = summary.map((s) => [
    s.agent,
    `${s.passed}/${s.runs} (${pct(s.successRate)})`,
    ...(repeated ? [`${s.tasksPassedAny}/${s.tasks}`, `${s.tasksPassedAll}/${s.tasks}`] : []),
    ms(s.steps, (n) => n.toFixed(1)),
    ms(s.inputTokens, k),
    ms(s.outputTokens, k),
    k(s.totalInputTokens),
    k(s.totalOutputTokens),
    s.avgWallSec.toFixed(0),
    s.totalToolErrors === null ? '-' : String(s.totalToolErrors),
    s.totalCostUsd === undefined ? '-' : `$${s.totalCostUsd.toFixed(3)}`,
  ]);
  const n = summary[0]?.repeat ?? 1;
  return renderTable(
    [
      'agent',
      'pass-rate',
      ...(repeated ? [`pass@${n}`, `pass^${n}`] : []),
      'steps/run',
      'in/run',
      'out/run',
      'totalIn',
      'totalOut',
      'avgSec',
      'toolErr',
      'cost',
    ],
    rows,
  );
}

/** 按标签汇总通过率：新增的难任务与原有任务分开看，避免被简单任务的满分稀释。 */
export function formatByTag(results: RunMetrics[], tagsOf: (task: string) => string[], tags: string[]): string {
  const agents = [...new Set(results.filter((r) => r.status !== 'skipped').map((r) => r.agent))];
  const rows: string[][] = [];
  for (const tag of tags) {
    for (const agent of agents) {
      const rs = results.filter((r) => r.agent === agent && r.status !== 'skipped' && tagsOf(r.task).includes(tag));
      if (!rs.length) continue;
      const passed = rs.filter((r) => r.success).length;
      rows.push([tag, agent, `${passed}/${rs.length} (${pct(passed / rs.length)})`, ms(spread(rs.map((r) => r.steps)), (x) => x.toFixed(1))]);
    }
  }
  return rows.length ? renderTable(['tag', 'agent', 'pass-rate', 'steps/run'], rows) : '';
}
