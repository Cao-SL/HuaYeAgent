import type {
  BulletItem,
  ChartSlide,
  ChartSpec,
  Column,
  Deck,
  ImageRef,
  ImageTextSlide,
  Slide,
  SlideLayout,
  StatsSlide,
  TableSlide,
  TwoColumnSlide,
} from './schema';
import { resolveColorToken, resolveTheme, type DecorKind, type HexColor, type Theme } from './themes';
import { fitParagraphs, LINE_HEIGHT_FACTOR, ptToIn, textWidthEm, countLines, type MeasureParagraph } from './text-fit';

/** 画布尺寸（英寸），对应 PowerPoint “宽屏 16:9” */
export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextParagraph {
  text: string;
  /** 最终字号（pt） */
  fontSize: number;
  color: HexColor;
  bold?: boolean;
  /** 0 = 一级，1 = 二级 */
  level: 0 | 1;
  /** 项目符号；indentPt 为悬挂缩进（pt），正文起点 = indentPt × (level + 1) */
  bullet?: { char: string; indentPt: number };
  /** 段后距（pt） */
  spaceAfter: number;
}

export type TextRole =
  | 'title'
  | 'subtitle'
  | 'meta'
  | 'heading'
  | 'body'
  | 'caption'
  | 'number'
  | 'quote'
  | 'quoteMark'
  | 'author'
  | 'statValue'
  | 'statLabel'
  | 'statDesc'
  | 'pageNumber';

export interface TextElement extends Box {
  kind: 'text';
  id: string;
  role: TextRole;
  paragraphs: TextParagraph[];
  fontFace: string;
  fontFamilyCss: string;
  align: 'left' | 'center' | 'right';
  valign: 'top' | 'middle' | 'bottom';
  /** 行距倍数（相对单倍行距；CSS 行高 = lineSpacing × LINE_HEIGHT_FACTOR） */
  lineSpacing: number;
  /** 字间距（pt） */
  charSpacing?: number;
}

export interface ShapeElement extends Box {
  kind: 'shape';
  id: string;
  shape: 'rect' | 'roundRect' | 'ellipse';
  fill: HexColor;
  /** 不透明度 0..1 */
  opacity: number;
  /** roundRect 圆角半径（英寸） */
  radius?: number;
  line?: { color: HexColor; width: number; dash?: boolean };
  /** 装饰/底板，允许与内容叠放（以及超出画布被裁切） */
  decorative: true;
}

export interface ImageElement extends Box {
  kind: 'image';
  id: string;
  ref: ImageRef;
  fit: 'cover';
  /** 无法解析图片时的占位样式 */
  placeholder: { fill: HexColor; border: HexColor; color: HexColor; fontFace: string; fontFamilyCss: string; label: string };
}

export interface ChartElement extends Box {
  kind: 'chart';
  id: string;
  chart: ChartSpec;
  colors: HexColor[];
  textColor: HexColor;
  gridColor: HexColor;
  background: HexColor;
  fontFace: string;
  fontFamilyCss: string;
  /** 轴标签/图例字号（pt） */
  fontSize: number;
}

export interface TableElement extends Box {
  kind: 'table';
  id: string;
  headers: string[];
  rows: string[][];
  /** 各列宽（英寸），合计 = w */
  colW: number[];
  /** 各行高（英寸），首项为表头，合计 = h */
  rowH: number[];
  fontSize: number;
  fontFace: string;
  fontFamilyCss: string;
  /** 单元格内边距（英寸）[上下, 左右] */
  cellPadding: [number, number];
  headerFill: HexColor;
  headerColor: HexColor;
  textColor: HexColor;
  zebraFill: HexColor;
  borderColor: HexColor;
}

export type LaidOutElement = TextElement | ShapeElement | ImageElement | ChartElement | TableElement;

export interface LaidOutSlide {
  layout: SlideLayout;
  background: HexColor;
  /** 绘制顺序即叠放顺序（先画的在下层） */
  elements: LaidOutElement[];
  notes?: string;
  /** 文本溢出等提示，可回传给模型让其精简 */
  warnings: string[];
}

export interface LayoutContext {
  /** 0 基页序号，提供时在内容页绘制页码，并用于 warnings 前缀 */
  index?: number;
  /** 章节页未写 number 时使用的自动序号 */
  sectionNumber?: number;
}

