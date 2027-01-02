/** 界面文案分片（多代理编排）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const orchestrationZh = {
  'tool.orchestrate.active': '正在编排',
  'tool.orchestrate': '编排',

  'orchestration.panel': '编排进度：{title}',
  'orchestration.done': '{done} / {count} 个子代理已完成',
  'orchestration.failed': '{count} 个失败',
  'orchestration.cancelled': '{count} 个已取消',
  'orchestration.stage': '阶段 {n}',
  'orchestration.stage.label': '阶段 {n}：{title}',

  'orchestration.status.pending': '等待',
  'orchestration.status.running': '进行中',
  'orchestration.status.done': '完成',
  'orchestration.status.failed': '失败',
  'orchestration.status.cancelled': '已取消',

  'orchestration.type.explore': '只读',
  'orchestration.type.general': '可改文件',

  'orchestration.starting': '正在开始',
  'orchestration.step': '第 {n} 步',
  'orchestration.step.action': '第 {n} 步 · {action}',
  'orchestration.result': '结论',
  'orchestration.result.label': '结论：{label}',
} as const;

export const orchestrationEn: Record<keyof typeof orchestrationZh, string> = {
  'tool.orchestrate.active': 'Orchestrating',
  'tool.orchestrate': 'Orchestrated',

  'orchestration.panel': 'Orchestration progress: {title}',
  'orchestration.done': '{done} of {count} subagent done|{done} of {count} subagents done',
  'orchestration.failed': '{count} failed',
  'orchestration.cancelled': '{count} cancelled',
  'orchestration.stage': 'Stage {n}',
  'orchestration.stage.label': 'Stage {n}: {title}',

  'orchestration.status.pending': 'Waiting',
  'orchestration.status.running': 'Running',
  'orchestration.status.done': 'Done',
  'orchestration.status.failed': 'Failed',
  'orchestration.status.cancelled': 'Cancelled',

  'orchestration.type.explore': 'Read-only',
  'orchestration.type.general': 'Can edit files',

  'orchestration.starting': 'Starting',
  'orchestration.step': 'Step {n}',
  'orchestration.step.action': 'Step {n} · {action}',
  'orchestration.result': 'Result',
  'orchestration.result.label': 'Result: {label}',
};
