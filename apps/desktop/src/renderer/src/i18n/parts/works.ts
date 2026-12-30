/** 界面文案分片：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const worksZh = {
  'works.section': '作品类型',
  'works.media': '图片和视频',
  'works.decks': '演示文稿',
  'works.deckCount': '{count} 份',
  'works.slideCount': '{count} 页',
  'works.mediaLoadFailed': '无法读取图片和视频',
  'works.media.emptyDesc': '在会话里生成的图片和视频会出现在这里。',
  'works.decks.emptyDesc': '在会话里做的演示文稿会出现在这里。',
  'works.makeImage': '生成图片',
  'works.makeDeck': '做演示文稿',
  'works.openSession': '打开所在会话',
  'works.exportNamed': '导出 PPTX：{title}',
  'works.exporting': '正在导出…',
  'works.saving': '正在保存…',
} as const;

export const worksEn: Record<keyof typeof worksZh, string> = {
  'works.section': 'Type',
  'works.media': 'Images and videos',
  'works.decks': 'Presentations',
  'works.deckCount': '{count} presentation|{count} presentations',
  'works.slideCount': '{count} slide|{count} slides',
  'works.mediaLoadFailed': 'Couldn’t load images and videos',
  'works.media.emptyDesc': 'Images and videos made in your sessions show up here.',
  'works.decks.emptyDesc': 'Presentations made in your sessions show up here.',
  'works.makeImage': 'Generate an image',
  'works.makeDeck': 'Make a presentation',
  'works.openSession': 'Open session',
  'works.exportNamed': 'Export PPTX: {title}',
  'works.exporting': 'Exporting…',
  'works.saving': 'Saving…',
};
