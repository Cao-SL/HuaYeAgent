import PptxGenJS from 'pptxgenjs';
import type { Deck, ImageRef } from './schema';
import { layoutDeck, SLIDE_H, SLIDE_W, type ChartElement, type ImageElement, type TableElement, type TextElement } from './layout';
import { readImageSize } from './image-size';
import { resolveTheme, type Theme } from './themes';

export interface ResolvedImage {
  /** base64（不含 data: 前缀） */
  data: string;
  mimeType: string;
}

export interface ExportPptxOptions {
  /**
   * 把图片引用解析为 base64 数据（主进程从 assets 目录读取或下载 URL）。
   * 返回 null 时导出为占位图。`{ placeholder }` 引用不会调用此函数。
   */
  resolveImage: (ref: ImageRef) => Promise<ResolvedImage | null>;
  author?: string;
  company?: string;
}

type PptxSlide = PptxGenJS.Slide;

const BULLET_CODES: Record<string, string> = { '•': '2022', '–': '2013' };

function refKey(ref: ImageRef): string | null {
  if ('assetId' in ref) return `asset:${ref.assetId}`;
  if ('url' in ref) return `url:${ref.url}`;
  return null;
}

function transparency(opacity: number): number | undefined {
  return opacity >= 1 ? undefined : Math.round((1 - opacity) * 100);
}

function addText(slide: PptxSlide, el: TextElement): void {
  const runs: PptxGenJS.TextProps[] = el.paragraphs.map((p, i) => {
    const options: PptxGenJS.TextPropsOptions = {
      fontSize: p.fontSize,
      color: p.color,
      bold: p.bold ?? false,
      breakLine: i < el.paragraphs.length - 1,
      paraSpaceAfter: p.spaceAfter,
      align: el.align,
    };
    if (p.bullet) {
      options.bullet = { characterCode: BULLET_CODES[p.bullet.char] ?? '2022', indent: p.bullet.indentPt };
      if (p.level > 0) options.indentLevel = p.level;
    }
    return { text: p.text, options };
  });
  const opts: PptxGenJS.TextPropsOptions = {
    x: el.x,
    y: el.y,
    w: el.w,
    h: el.h,
    fontFace: el.fontFace,
    align: el.align,
    valign: el.valign,
    margin: 0,
    lineSpacingMultiple: el.lineSpacing,
    fit: 'none',
    wrap: true,
  };
  if (el.charSpacing) opts.charSpacing = el.charSpacing;
  slide.addText(runs, opts);
}

function addImage(pptx: PptxGenJS, slide: PptxSlide, el: ImageElement, img: ResolvedImage | null): void {
  if (img) {
    const size = readImageSize(img.data);
    const data = `${img.mimeType};base64,${img.data}`;
    if (size && size.width > 0 && size.height > 0) {
      // pptxgenjs 用 w/h 推断原图比例，再按 sizing 框裁切
      slide.addImage({
        data,
        x: el.x,
        y: el.y,
        w: el.w,
        h: (el.w * size.height) / size.width,
        sizing: { type: 'cover', w: el.w, h: el.h },
      });
    } else {
      slide.addImage({ data, x: el.x, y: el.y, w: el.w, h: el.h });
    }
    return;
  }
  const ph = el.placeholder;
  slide.addShape(pptx.ShapeType.rect, {
    x: el.x,
    y: el.y,
    w: el.w,
    h: el.h,
    fill: { color: ph.fill },
    line: { color: ph.border, width: 1, dashType: 'dash' },
  });
  slide.addText(
    [
      { text: '图片占位', options: { fontSize: 12, color: ph.color, bold: true, breakLine: true, paraSpaceAfter: 4 } },
      { text: ph.label, options: { fontSize: 14, color: ph.color } },
    ],
    {
      x: el.x + 0.3,
      y: el.y + 0.3,
      w: Math.max(el.w - 0.6, 0.5),
      h: Math.max(el.h - 0.6, 0.5),
      fontFace: ph.fontFace,
      align: 'center',
      valign: 'middle',
      margin: 0,
      fit: 'none',
    },
  );
}

function addChart(pptx: PptxGenJS, slide: PptxSlide, el: ChartElement): void {
  const c = el.chart;
  const round = c.type === 'pie' || c.type === 'doughnut';
  const series = round ? c.series.slice(0, 1) : c.series;
  const data = series.map((s, i) => ({
    name: s.name || (series.length > 1 ? `系列 ${i + 1}` : '数值'),
    labels: c.categories,
    values: s.values,
  }));
  const typeMap = {
    bar: pptx.ChartType.bar,
    line: pptx.ChartType.line,
    pie: pptx.ChartType.pie,
    doughnut: pptx.ChartType.doughnut,
  } as const;
  const fs = el.fontSize;
  const opts: PptxGenJS.IChartOpts = {
    x: el.x,
    y: el.y,
    w: el.w,
    h: el.h,
    chartColors: el.colors,
    showLegend: round || series.length > 1,
    legendPos: round ? 'r' : 'b',
    legendFontSize: fs,
    legendColor: el.textColor,
    legendFontFace: el.fontFace,
    dataLabelColor: round ? 'FFFFFF' : el.textColor,
    dataLabelFontSize: fs - 1,
    dataLabelFontFace: el.fontFace,
  };
  if (round) {
    Object.assign(opts, {
      showPercent: c.showValues !== false,
      showValue: false,
      showLeaderLines: false,
      dataLabelPosition: 'ctr',
      holeSize: c.type === 'doughnut' ? 58 : undefined,
      firstSliceAng: 0,
      dataBorder: { pt: 1.5, color: el.background },
    } satisfies PptxGenJS.IChartOpts);
  } else {
    Object.assign(opts, {
      catAxisLabelColor: el.textColor,
      catAxisLabelFontSize: fs,
      catAxisLabelFontFace: el.fontFace,
      valAxisLabelColor: el.textColor,
      valAxisLabelFontSize: fs,
      valAxisLabelFontFace: el.fontFace,
      catAxisLineShow: true,
      valAxisLineShow: false,
      valGridLine: { color: el.gridColor, size: 0.75 },
      catGridLine: { style: 'none' },
      showValue: c.showValues === true,
      dataLabelPosition: c.type === 'bar' ? 'outEnd' : 't',
    } satisfies PptxGenJS.IChartOpts);
    if (c.type === 'bar') Object.assign(opts, { barDir: 'col', barGapWidthPct: 70 } satisfies PptxGenJS.IChartOpts);
    if (c.type === 'line') {
      Object.assign(opts, { lineSize: 2.5, lineDataSymbol: 'circle', lineDataSymbolSize: 7 } satisfies PptxGenJS.IChartOpts);
    }
    if (c.unit) {
      Object.assign(opts, {
        showValAxisTitle: true,
        valAxisTitle: c.unit,
        valAxisTitleColor: el.textColor,
        valAxisTitleFontSize: fs,
        valAxisTitleFontFace: el.fontFace,
      } satisfies PptxGenJS.IChartOpts);
    }
  }
  slide.addChart(typeMap[c.type], data, opts);
}

