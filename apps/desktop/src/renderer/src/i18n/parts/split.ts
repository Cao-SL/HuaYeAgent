/** 界面文案分片：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const splitZh = {
  'split.open': '在分屏中打开',
  'split.openWindow': '在新窗口打开',
  'split.openCurrentInWindow': '在新窗口打开当前会话',
  'split.closeSide': '关闭这一侧',
  'split.close': '关闭分屏（当前这一侧）',
  'split.switch': '切换到另一侧：{title}',
  'split.left': '左侧对话',
  'split.right': '右侧对话',
  'split.panes': '面板',
} as const;

export const splitEn: Record<keyof typeof splitZh, string> = {
  'split.open': 'Open in Split View',
  'split.openWindow': 'Open in New Window',
  'split.openCurrentInWindow': 'Open current session in a new window',
  'split.closeSide': 'Close this side',
  'split.close': 'Close split view (current side)',
  'split.switch': 'Switch to the other side: {title}',
  'split.left': 'Left session',
  'split.right': 'Right session',
  'split.panes': 'Panes',
};