export interface LaidOutDeck {
  theme: Theme;
  slides: LaidOutSlide[];
  warnings: string[];
}

// ---- 版式网格 ----
const MX = 0.75;
const CONTENT_W = SLIDE_W - MX * 2;
const TITLE_BOX: Box = { x: MX, y: 0.38, w: CONTENT_W, h: 0.98 };
const CT = 1.8;
const CB = 6.8;
const PAGE_NO_H = 0.3;
const PAGE_NO_Y = 6.98;

interface ParaSpec {
  text: string;
  scale?: number;
  color: HexColor;
  bold?: boolean;
  bullet?: boolean;
  level?: 0 | 1;
  spaceAfterEm?: number;
}

interface TextSpec {
  role: TextRole;
  box: Box;
  paras: ParaSpec[];
  maxSize: number;
  minSize: number;
  lineSpacing?: number;
  maxLines?: number;
  font?: 'heading' | 'body' | { pptx: string; css: string };
  align?: TextElement['align'];
  valign?: TextElement['valign'];
  charSpacing?: number;
  label?: string;
}

const BULLET_INDENT_EM = 1.2;
const BULLET_CHARS = ['•', '–'] as const;

const ROLE_LABEL: Partial<Record<TextRole, string>> = {
  title: '标题',
  subtitle: '副标题',
  body: '正文',
  heading: '栏标题',
  quote: '引言',
  statValue: '指标数字',
  statLabel: '指标名',
  statDesc: '指标说明',
  caption: '图片说明',
};

class SlideBuilder {
  readonly elements: LaidOutElement[] = [];
  readonly warnings: string[] = [];
  private seq = 0;

  constructor(
    readonly theme: Theme,
    readonly layout: SlideLayout,
    private readonly prefix: string,
  ) {}

  nextId(kind: string): string {
    this.seq += 1;
    return `${this.layout}-${kind}-${this.seq}`;
  }

  warn(msg: string): void {
    this.warnings.push(`${this.prefix}${msg}`);
  }

  decorate(kind: DecorKind): void {
    for (const d of this.theme.decorations[kind]) {
      this.shape({ x: d.x, y: d.y, w: d.w, h: d.h }, d.shape, resolveColorToken(this.theme, d.color), d.opacity ?? 1);
    }
  }

  shape(box: Box, shape: ShapeElement['shape'], fill: HexColor, opacity = 1, extra?: Partial<ShapeElement>): ShapeElement {
    const el: ShapeElement = { kind: 'shape', id: this.nextId('shape'), ...box, shape, fill, opacity, decorative: true, ...extra };
    this.elements.push(el);
    return el;
  }

  card(box: Box): void {
    this.shape(box, 'roundRect', this.theme.colors.surface, 1, { radius: this.theme.cardRadius });
  }

  text(spec: TextSpec): TextElement | null {
    const paras = spec.paras.filter((p) => p.text.trim() !== '');
    if (paras.length === 0) return null;
    const lineSpacing = spec.lineSpacing ?? 1;
    const measure: MeasureParagraph[] = paras.map((p) => ({
      text: p.text,
      scale: p.scale ?? 1,
      indentEm: p.bullet ? BULLET_INDENT_EM * ((p.level ?? 0) + 1) : 0,
      spaceAfterEm: p.spaceAfterEm ?? 0,
    }));
    const fit = fitParagraphs(measure, spec.box, {
      maxSize: spec.maxSize,
      minSize: spec.minSize,
      lineSpacing,
      ...(spec.maxLines !== undefined ? { maxLines: spec.maxLines } : {}),
    });
    if (fit.overflow) {
      const label = spec.label ?? ROLE_LABEL[spec.role] ?? '文字';
      this.warn(`「${label}」文字过多，已缩小到 ${fit.fontSize}pt 仍可能溢出，建议精简或拆页`);
    }
    const base = fit.fontSize;
    const font = spec.font ?? 'body';
    const el: TextElement = {
      kind: 'text',
      id: this.nextId('text'),
      role: spec.role,
      ...spec.box,
      paragraphs: paras.map((p) => {
        const size = round1(base * (p.scale ?? 1));
        const para: TextParagraph = {
          text: p.text,
          fontSize: size,
          color: p.color,
          level: p.level ?? 0,
          spaceAfter: round1(size * (p.spaceAfterEm ?? 0)),
        };
        if (p.bold) para.bold = true;
        if (p.bullet) para.bullet = { char: BULLET_CHARS[p.level ?? 0], indentPt: round1(base * BULLET_INDENT_EM) };
        return para;
      }),
      fontFace: typeof font === 'object' ? font.pptx : font === 'heading' ? this.theme.fonts.heading : this.theme.fonts.body,
      fontFamilyCss: typeof font === 'object' ? font.css : font === 'heading' ? this.theme.fonts.headingCss : this.theme.fonts.bodyCss,
      align: spec.align ?? 'left',
      valign: spec.valign ?? 'top',
      lineSpacing,
    };
    if (spec.charSpacing) el.charSpacing = spec.charSpacing;
    this.elements.push(el);
    return el;
  }

