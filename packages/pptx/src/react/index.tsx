/**
 * @huaye/pptx/react —— 渲染进程用的幻灯片预览组件（只依赖 React，样式为内联 + 作用域 CSS）。
 *
 * - `<SlideView slide theme width />`：单页，按宽度等比缩放 16:9。
 * - `<DeckPreview deck onSlideChange? />`：缩略图栏 + 主视图 + 翻页 + 演示模式（方向键翻页、Esc 退出）。
 *
 * 图片：传入 `resolveImageUrl(ref)` 把 `{assetId}` 映射为可加载的 URL（如自定义协议）；
 * 未解析的引用与 `{placeholder}` 显示占位图。
 */
export { SlideView, type SlideViewProps, type ResolveImageUrl } from './slide-view';
export { DeckPreview, DEFAULT_DECK_PREVIEW_STRINGS, type DeckPreviewProps, type DeckPreviewStrings } from './deck-preview';
export { ChartSvg } from './chart-svg';
