/** 界面文案分片（费用估算与按用途）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const usageCostZh = {
  'usage.cost': '估算费用',
  'usage.cost.short': '估算费用',
  'usage.cost.hint': '按官方公开价估算，第三方服务的实际收费可能不同',
  'usage.cost.none': '模型没有价格，无法估算',
  'usage.cost.incomplete': '不完整',
  'usage.cost.partial': '部分请求的模型没有价格，未计入',
  'usage.cost.partial.text': '{amount}（部分请求的模型没有价格，未计入）',
  'usage.cost.note':
    '费用按官方公开价估算，第三方服务的实际收费可能不同；图片、视频、语音不含在内。「—」表示模型没有价格。',

  'usage.byKind': '按用途',
  'usage.kind': '用途',
  'usage.kind.share': '占总 token',
  'usage.kind.chat': '对话',
  'usage.kind.subagent': '子代理',
  'usage.kind.title': '生成标题',
  'usage.kind.review': '自动审核',
  'usage.kind.compact': '压缩上下文',
  'usage.kind.quick': '建议与旁聊',
} as const;

export const usageCostEn: Record<keyof typeof usageCostZh, string> = {
  'usage.cost': 'Estimated cost',
  'usage.cost.short': 'Est. cost',
  'usage.cost.hint': 'Estimated from official list prices. Third-party providers may charge differently',
  'usage.cost.none': 'No price for this model, can’t estimate',
  'usage.cost.incomplete': 'Incomplete',
  'usage.cost.partial': 'Some requests used models without a price and aren’t counted',
  'usage.cost.partial.text': '{amount} (some requests used models without a price and aren’t counted)',
  'usage.cost.note':
    'Costs are estimated from official list prices. Third-party providers may charge differently. Images, video and speech aren’t included. “—” means the model has no price.',

  'usage.byKind': 'By purpose',
  'usage.kind': 'Purpose',
  'usage.kind.share': 'Share of tokens',
  'usage.kind.chat': 'Chat',
  'usage.kind.subagent': 'Subagents',
  'usage.kind.title': 'Chat titles',
  'usage.kind.review': 'Auto review',
  'usage.kind.compact': 'Context compaction',
  'usage.kind.quick': 'Hints and side chat',
};
