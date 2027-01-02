import { describe, expect, it } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { CHART_MAX_LABELS, WIDGET_MAX_CHARS, type PermissionMode } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { visualTools } from './visual-tools';

const make = () => visualTools()({ conversationId: 'c', projectRoot: null });
const ctx = (runId = 'r1') => ({ runId }) as ToolContext<ToolServices>;
/** 与运行时一致：先校验参数再执行 */
const run = async (tools: ReturnType<typeof make>, name: string, input: object, runId?: string) => {
  const t = tools.find((x) => x.name === name)!;
  const r = await t.execute(t.inputSchema.parse(input), ctx(runId));
  return { ...r, text: r.content.map((b) => (b.type === 'text' ? b.text : '')).join('') };
};
const parse = (name: string, input: object) => make().find((x) => x.name === name)!.inputSchema.safeParse(input);
const chart = { type: 'bar', title: '季度收入', labels: ['一季度', '二季度'], series: [{ name: '收入', values: [10, 12] }], unit: '万元' };

it('只是显示：任何权限模式下都直接放行；两个工具都常驻', () => {
  const tools = make();
  expect(tools.map((t) => [t.name, t.loading ?? 'eager', !!t.readOnly])).toEqual([
    ['show_chart', 'eager', true],
    ['show_widget', 'eager', true],
  ]);
  const inputs: Record<string, unknown> = { show_chart: chart, show_widget: { title: '示意图', code: '<svg></svg>' } };
  for (const t of tools) {
    const action = t.describe(inputs[t.name], {} as ToolDescribeContext);
    for (const mode of ['ask', 'auto', 'full', 'plan'] satisfies PermissionMode[]) {
      expect(createPermissionChecker().check(action, { mode, projectRoot: null, rules: [] }).verdict).toBe('allow');
    }
  }
});

describe('show_chart', () => {
  it('把数据原样放进展示块，并告诉模型不要再把数据列一遍', async () => {
    const r = await run(make(), 'show_chart', chart);
    expect(r.isError).toBeFalsy();
    expect(r.display).toEqual([{ type: 'chart', spec: chart }]);
    expect(r.text).toContain('柱状图「季度收入」');
    expect(r.text).toContain('不要再用文字或表格把同样的数据重复一遍');
  });

  it('饼图多给的系列不画，要让模型知道', async () => {
    const r = await run(make(), 'show_chart', { type: 'pie', labels: ['甲', '乙'], series: [{ name: '占比', values: [1, 2] }, { name: '多余', values: [3, 4] }] });
    expect(r.text).toContain('其余 1 个没有画');
  });

  it('数据对不上时在校验阶段报错，说得出哪里不对', () => {
    const lengths = parse('show_chart', { ...chart, series: [{ name: '收入', values: [10] }] });
    expect(lengths.success).toBe(false);
    expect(JSON.stringify(lengths.error?.issues)).toContain('values 个数必须与 labels 相同');
    expect(parse('show_chart', { type: 'pie', labels: ['甲'], series: [{ name: 'x', values: [-1] }] }).success).toBe(false);
    expect(parse('show_chart', { ...chart, type: 'scatter' }).success).toBe(false);
    expect(parse('show_chart', { ...chart, series: [{ name: '收入', values: [10, Number.POSITIVE_INFINITY] }] }).success).toBe(false);
    const many = Array.from({ length: CHART_MAX_LABELS + 1 }, (_, i) => `第 ${i} 项`);
    expect(parse('show_chart', { type: 'line', labels: many, series: [{ name: 'x', values: many.map(() => 1) }] }).success).toBe(false);
    // 没有数据的位置可以是 null
    expect(parse('show_chart', { ...chart, series: [{ name: '收入', values: [10, null] }] }).success).toBe(true);
  });
});

describe('show_widget', () => {
  it('以 <svg 开头的按 SVG，其余按 HTML', async () => {
    const tools = make();
    const svg = await run(tools, 'show_widget', { title: '示意图', code: '  <svg viewBox="0 0 10 10"></svg>' });
    expect(svg.display).toEqual([{ type: 'widget', title: '示意图', kind: 'svg', code: '<svg viewBox="0 0 10 10"></svg>' }]);
    const html = await run(tools, 'show_widget', { title: '计算器', code: '<div>1</div><script>1</script>' });
    expect(html.display).toMatchObject([{ kind: 'html', title: '计算器' }]);
    expect(html.text).toContain('不要把代码再贴一遍');
  });

  it('过长或为空时报错，并说明现在有多长', () => {
    const long = parse('show_widget', { title: 'x', code: 'a'.repeat(WIDGET_MAX_CHARS + 1) });
    expect(long.success).toBe(false);
    expect(JSON.stringify(long.error?.issues)).toContain(`现在有 ${WIDGET_MAX_CHARS + 1} 个`);
    expect(parse('show_widget', { title: 'x', code: '   ' }).success).toBe(false);
    expect(parse('show_widget', { title: '', code: '<p>x</p>' }).success).toBe(false);
  });
});

it('一轮里最多显示 8 个图，两个工具合计；新的一轮重新计数', async () => {
  const tools = make();
  for (let i = 0; i < 8; i++) expect((await run(tools, i % 2 ? 'show_widget' : 'show_chart', i % 2 ? { title: 't', code: '<p>x</p>' } : chart)).isError).toBeFalsy();
  const ninth = await run(tools, 'show_chart', chart);
  expect(ninth.isError).toBe(true);
  expect(ninth.display).toBeUndefined();
  expect((await run(tools, 'show_chart', chart, 'r2')).isError).toBeFalsy();
});
