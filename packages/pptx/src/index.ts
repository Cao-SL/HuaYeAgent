/**
 * @huaye/pptx —— PPT 生成引擎（Node / 浏览器通用，不依赖 React）。
 *
 * 数据流：LLM 工具参数 → {@link validateDeck}（宽容 zod 校验）→ {@link Deck}
 *        → {@link layoutDeck}/{@link layoutSlide}（绝对坐标，英寸）
 *        ├─▶ 渲染进程：`@huaye/pptx/react` 的 `<DeckPreview>` / `<SlideView>`
 *        └─▶ 主进程：{@link exportPptx} 生成 .pptx 字节
 *
 * 主进程（main）常用：`DECK_TOOL_SCHEMA` / `SLIDE_PATCH_SCHEMA`（注册工具）、`validateDeck`、
 * `applyDeckPatch`、`layoutDeck`（取 warnings 回传模型）、`exportPptx`、`DECK_AUTHORING_GUIDE`。
 *
 * 渲染进程（renderer）常用：类型 `Deck` / `Slide`、`listThemes`（主题选择器）、`validateDeck`；
 * 预览组件从 `@huaye/pptx/react` 引入。注意：`exportPptx` 会引入 pptxgenjs，渲染进程不要调用。
 */

import type { Deck } from './schema';
import type { ExportPptxOptions } from './export';
import type { Theme } from './themes';

export * from './schema';

/**
 * 生成 .pptx 文件字节（主进程使用）。
 * 动态加载 pptxgenjs，避免渲染进程仅引用类型/布局时把它打进主包。
 * 也可直接 `import { exportPptx } from '@huaye/pptx/export'`。
 */
export async function exportPptx(deck: Deck, opts: ExportPptxOptions, theme?: Theme): Promise<Uint8Array> {
  const m = await import('./export');
  return m.exportPptx(deck, opts, theme);
}
export {
  BUILTIN_THEMES,
  cssColor,
  listThemes,
  normalizeHex,
  resolveColorToken,
  resolveTheme,
  type ColorToken,
  type DecorKind,
  type DecorShape,
  type HexColor,
  type InversePalette,
  type Theme,
  type ThemeFonts,
  type ThemePalette,
} from './themes';
export {
  layoutDeck,
  layoutSlide,
  SLIDE_H,
  SLIDE_W,
  type Box,
  type ChartElement,
  type ImageElement,
  type LaidOutDeck,
  type LaidOutElement,
  type LaidOutSlide,
  type LayoutContext,
  type ShapeElement,
  type TableElement,
  type TextElement,
  type TextParagraph,
  type TextRole,
} from './layout';
export { countLines, LINE_HEIGHT_FACTOR, textWidthIn } from './text-fit';
export { readImageSize, type ImageSize } from './image-size';
export type { ExportPptxOptions, ResolvedImage } from './export';
export { SAMPLE_DECK } from './sample-deck';
export {
  applyDeckPatch,
  DECK_AUTHORING_GUIDE,
  DECK_TOOL_NAME,
  DECK_TOOL_SCHEMA,
  normalizeDeckInput,
  normalizeSlideInput,
  SLIDE_PATCH_SCHEMA,
  SLIDE_PATCH_TOOL_NAME,
  toPortableJsonSchema,
  validateDeck,
  validateSlide,
  type ValidateResult,
} from './tools';
