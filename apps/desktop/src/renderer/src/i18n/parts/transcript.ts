/** 界面文案分片（对话区）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const transcriptZh = {
  // 工具调用摘要：各段用分隔符拼成一句，如「读取 3 个文件，搜索 2 次」
  'transcript.count.read': '读取 {count} 个文件',
  'transcript.count.search': '搜索 {count} 次',
  'transcript.count.edit': '编辑 {count} 个文件',
  'transcript.count.run': '运行 {count} 条命令',
  'transcript.count.web': '访问网页 {count} 次',
  'transcript.count.other': '调用 {count} 个工具',
  'transcript.separator': '，',
  'transcript.current': '{step}…',
  'transcript.failed': '{count} 个失败',
  'transcript.viewChanges': '查看改动',
  'transcript.revert': '撤销本轮',
  'transcript.revertHint': '把这一轮改过的文件恢复原样',
  'transcript.revertLater': '撤销本轮及之后的改动',
  'transcript.revertLaterHint': '之后的轮次也改过文件，会一起恢复',
} as const;

export const transcriptEn: Record<keyof typeof transcriptZh, string> = {
  'transcript.count.read': 'read {count} file|read {count} files',
  'transcript.count.search': 'searched {count} time|searched {count} times',
  'transcript.count.edit': 'edited {count} file|edited {count} files',
  'transcript.count.run': 'ran {count} command|ran {count} commands',
  'transcript.count.web': 'used the web {count} time|used the web {count} times',
  'transcript.count.other': 'used {count} tool|used {count} tools',
  'transcript.separator': ', ',
  'transcript.current': '{step}…',
  'transcript.failed': '{count} failed',
  'transcript.viewChanges': 'View changes',
  'transcript.revert': 'Undo this turn',
  'transcript.revertHint': 'Restores the files changed in this turn',
  'transcript.revertLater': 'Undo this and later changes',
  'transcript.revertLaterHint': 'Later turns also changed files and will be undone too',
};
