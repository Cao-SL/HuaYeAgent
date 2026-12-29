import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolRegistry, type ToolContext, type ToolOutput } from '@huaye/agent-core';
import type { ReviewBlock } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { hostToolName, hostTools } from '../cli-host-tools';
import type { HostTool } from './index';
import { reviewTools } from './review-tools';

const root = resolve('/work/app');
const tool = (): HostTool => reviewTools({ conversationId: 'c', projectRoot: root })[0]!;
const finding = { file: 'src/a.ts', line: 3, severity: 'high', title: '标题', detail: '说明' };

/** 与两种引擎一致：先按 schema 解析，再执行 */
function run(input: unknown): Promise<ToolOutput> {
  // 这个工具不使用上下文
  return tool().execute(tool().inputSchema.parse(input), {} as ToolContext<ToolServices>);
}
const blockOf = (out: ToolOutput): ReviewBlock => {
  const [b] = out.display ?? [];
  if (b?.type !== 'review') throw new Error('没有审查结果');
  return b;
};
const textOf = (out: ToolOutput): string => out.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

describe('report_review', () => {
  it('is only offered when a project is open', () => {
    expect(reviewTools({ conversationId: 'c', projectRoot: null })).toEqual([]);
  });

  it('shows the findings with distinct ids', async () => {
    const out = await run({ summary: '总体可以', findings: [finding, { ...finding, line: undefined, severity: 'low' }] });
    const block = blockOf(out);
    expect(block.summary).toBe('总体可以');
    expect(block.findings[0]).toMatchObject(finding);
    expect(block.findings[1]!.line).toBeUndefined();
    expect(new Set(block.findings.map((f) => f.id)).size).toBe(2);
    expect(textOf(out)).toContain('2 个问题');
  });

  it('accepts a review without findings', async () => {
    const out = await run({ findings: [] });
    expect(blockOf(out)).toEqual({ type: 'review', findings: [] });
    expect(textOf(out)).toContain('没有发现问题');
  });

  it('turns absolute paths inside the project into relative ones', async () => {
    const outside = resolve('/other/b.ts');
    const block = blockOf(await run({ findings: [{ ...finding, file: resolve(root, 'src/a.ts') }, { ...finding, file: outside }, { ...finding, file: './src/c.ts' }] }));
    expect(block.findings.map((f) => f.file)).toEqual(['src/a.ts', outside.replace(/\\/g, '/'), 'src/c.ts']);
  });

  it('rejects malformed input', () => {
    const { inputSchema } = tool();
    const bad = [
      {},
      { findings: [{ ...finding, severity: 'critical' }] },
      { findings: [{ ...finding, line: 0 }] },
      { findings: [{ ...finding, title: ' ' }] },
      { findings: [{ ...finding, detail: 'x'.repeat(4001) }] },
      { findings: Array.from({ length: 51 }, () => finding) },
    ];
    for (const input of bad) expect(inputSchema.safeParse(input).success, JSON.stringify(input).slice(0, 80)).toBe(false);
  });

  it('is exposed to the Claude CLI engine', () => {
    const registry = new ToolRegistry<ToolServices>().register(tool());
    expect(hostTools(registry).has(hostToolName('report_review'))).toBe(true);
  });
});
