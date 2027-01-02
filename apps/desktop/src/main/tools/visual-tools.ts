import { z } from 'zod';
import { defineTool, textResult } from '@huaye/agent-core';
import { CHART_MAX_LABELS, CHART_MAX_SERIES, ChartSpecSchema, SHOW_CHART_TOOL, SHOW_WIDGET_TOOL, summaryOf, WIDGET_MAX_CHARS, widgetKind, type ChartSpec } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { HostTool, HostToolFactory } from './index';
import { RunQuota } from './run-quota';

/** 一轮里画太多图多半是模型在反复重试，回复也会被图淹没 */
const MAX_VISUALS_PER_RUN = 8;

const WidgetInput = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(80).describe('这块内容是什么，一句话。显示给读屏用户，也用作框的名称'),
  code: z
    .string()
    .trim()
    .min(1, '内容不能为空')
    .max(WIDGET_MAX_CHARS, { error: (i) => `内容最多 ${WIDGET_MAX_CHARS} 个字符${typeof i.input === 'string' ? `，现在有 ${i.input.length} 个` : ''}，请精简后重新调用` })
    .describe('以 <svg 开头的按 SVG 显示，其余按 HTML 片段显示。不要写 <!doctype>、<html>、<head>、<body>'),
});

const WIDGET_VARS =
  '--color-text、--color-text-secondary、--color-text-tertiary、--color-bg、--color-surface、--color-border、--color-accent、' +
  '--color-success、--color-warning、--color-danger、--chart-1 到 --chart-6（分类配色）、--font-sans、--font-mono、--radius';

/** 给模型看的概括：它看不到画出来的图，要知道画了什么、有没有明显不对 */
function chartSummary(c: ChartSpec): string {
  const kinds: Record<ChartSpec['type'], string> = { bar: '柱状图', line: '折线图', area: '面积图', pie: '饼图' };
  const used = c.type === 'pie' ? c.series.slice(0, 1) : c.series;
  const ignored = c.series.length - used.length;
  return (
    `已在回复里显示${kinds[c.type]}${c.title ? `「${c.title}」` : ''}：${c.labels.length} 个类别，${used.length} 个系列（${used.map((s) => s.name).join('、')}）。` +
    (ignored ? `饼图只用第一个系列，其余 ${ignored} 个没有画。` : '') +
    '用户已经能看到图，不要再用文字或表格把同样的数据重复一遍，只说结论。'
  );
}

/**
 * 回复内可视化。两个工具只是显示：不动文件、不联网，所以 kind 是 meta，任何权限模式下都不用批准。
 * 图由界面按结果里的展示块画出，这里只校验入参。
 */
export function visualTools(): HostToolFactory {
  const quota = new RunQuota(MAX_VISUALS_PER_RUN);
  const over = `这一轮已经显示了 ${MAX_VISUALS_PER_RUN} 个图，不再显示新的。把剩下的内容用文字说明。`;
  return ({ conversationId }) => [
    defineTool<ChartSpec, ToolServices>({
      name: SHOW_CHART_TOOL,
      title: '显示图表',
      description:
        '在回复里直接显示一张图表：柱状图（bar，可 stacked 堆叠、horizontal 横向）、折线图（line）、面积图（area，可堆叠）、饼图（pie，只用第一个系列）。给出数据即可，样式由应用决定，亮色暗色都适配。' +
        '用在：用户要图表，或数据的对比、趋势、占比用图明显比文字清楚时。只有两三个数字、一句话能说清的不要画。' +
        `labels 是横轴上的类别或时间点（最多 ${CHART_MAX_LABELS} 个），每个系列的 values 与 labels 一一对应，没有数据的位置写 null；最多 ${CHART_MAX_SERIES} 个系列。数值的单位写在 unit 里，不要写进数字。` +
        '数据必须是对话、文件或工具结果里真实有的，不要编造。流程、时序、结构关系不用这个工具，在回复里写 mermaid 代码块。图显示之后只说结论，不要再把数据列一遍。',
      inputSchema: ChartSpecSchema,
      kind: 'meta',
      readOnly: true,
      describe: (i) => ({ tool: SHOW_CHART_TOOL, kind: 'meta', ...summaryOf('action.showChart', { title: i.title ?? i.series[0]!.name }) }),
      execute: (i, ctx) =>
        Promise.resolve(quota.take(conversationId, ctx.runId) ? { ...textResult(chartSummary(i)), display: [{ type: 'chart' as const, spec: i }] } : textResult(over, true)),
    }) as HostTool,

    defineTool<z.infer<typeof WidgetInput>, ToolServices>({
      name: SHOW_WIDGET_TOOL,
      title: '显示小页面',
      description:
        '在回复里直接显示一段 SVG 或一小块 HTML 页面，可以带脚本做交互（滑块、按钮、小计算器、分步演示）。它在隔离的框里运行：不能联网，不能加载外部的脚本、样式、字体、图片，不能打开链接，也读不到任何文件。' +
        '用在：用户要示意图或可以动手试的演示，而图表（用 show_chart）和 mermaid 代码块都表达不了时。不要用它展示普通文字或表格，那些直接写在回复里。' +
        '写法：背景保持透明，宽度用百分比或 max-width 自适应，不要写死很大的高度（框的高度会跟随内容，最高约 800 像素）；' +
        `颜色和字体用应用给的 CSS 变量，不要写死色值，这样亮色暗色都协调：${WIDGET_VARS}。` +
        '图片只能用内联的 data: 地址或直接画 SVG。需要让用户接着问一句时，可以调用页面里的 sendPrompt("文字")，它把文字放进输入框，由用户决定发不发。' +
        '脚本和样式都内联写；内容要完整，不要留「此处省略」。',
      inputSchema: WidgetInput,
      kind: 'meta',
      readOnly: true,
      // 常驻而不是按需加载：按需加载要在一轮中途改工具列表，官方端点上带思考的 Claude 会因此报错（思考内容绑定了当时的工具列表）
      describe: (i) => ({ tool: SHOW_WIDGET_TOOL, kind: 'meta', ...summaryOf('action.showWidget', { title: i.title }) }),
      execute: (i, ctx) => {
        if (!quota.take(conversationId, ctx.runId)) return Promise.resolve(textResult(over, true));
        const kind = widgetKind(i.code);
        return Promise.resolve({
          ...textResult(`已在回复里显示${kind === 'svg' ? ' SVG 图示' : '小页面'}「${i.title}」。用户已经能看到，不要把代码再贴一遍；用一两句话说明它是什么、怎么用。`),
          display: [{ type: 'widget' as const, title: i.title, kind, code: i.code }],
        });
      },
    }) as HostTool,
  ];
}
