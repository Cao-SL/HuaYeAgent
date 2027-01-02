/** 界面文案分片（自动权限模式）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const autoModeZh = {
  'mode.smart': '自动',
  'mode.smart.desc': '规则拿不准的由 AI 判断：安全的直接做，有风险的拦下',
  'mode.smart.detail': '自动修改工作区文件和执行安全命令，其余由 AI 判断：安全的直接做，有风险的拦下。AI 可能判断错',
  'scheduled.modeHint.smart': '项目内的修改和安全命令自动进行；其他操作由 AI 判断，有风险的拦下。判断不了或连续拦下几次时，会停下来等你批准。',

  'autoMode.reviewing': '正在审核…',
  'autoMode.allowed': '已自动放行',
  'autoMode.blocked': '已拦下',
  'autoMode.reason': '自动审核：{reason}',
  'autoMode.blockedCount': '拦下 {count} 个',

  'autoMode.settings.title': '自动模式',
  'autoMode.settings.desc':
    '用「自动」模式时，规则拿不准的操作先交给 AI 判断：安全的直接做；有风险的不做，并把原因告诉对话里的 AI；判断不了的再问你。AI 可能判断错。危险命令的黑名单照旧生效。想每一步都自己看，就用「手动」。',
  'autoMode.settings.model': '审核用的模型',
  'autoMode.settings.model.desc': '每次审核会多一次模型调用；选一个小而快的模型可以省时间和费用',
  'autoMode.settings.follow': '跟随对话的模型',
  'autoMode.settings.missing': '所选模型不可用',
} as const;

export const autoModeEn: Record<keyof typeof autoModeZh, string> = {
  'mode.smart': 'Auto',
  'mode.smart.desc': 'AI judges what the rules can’t settle: safe actions run, risky ones are blocked',
  'mode.smart.detail':
    'Edits workspace files and runs safe commands automatically. AI judges the rest: safe actions run, risky ones are blocked. AI can get it wrong',
  'scheduled.modeHint.smart':
    'Edits in the project and safe commands go ahead. AI judges anything else and blocks what looks risky. If it can’t tell, or blocks several in a row, the run stops and waits for your approval.',

  'autoMode.reviewing': 'Reviewing…',
  'autoMode.allowed': 'Auto-approved',
  'autoMode.blocked': 'Blocked',
  'autoMode.reason': 'Auto review: {reason}',
  'autoMode.blockedCount': '{count} blocked',

  'autoMode.settings.title': 'Auto Mode',
  'autoMode.settings.desc':
    'In Auto mode, AI judges the actions the rules can’t settle. Safe ones run. Risky ones don’t, and the AI in the chat is told why. If it can’t tell, you’re asked. AI can get it wrong. The safety blocklist still applies. To check every step yourself, use Manual.',
  'autoMode.settings.model': 'Review model',
  'autoMode.settings.model.desc': 'Each review adds one model call. A small, fast model saves time and money',
  'autoMode.settings.follow': 'Same as the chat’s model',
  'autoMode.settings.missing': 'Selected model unavailable',
};
