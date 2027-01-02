/** 界面文案分片（回复里的图表和小页面）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const visualsZh = {
  'visuals.drawing': '正在画…',
  'visuals.viewCode': '查看代码',
  'visuals.hideCode': '收起代码',
  'tool.show_chart.active': '正在画图表',
  'tool.show_chart': '画图表',
  'tool.show_widget.active': '正在画小页面',
  'tool.show_widget': '画小页面',
} as const;

export const visualsEn: Record<keyof typeof visualsZh, string> = {
  'visuals.drawing': 'Drawing…',
  'visuals.viewCode': 'View code',
  'visuals.hideCode': 'Hide code',
  'tool.show_chart.active': 'Drawing chart',
  'tool.show_chart': 'Drew chart',
  'tool.show_widget.active': 'Drawing interactive view',
  'tool.show_widget': 'Drew interactive view',
};