  slideTitle(title: string, box: Box = TITLE_BOX): void {
    this.text({
      role: 'title',
      box,
      paras: [{ text: title, color: this.theme.colors.title, bold: true }],
      maxSize: 30,
      minSize: 20,
      maxLines: 2,
      lineSpacing: 1,
      font: 'heading',
      valign: 'bottom',
      charSpacing: this.theme.titleCharSpacing,
    });
  }

  image(box: Box, ref: ImageRef): void {
    const label = 'placeholder' in ref ? ref.placeholder : 'alt' in ref && ref.alt ? ref.alt : '图片';
    this.elements.push({
      kind: 'image',
      id: this.nextId('image'),
      ...box,
      ref,
      fit: 'cover',
      placeholder: {
        fill: this.theme.colors.surface,
        border: this.theme.colors.border,
        color: this.theme.colors.muted,
        fontFace: this.theme.fonts.body,
        fontFamilyCss: this.theme.fonts.bodyCss,
        label,
      },
    });
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function bulletParas(items: BulletItem[], theme: Theme): ParaSpec[] {
  const out: ParaSpec[] = [];
  items.forEach((item) => {
    if (typeof item === 'string') {
      out.push({ text: item, color: theme.colors.text, bullet: true, level: 0, spaceAfterEm: 0.6 });
      return;
    }
    const children = item.children ?? [];
    out.push({ text: item.text, color: theme.colors.text, bullet: true, level: 0, spaceAfterEm: children.length ? 0.3 : 0.6 });
    children.forEach((c, i) => {
      out.push({
        text: c,
        scale: 0.85,
        color: theme.colors.muted,
        bullet: true,
        level: 1,
        spaceAfterEm: i === children.length - 1 ? 0.7 : 0.3,
      });
    });
  });
  return out;
}

function addPageNumber(b: SlideBuilder, ctx: LayoutContext, x: number, align: 'left' | 'right'): void {
  if (ctx.index === undefined) return;
  b.text({
    role: 'pageNumber',
    box: { x, y: PAGE_NO_Y, w: 1.2, h: PAGE_NO_H },
    paras: [{ text: String(ctx.index + 1).padStart(2, '0'), color: b.theme.colors.muted }],
    maxSize: 11,
    minSize: 11,
    align,
    valign: 'middle',
  });
}

const PAGE_NO_RIGHT_X = SLIDE_W - MX - 1.2;

// ---- 各版式 ----

function layoutTitle(b: SlideBuilder, s: Extract<Slide, { layout: 'title' }>): void {
  const t = b.theme;
  b.decorate('cover');
  b.text({
    role: 'title',
    box: { x: 0.9, y: 1.7, w: 8.6, h: 2.4 },
    paras: [{ text: s.title, color: t.colors.title, bold: true }],
    maxSize: 48,
    minSize: 30,
    maxLines: 3,
    lineSpacing: 1,
    font: 'heading',
    valign: 'bottom',
    charSpacing: t.titleCharSpacing,
  });
  if (s.subtitle) {
    b.text({
      role: 'subtitle',
      box: { x: 0.9, y: 4.5, w: 8.6, h: 1.15 },
      paras: [{ text: s.subtitle, color: t.colors.text }],
      maxSize: 22,
      minSize: 15,
      lineSpacing: 1.1,
    });
  }
  if (s.meta) {
    b.text({
      role: 'meta',
      box: { x: 0.9, y: 6.0, w: 8.6, h: 0.45 },
      paras: [{ text: s.meta, color: t.colors.muted }],
      maxSize: 14,
      minSize: 11,
      maxLines: 1,
      valign: 'middle',
    });
  }
}

function layoutSection(b: SlideBuilder, s: Extract<Slide, { layout: 'section' }>, ctx: LayoutContext): void {
  const inv = b.theme.inverse;
  b.decorate('section');
  const num = s.number ?? ctx.sectionNumber;
  if (num !== undefined) {
    b.text({
      role: 'number',
      box: { x: 1.0, y: 1.55, w: 3.0, h: 1.3 },
      paras: [{ text: String(num).padStart(2, '0'), color: inv.accent, bold: true }],
      maxSize: 72,
      minSize: 48,
      maxLines: 1,
      lineSpacing: 1,
      font: 'heading',
      valign: 'bottom',
    });
  }
  b.text({
    role: 'title',
    box: { x: 1.0, y: 3.0, w: 9.6, h: 1.55 },
    paras: [{ text: s.title, color: inv.title, bold: true }],
    maxSize: 44,
    minSize: 28,
    maxLines: 2,
    lineSpacing: 1,
    font: 'heading',
    charSpacing: b.theme.titleCharSpacing,
  });
  if (s.subtitle) {
    b.text({
      role: 'subtitle',
      box: { x: 1.0, y: 4.7, w: 9.6, h: 1.0 },
      paras: [{ text: s.subtitle, color: inv.text }],
      maxSize: 20,
      minSize: 14,
      lineSpacing: 1.1,
    });
  }
}

function layoutBullets(b: SlideBuilder, s: Extract<Slide, { layout: 'bullets' }>, ctx: LayoutContext): void {
  b.decorate('content');
  b.slideTitle(s.title);
  const simple = s.bullets.length <= 3 && s.bullets.every((x) => typeof x === 'string');
  if (s.bullets.length > 8) b.warn('要点超过 8 条，建议拆成两页');
  b.text({
    role: 'body',
    box: { x: MX, y: CT, w: CONTENT_W, h: CB - CT },
    paras: bulletParas(s.bullets, b.theme),
    maxSize: simple ? 28 : 24,
    minSize: 14,
    lineSpacing: 1.1,
  });
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutColumn(b: SlideBuilder, col: Column, box: Box, side: string): void {
  const t = b.theme;
  if (col.image) {
    let y = box.y;
    if (col.heading) {
      b.text({
        role: 'heading',
        box: { x: box.x, y, w: box.w, h: 0.5 },
        paras: [{ text: col.heading, color: t.colors.title, bold: true }],
        maxSize: 20,
        minSize: 14,
        maxLines: 1,
        valign: 'middle',
        font: 'heading',
      });
      y += 0.65;
    }
    const capH = col.caption ? 0.45 : 0;
    b.image({ x: box.x, y, w: box.w, h: box.y + box.h - y - capH }, col.image);
    if (col.caption) {
      b.text({
        role: 'caption',
        box: { x: box.x, y: box.y + box.h - 0.38, w: box.w, h: 0.38 },
        paras: [{ text: col.caption, color: t.colors.muted }],
        maxSize: 13,
        minSize: 10,
        maxLines: 1,
        align: 'center',
        valign: 'middle',
      });
    }
    if (col.bullets?.length) b.warn(`${side}栏同时包含图片与要点，仅显示图片`);
    return;
  }
  b.card(box);
  const pad = 0.38;
  let y = box.y + 0.3;
  if (col.heading) {
    b.text({
      role: 'heading',
      box: { x: box.x + pad, y, w: box.w - pad * 2, h: 0.55 },
      paras: [{ text: col.heading, color: t.colors.accent, bold: true }],
      maxSize: 22,
      minSize: 15,
      maxLines: 1,
      valign: 'middle',
      font: 'heading',
    });
    y += 0.75;
  }
  if (!col.bullets?.length) {
    b.warn(`${side}栏没有内容（需要 bullets 或 image）`);
    return;
  }
  b.text({
    role: 'body',
    box: { x: box.x + pad, y, w: box.w - pad * 2, h: box.y + box.h - 0.3 - y },
    paras: bulletParas(col.bullets, t),
    maxSize: 20,
    minSize: 12,
    lineSpacing: 1.1,
  });
}

function layoutTwoColumn(b: SlideBuilder, s: TwoColumnSlide, ctx: LayoutContext): void {
  b.decorate('content');
  b.slideTitle(s.title);
  const gap = 0.5;
  const colW = (CONTENT_W - gap) / 2;
  layoutColumn(b, s.left, { x: MX, y: CT, w: colW, h: CB - CT }, '左');
  layoutColumn(b, s.right, { x: MX + colW + gap, y: CT, w: colW, h: CB - CT }, '右');
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutImageText(b: SlideBuilder, s: ImageTextSlide, ctx: LayoutContext): void {
  const t = b.theme;
  const imgW = 5.9;
  const right = s.imagePosition === 'right';
  // 全出血图片：占据整个侧边，比内嵌小图更有冲击力
  b.image({ x: right ? SLIDE_W - imgW : 0, y: 0, w: imgW, h: SLIDE_H }, s.image);
  const x0 = right ? MX : imgW + 0.7;
  const w = right ? SLIDE_W - imgW - 0.7 - MX : SLIDE_W - x0 - MX;
  b.shape({ x: x0, y: 2.32, w: 0.6, h: 0.06 }, 'rect', t.colors.accent);
  b.slideTitle(s.title, { x: x0, y: 0.8, w, h: 1.4 });
  const paras: ParaSpec[] = [];
  if (s.body) paras.push({ text: s.body, color: t.colors.text, spaceAfterEm: 0.9 });
  if (s.bullets?.length) paras.push(...bulletParas(s.bullets, t));
  if (paras.length === 0) b.warn('图文页缺少 body 或 bullets');
  b.text({
    role: 'body',
    box: { x: x0, y: 2.65, w, h: 6.75 - 2.65 },
    paras,
    maxSize: 20,
    minSize: 13,
    lineSpacing: 1.15,
  });
  addPageNumber(b, ctx, right ? MX : SLIDE_W - MX - 1.2, right ? 'left' : 'right');
}

function layoutChart(b: SlideBuilder, s: ChartSlide, ctx: LayoutContext): void {
  const t = b.theme;
  b.decorate('content');
  b.slideTitle(s.title);
  const c = s.chart;
  if ((c.type === 'pie' || c.type === 'doughnut') && c.series.length > 1) {
    b.warn('饼图/环形图只显示第一个数据系列');
  }
  if ((c.type === 'pie' || c.type === 'doughnut') && c.categories.length > 6) {
    b.warn('饼图扇区超过 6 个，建议合并为“其他”');
  }
  const chartW = s.takeaway ? 8.1 : CONTENT_W;
  b.elements.push({
    kind: 'chart',
    id: b.nextId('chart'),
    x: MX,
    y: CT,
    w: chartW,
    h: CB - CT,
    chart: c,
    colors: t.colors.chart,
    textColor: t.colors.muted,
    gridColor: t.colors.border,
    background: t.colors.background,
    fontFace: t.fonts.body,
    fontFamilyCss: t.fonts.bodyCss,
    fontSize: 12,
  });
  if (s.takeaway) {
    const cx = MX + chartW + 0.4;
    const card: Box = { x: cx, y: CT, w: SLIDE_W - MX - cx, h: CB - CT };
    b.card(card);
    const pad = 0.32;
    b.text({
      role: 'body',
      box: { x: card.x + pad, y: card.y + pad, w: card.w - pad * 2, h: card.h - pad * 2 },
      paras: [
        { text: '洞察', color: t.colors.accent, bold: true, scale: 0.75, spaceAfterEm: 0.6 },
        { text: s.takeaway, color: t.colors.text },
      ],
      maxSize: 20,
      minSize: 12,
      lineSpacing: 1.15,
      valign: 'middle',
    });
  }
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutTable(b: SlideBuilder, s: TableSlide, ctx: LayoutContext): void {
  const t = b.theme;
  b.decorate('content');
  b.slideTitle(s.title);
  const n = s.headers.length;
  const rows = s.rows.map((r) => {
    if (r.length !== n) b.warn(`表格行的单元格数（${r.length}）与表头（${n}）不一致，已自动补齐/截断`);
    return Array.from({ length: n }, (_, i) => r[i] ?? '');
  });
  if (rows.length > 10) b.warn('表格超过 10 行，建议拆页或只保留关键行');
  // 列宽按内容长度加权，夹在合理区间，避免某列被挤成一字一行
  const weights = s.headers.map((h, i) => {
    const longest = Math.max(textWidthEm(h), ...rows.map((r) => textWidthEm(r[i] ?? '')));
    return Math.min(Math.max(longest, 3), 16);
  });
  const sum = weights.reduce((a, c) => a + c, 0);
  const colW = weights.map((wt) => round3((wt / sum) * CONTENT_W));
  const drift = CONTENT_W - colW.reduce((a, c) => a + c, 0);
  colW[colW.length - 1] = round3((colW[colW.length - 1] ?? 0) + drift);
  const padY = 0.08;
  const padX = 0.14;
  const availH = CB - CT;
  const measure = (size: number): number[] => {
    const lineH = ptToIn(size) * LINE_HEIGHT_FACTOR;
    const rowOf = (cells: string[]): number =>
      Math.max(...cells.map((c, i) => countLines(c || ' ', (colW[i] ?? 1) - padX * 2, size))) * lineH + padY * 2;
    return [rowOf(s.headers), ...rows.map(rowOf)];
  };
  let size = 18;
  let rowH = measure(size);
  while (rowH.reduce((a, c) => a + c, 0) > availH && size > 10) {
    size -= 1;
    rowH = measure(size);
  }
  let total = rowH.reduce((a, c) => a + c, 0);
  if (total > availH) {
    b.warn(`表格内容过多，已缩小到 ${size}pt 仍放不下，建议拆页`);
    const k = availH / total;
    rowH = rowH.map((h) => h * k);
    total = availH;
  }
  rowH = rowH.map(round3);
  b.elements.push({
    kind: 'table',
    id: b.nextId('table'),
    x: MX,
    y: CT,
    w: CONTENT_W,
    h: round3(rowH.reduce((a, c) => a + c, 0)),
    headers: s.headers,
    rows,
    colW,
    rowH,
    fontSize: size,
    fontFace: t.fonts.body,
    fontFamilyCss: t.fonts.bodyCss,
    cellPadding: [padY, padX],
    headerFill: t.colors.accent,
    headerColor: t.colors.onAccent,
    textColor: t.colors.text,
    zebraFill: t.colors.surface,
    borderColor: t.colors.border,
  });
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutQuote(b: SlideBuilder, s: Extract<Slide, { layout: 'quote' }>, ctx: LayoutContext): void {
  const t = b.theme;
  b.decorate('quote');
  b.text({
    role: 'quoteMark',
    box: { x: 1.3, y: 0.35, w: 1.8, h: 1.75 },
    paras: [{ text: '“', color: t.colors.accent, bold: true }],
    maxSize: 130,
    minSize: 80,
    maxLines: 1,
    lineSpacing: 0.8,
    // 西文衬线体的引号更饱满，Georgia 在 Windows / macOS / Office 中均自带
    font: { pptx: 'Georgia', css: 'Georgia, "Times New Roman", serif' },
    valign: 'top',
  });
  b.text({
    role: 'quote',
    box: { x: 1.9, y: 2.2, w: 9.8, h: 2.9 },
    paras: [{ text: s.quote, color: t.colors.title, bold: true }],
    maxSize: 34,
    minSize: 20,
    lineSpacing: 1.15,
    font: 'heading',
    valign: 'middle',
  });
  const by = [s.author, s.role].filter(Boolean).join(' · ');
  if (by) {
    b.text({
      role: 'author',
      box: { x: 1.9, y: 5.4, w: 9.8, h: 0.5 },
      paras: [{ text: `— ${by}`, color: t.colors.accent }],
      maxSize: 18,
      minSize: 13,
      maxLines: 1,
      valign: 'middle',
    });
  }
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutStats(b: SlideBuilder, s: StatsSlide, ctx: LayoutContext): void {
  const t = b.theme;
  b.decorate('content');
  b.slideTitle(s.title);
  const stats = s.stats.slice(0, 4);
  const n = stats.length;
  const gap = 0.35;
  const cardW = (CONTENT_W - gap * (n - 1)) / n;
  const y = CT + 0.35;
  const h = 3.9;
  const pad = 0.35;
  stats.forEach((st, i) => {
    const x = MX + i * (cardW + gap);
    b.card({ x, y, w: cardW, h });
    const iw = cardW - pad * 2;
    b.text({
      role: 'statValue',
      box: { x: x + pad, y: y + 0.4, w: iw, h: 1.35 },
      paras: [{ text: st.value, color: t.colors.accent, bold: true }],
      maxSize: 54,
      minSize: 24,
      maxLines: 1,
      lineSpacing: 1,
      font: 'heading',
      valign: 'bottom',
    });
    b.text({
      role: 'statLabel',
      box: { x: x + pad, y: y + 1.9, w: iw, h: 0.55 },
      paras: [{ text: st.label, color: t.colors.title, bold: true }],
      maxSize: 20,
      minSize: 13,
      maxLines: 1,
      lineSpacing: 1,
      valign: 'middle',
    });
    if (st.description) {
      b.text({
        role: 'statDesc',
        box: { x: x + pad, y: y + 2.6, w: iw, h: h - 2.6 - 0.3 },
        paras: [{ text: st.description, color: t.colors.muted }],
        maxSize: 15,
        minSize: 11,
        lineSpacing: 1.1,
      });
    }
  });
  addPageNumber(b, ctx, PAGE_NO_RIGHT_X, 'right');
}

function layoutClosing(b: SlideBuilder, s: Extract<Slide, { layout: 'closing' }>): void {
  const inv = b.theme.inverse;
  b.decorate('closing');
  b.text({
    role: 'title',
    box: { x: MX, y: 2.1, w: CONTENT_W, h: 1.8 },
    paras: [{ text: s.title, color: inv.title, bold: true }],
    maxSize: 54,
    minSize: 32,
    maxLines: 2,
    lineSpacing: 1,
    font: 'heading',
    align: 'center',
    valign: 'bottom',
    charSpacing: b.theme.titleCharSpacing,
  });
  if (s.subtitle) {
    b.text({
      role: 'subtitle',
      box: { x: MX, y: 4.25, w: CONTENT_W, h: 0.9 },
      paras: [{ text: s.subtitle, color: inv.text }],
      maxSize: 22,
      minSize: 15,
      align: 'center',
      lineSpacing: 1.1,
    });
  }
  if (s.contact) {
    b.text({
      role: 'meta',
      box: { x: MX, y: 5.35, w: CONTENT_W, h: 0.5 },
      paras: [{ text: s.contact, color: inv.accent }],
      maxSize: 15,
      minSize: 11,
      maxLines: 1,
      align: 'center',
      valign: 'middle',
    });
  }
}

/**
 * 把一页 DSL 排成绝对定位元素（英寸，画布 13.333 × 7.5）。
 * HTML 预览与 PPTX 导出共用这份结果，保证两者一致。
 */
export function layoutSlide(slide: Slide, theme: Theme, ctx: LayoutContext = {}): LaidOutSlide {
  const prefix = ctx.index !== undefined ? `第 ${ctx.index + 1} 页：` : '';
  const b = new SlideBuilder(theme, slide.layout, prefix);
  let background = theme.colors.background;
  switch (slide.layout) {
    case 'title':
      layoutTitle(b, slide);
      break;
    case 'section':
      background = theme.inverse.background;
      layoutSection(b, slide, ctx);
      break;
    case 'bullets':
      layoutBullets(b, slide, ctx);
      break;
    case 'two-column':
      layoutTwoColumn(b, slide, ctx);
      break;
    case 'image-text':
      layoutImageText(b, slide, ctx);
      break;
    case 'chart':
      layoutChart(b, slide, ctx);
      break;
    case 'table':
      layoutTable(b, slide, ctx);
      break;
    case 'quote':
      layoutQuote(b, slide, ctx);
      break;
    case 'stats':
      layoutStats(b, slide, ctx);
      break;
    case 'closing':
      background = theme.inverse.background;
      layoutClosing(b, slide);
      break;
  }
  const out: LaidOutSlide = { layout: slide.layout, background, elements: b.elements, warnings: b.warnings };
  if (slide.notes) out.notes = slide.notes;
  return out;
}

/** 排版整份 Deck：自动页码、章节自动编号，并汇总 warnings。 */
export function layoutDeck(deck: Deck, themeOverride?: Theme): LaidOutDeck {
  const theme = themeOverride ?? resolveTheme(deck.theme);
  let section = 0;
  const slides = deck.slides.map((s, index) => {
    if (s.layout === 'section') section += 1;
    return layoutSlide(s, theme, { index, sectionNumber: section });
  });
  return { theme, slides, warnings: slides.flatMap((s) => s.warnings) };
}
