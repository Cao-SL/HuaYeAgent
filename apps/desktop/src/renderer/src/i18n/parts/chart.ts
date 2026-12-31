// 图表组件（packages/ui 的 Chart）用到的文案，经 App.tsx 的 buildUiStrings 传给组件库
export const chartZh = {
  'chart.showTable': '数据表',
  'chart.showChart': '图表',
  'chart.category': '类别',
  'chart.share': '占比',
  'chart.total': '合计',
  'chart.noData': '没有数据',
  'chart.other': '其他（{count} 项）',
  'chart.keyboardHint': '按方向键逐项查看数值',
  'chart.axisUnit': '{name}（{unit}）',
  'chart.summary.bar': '柱状图，{count} 个类别',
  'chart.summary.line': '折线图，{count} 个类别',
  'chart.summary.area': '面积图，{count} 个类别',
  'chart.summary.pie': '饼图，{count} 个类别',
  'chart.extremes': '最高是 {highest}，最低是 {lowest}',
  // 刻度上大数字的缩写，「起始值:后缀」用逗号隔开，从小到大
  'chart.compactUnits': '1e4:万,1e8:亿,1e12:万亿',
} as const;

export const chartEn = {
  'chart.showTable': 'Data table',
  'chart.showChart': 'Chart',
  'chart.category': 'Category',
  'chart.share': 'Share',
  'chart.total': 'Total',
  'chart.noData': 'No data',
  'chart.other': 'Other ({count} item)|Other ({count} items)',
  'chart.keyboardHint': 'Use the arrow keys to read each value',
  'chart.axisUnit': '{name} ({unit})',
  'chart.summary.bar': 'Bar chart, {count} category|Bar chart, {count} categories',
  'chart.summary.line': 'Line chart, {count} category|Line chart, {count} categories',
  'chart.summary.area': 'Area chart, {count} category|Area chart, {count} categories',
  'chart.summary.pie': 'Pie chart, {count} category|Pie chart, {count} categories',
  'chart.extremes': 'highest is {highest}, lowest is {lowest}',
  'chart.compactUnits': '1e3:K,1e6:M,1e9:B,1e12:T',
} as const;
