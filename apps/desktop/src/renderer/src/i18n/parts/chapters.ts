/** 界面文案分片（章节与目录）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const chaptersZh = {
  'chapters.menu': '目录',
  'chapters.command': '跳到这个会话的某一章',
  'chapters.divider': '章节：{title}',
  'tool.mark_chapter.active': '正在标记章节',
  'tool.mark_chapter': '标记章节',
} as const;

export const chaptersEn: Record<keyof typeof chaptersZh, string> = {
  'chapters.menu': 'Chapters',
  'chapters.command': 'Jump to a chapter in this session',
  'chapters.divider': 'Chapter: {title}',
  'tool.mark_chapter.active': 'Marking chapter',
  'tool.mark_chapter': 'Marked chapter',
};