function addTable(slide: PptxSlide, el: TableElement): void {
  const margin: [number, number, number, number] = [el.cellPadding[0], el.cellPadding[1], el.cellPadding[0], el.cellPadding[1]];
  const none: PptxGenJS.BorderProps = { type: 'none' };
  const bottom: PptxGenJS.BorderProps = { type: 'solid', pt: 0.75, color: el.borderColor };
  const header: PptxGenJS.TableRow = el.headers.map((h) => ({
    text: h,
    options: { bold: true, color: el.headerColor, fill: { color: el.headerFill }, border: [none, none, none, none], margin },
  }));
  const body: PptxGenJS.TableRow[] = el.rows.map((r, ri) =>
    r.map((cell) => {
      const options: PptxGenJS.TableCellProps = { color: el.textColor, border: [none, none, bottom, none], margin };
      if (ri % 2 === 1) options.fill = { color: el.zebraFill };
      return { text: cell, options };
    }),
  );
  slide.addTable([header, ...body], {
    x: el.x,
    y: el.y,
    w: el.w,
    colW: el.colW,
    rowH: el.rowH,
    fontFace: el.fontFace,
    fontSize: el.fontSize,
    valign: 'middle',
    autoPage: false,
  });
}

async function toUint8Array(out: string | ArrayBuffer | Blob | Uint8Array): Promise<Uint8Array> {
  if (out instanceof Uint8Array) return out;
  if (out instanceof ArrayBuffer) return new Uint8Array(out);
  if (typeof Blob !== 'undefined' && out instanceof Blob) return new Uint8Array(await out.arrayBuffer());
  throw new Error('pptxgenjs 返回了未预期的输出类型');
}

/**
 * 生成 .pptx 文件字节（主进程使用）。
 * 基于与预览相同的 {@link layoutDeck} 结果，图表为原生图表（可在 PowerPoint 中编辑数据），包含演讲者备注。
 */
export async function exportPptx(deck: Deck, opts: ExportPptxOptions, theme?: Theme): Promise<Uint8Array> {
  const laid = layoutDeck(deck, theme ?? resolveTheme(deck.theme));
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'HUAYE_WIDE', width: SLIDE_W, height: SLIDE_H });
  pptx.layout = 'HUAYE_WIDE';
  pptx.title = deck.title;
  if (opts.author) pptx.author = opts.author;
  if (opts.company) pptx.company = opts.company;
  pptx.theme = { headFontFace: laid.theme.fonts.heading, bodyFontFace: laid.theme.fonts.body };

  // 同一图片只解析一次；解析失败退化为占位，不让单张图片阻断整份导出
  const cache = new Map<string, Promise<ResolvedImage | null>>();
  const resolve = (ref: ImageRef): Promise<ResolvedImage | null> => {
    const key = refKey(ref);
    if (!key) return Promise.resolve(null);
    let p = cache.get(key);
    if (!p) {
      p = opts.resolveImage(ref).catch(() => null);
      cache.set(key, p);
    }
    return p;
  };

  for (const ls of laid.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: ls.background };
    for (const el of ls.elements) {
      switch (el.kind) {
        case 'shape': {
          const shapeType =
            el.shape === 'ellipse' ? pptx.ShapeType.ellipse : el.shape === 'roundRect' ? pptx.ShapeType.roundRect : pptx.ShapeType.rect;
          const t = transparency(el.opacity);
          const props: PptxGenJS.ShapeProps = {
            x: el.x,
            y: el.y,
            w: el.w,
            h: el.h,
            fill: t === undefined ? { color: el.fill } : { color: el.fill, transparency: t },
            line: el.line ? { color: el.line.color, width: el.line.width } : { type: 'none' },
          };
          if (el.shape === 'roundRect' && el.radius) props.rectRadius = el.radius;
          slide.addShape(shapeType, props);
          break;
        }
        case 'text':
          addText(slide, el);
          break;
        case 'image':
          addImage(pptx, slide, el, await resolve(el.ref));
          break;
        case 'chart':
          addChart(pptx, slide, el);
          break;
        case 'table':
          addTable(slide, el);
          break;
      }
    }
    if (ls.notes) slide.addNotes(ls.notes);
  }

  return toUint8Array(await pptx.write({ outputType: 'uint8array', compression: true }));
}
