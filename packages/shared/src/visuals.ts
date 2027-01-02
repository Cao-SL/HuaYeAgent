import { z } from 'zod';

/**
 * 回复内可视化：AI 用工具把图表或一小块页面直接放进回复里。
 * 图表是结构化数据，由应用按自己的样式画；小页面是 AI 写的 SVG 或 HTML，在隔离的框里显示。
 */
export const SHOW_CHART_TOOL = 'show_chart';
export const SHOW_WIDGET_TOOL = 'show_widget';
const endsWithTool = (name: string, tool: string): boolean => name === tool || name.endsWith(`__${tool}`);
/** 这两个工具的调用在对话里直接显示成图，不合进工具摘要。CLI 引擎下名字带前缀，所以看结尾 */
export const isVisualTool = (name: string): boolean => endsWithTool(name, SHOW_CHART_TOOL) || endsWithTool(name, SHOW_WIDGET_TOOL);

export const CHART_TYPES = ['bar', 'line', 'area', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** 类别再多图就看不清了，也免得一次调用塞进太多数据 */
export const CHART_MAX_LABELS = 60;
/** 系列数与配色数一致：再多就要重复用色 */
export const CHART_MAX_SERIES = 6;
export const WIDGET_MAX_CHARS = 100_000;

const ChartSeriesSchema = z.object({
  name: z.string().trim().min(1).max(40),
  /** 与 labels 一一对应；null 表示这一点没有数据 */
  values: z.array(z.number().finite().nullable()).min(1).max(CHART_MAX_LABELS),
});

export const ChartSpecSchema = z
  .object({
    type: z.enum(CHART_TYPES),
    title: z.string().trim().max(80).optional(),
    /** 横轴上的类别或时间点；饼图里是每一块的名字 */
    labels: z.array(z.string().trim().min(1).max(40)).min(1).max(CHART_MAX_LABELS),
    /** 饼图只用第一个系列 */
    series: z.array(ChartSeriesSchema).min(1).max(CHART_MAX_SERIES),
    /** 类别轴的标题（横向柱状图里也是指类别那一边） */
    xLabel: z.string().trim().max(40).optional().describe('类别轴的标题'),
    /** 数值轴的标题 */
    yLabel: z.string().trim().max(40).optional().describe('数值轴的标题'),
    /** 数值的单位，显示在刻度和提示里，如「%」「ms」「万元」 */
    unit: z.string().trim().max(12).optional(),
    /** 柱状图和面积图：各系列叠在一起 */
    stacked: z.boolean().optional(),
    /** 柱状图：横着画，类别名很长时用 */
    horizontal: z.boolean().optional(),
  })
  .refine((c) => c.series.every((s) => s.values.length === c.labels.length), { message: '每个系列的 values 个数必须与 labels 相同', path: ['series'] })
  .refine((c) => c.type !== 'pie' || c.series[0]!.values.every((v) => v === null || v >= 0), { message: '饼图的数值不能为负', path: ['series'] });
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

export interface ChartBlock {
  type: 'chart';
  spec: ChartSpec;
}

export interface WidgetBlock {
  type: 'widget';
  title: string;
  /** svg：一张图；html：一小块可以带脚本的页面 */
  kind: 'svg' | 'html';
  code: string;
}

/** 以 <svg 开头的按 SVG 处理，其余按 HTML */
export const widgetKind = (code: string): WidgetBlock['kind'] => (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code) ? 'svg' : 'html');
