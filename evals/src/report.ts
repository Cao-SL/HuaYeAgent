import type { AgentKind, RunMetrics } from './metrics';

export interface AgentSummary {
  agent: AgentKind;
  runs: number;
  passed: number;
  successRate: number;
  avgSteps: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  avgWallSec: number;
  totalToolErrors: number | null;
  totalCostUsd?: number;
}

export function summarize(results: RunMetrics[]): AgentSummary[] {
  const agents = [...new Set(results.filter((r) => r.status !== 'skipped').map((r) => r.agent))];
  return agents.map((agent) => {
    // skipped 不计入：对照组缺席时不应把成功率拉成 0
    const rs = results.filter((r) => r.agent === agent && r.status !== 'skipped');
    const n = rs.length || 1;
    const passed = rs.filter((r) => r.success).length;
    const errs = rs.map((r) => r.toolErrors);
    const costs = rs.map((r) => r.costUsd).filter((c): c is number => c !== undefined);
    return {
      agent,
      runs: rs.length,
      passed,
      successRate: rs.length ? passed / rs.length : 0,
      avgSteps: rs.reduce((a, r) => a + r.steps, 0) / n,
      totalInputTokens: rs.reduce((a, r) => a + r.inputTokens, 0),
      totalOutputTokens: rs.reduce((a, r) => a + r.outputTokens, 0),
      avgWallSec: rs.reduce((a, r) => a + r.wallMs, 0) / n / 1000,
      totalToolErrors: errs.some((e) => e === null) ? null : errs.reduce<number>((a, e) => a + (e ?? 0), 0),
      ...(costs.length ? { totalCostUsd: costs.reduce((a, c) => a + c, 0) } : {}),
    };
  });
}

function k(n: number): string {
  return n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function renderTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i] ?? 0) : c.padStart(widths[i] ?? 0))).join('  ');
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

function cells(r: RunMetrics | undefined): string[] {
  if (!r) return ['', '', '', '', '', '', ''];
  if (r.status === 'skipped') return ['skip', '', '', '', '', '', ''];
  const ok = r.success ? 'PASS' : r.status === 'error' ? 'ERR' : 'FAIL';
  return [ok, r.endReason, String(r.steps), k(r.inputTokens), k(r.outputTokens), (r.wallMs / 1000).toFixed(0), r.toolErrors === null ? '-' : String(r.toolErrors)];
}

const COLS = ['result', 'end', 'steps', 'in', 'out', 'sec', 'toolErr'];

/** 单 agent 时每任务一行；A/B 时同一任务两组列并排，方便直接看差距。 */
export function formatResults(results: RunMetrics[], taskOrder: string[]): string {
  const agents = [...new Set(results.map((r) => r.agent))];
  const byKey = new Map(results.map((r) => [`${r.task}::${r.agent}`, r]));
  const header =
    agents.length === 1 ? ['task', ...COLS] : ['task', ...agents.flatMap((a) => COLS.map((c) => `${a === 'huaye' ? 'HY' : 'CC'}:${c}`))];
  const rows = taskOrder.map((t) => [t, ...agents.flatMap((a) => cells(byKey.get(`${t}::${a}`)))]);
  return renderTable(header, rows);
}

export function formatSummary(summary: AgentSummary[]): string {
  const rows = summary.map((s) => [
    s.agent,
    `${s.passed}/${s.runs} (${(s.successRate * 100).toFixed(0)}%)`,
    s.avgSteps.toFixed(1),
    k(s.totalInputTokens),
    k(s.totalOutputTokens),
    s.avgWallSec.toFixed(0),
    s.totalToolErrors === null ? '-' : String(s.totalToolErrors),
    s.totalCostUsd === undefined ? '-' : `$${s.totalCostUsd.toFixed(3)}`,
  ]);
  return renderTable(['agent', 'pass', 'avgSteps', 'totalIn', 'totalOut', 'avgSec', 'toolErr', 'cost'], rows);
}
