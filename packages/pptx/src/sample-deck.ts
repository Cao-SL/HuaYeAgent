import type { Deck } from './schema';

/** 覆盖全部版式的示例 Deck：用于测试、组件预览页与空状态演示。 */
export const SAMPLE_DECK: Deck = {
  title: 'HuaYe Agent 产品介绍',
  theme: 'aurora',
  aspect: '16:9',
  slides: [
    {
      layout: 'title',
      title: 'HuaYe Agent：你的桌面 AI 工作台',
      subtitle: '多模型对话、编程、图片视频生成与 PPT，一个输入框全部搞定',
      meta: '产品团队 · 2026.12',
      notes: '开场：用一句话介绍产品定位。',
    },
    { layout: 'section', title: '为什么需要它', subtitle: '从碎片化工具到统一工作台' },
    {
      layout: 'bullets',
      title: '知识工作者每天在 6 个以上 AI 工具间切换',
      bullets: [
        '模型各有所长，但账号、界面、上下文彼此割裂',
        { text: '文件与代码无法安全地交给 AI 处理', children: ['缺少权限审批', '改错了难以回滚'] },
        '生成的图片、PPT 需要再手动整理',
      ],
      notes: '强调痛点：切换成本与安全顾虑。',
    },
    {
      layout: 'two-column',
      title: '传统方式 vs HuaYe Agent',
      left: { heading: '传统方式', bullets: ['多个网页标签来回复制', '密钥散落各处', '无法操作本地文件'] },
      right: { heading: 'HuaYe Agent', bullets: ['一个输入框切换任意模型', '密钥本地加密存储', '权限可控的本地 Agent'] },
    },
    {
      layout: 'image-text',
      title: '一个输入框，完成所有事情',
      image: { placeholder: '简洁的桌面应用界面，居中的大输入框，柔和的靛蓝紫渐变背景' },
      imagePosition: 'right',
      body: '模型、权限模式、附件都在输入框里就地切换，审批卡片内联在对话流中，不打断思路。',
      bullets: ['Ctrl+K 命令面板直达任何功能', '删除可撤销，告别反复确认'],
    },
    {
      layout: 'chart',
      title: '内测用户周活跃持续增长',
      chart: {
        type: 'line',
        categories: ['第 1 周', '第 2 周', '第 3 周', '第 4 周', '第 5 周', '第 6 周'],
        series: [
          { name: '周活跃用户', values: [120, 180, 260, 340, 460, 590] },
          { name: '付费意向', values: [20, 35, 60, 88, 120, 166] },
        ],
        unit: '人',
      },
      takeaway: '6 周内周活增长近 5 倍，付费意向用户占比稳定在 28% 左右。',
    },
    {
      layout: 'chart',
      title: '用户最常用的能力',
      chart: { type: 'doughnut', categories: ['对话', '编程', '图片', 'PPT', '其他'], series: [{ name: '占比', values: [42, 26, 14, 12, 6] }] },
    },
    {
      layout: 'table',
      title: '版本规划',
      headers: ['版本', '时间', '核心能力'],
      rows: [
        ['M1', '2026 Q4', '多模型对话、首次启动向导'],
        ['M2', '2027 Q1', '本地 Agent、权限与沙箱'],
        ['M3', '2027 Q2', '图片视频生成、PPT 导出'],
      ],
    },
    {
      layout: 'stats',
      title: '内测阶段关键指标',
      stats: [
        { value: '30 秒', label: '首次对话', description: '粘贴 API Key 即可开始' },
        { value: '98%', label: '满意度', description: '来自 312 份问卷' },
        { value: '5×', label: '周活增长', description: '6 周内' },
      ],
    },
    { layout: 'quote', quote: '终于不用在十几个标签页之间来回切换了。', author: '内测用户', role: '独立开发者' },
    { layout: 'closing', title: '谢谢', subtitle: '欢迎加入内测', contact: 'hello@example.com' },
  ],
};
