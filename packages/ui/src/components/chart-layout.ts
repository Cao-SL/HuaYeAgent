import type { ChartSpec } from '@huaye/shared';
import { textWidth, tickFormatter, truncateText, type CompactUnit } from './chart-format';

/** 图表的几何计算：输入数据和宽度，输出坐标。不碰 DOM，方便对着极端数据写测试。 */

const FONT = 12;
/** 相邻两个标签之间至少留的空 */
const LABEL_GAP = 10;
const TILT = (40 * Math.PI) / 180;

/**
 * 画图用的数值。太大时求和、相减会溢出成 Infinity，太小时取对数会得到 0，都会让坐标变成 NaN；
 * 收进这个范围只影响画出来的位置，提示和表格里仍是原始数字。
 */
function drawable(value: number): number {
  if (Math.abs(value) < 1e-290) return 0;
  return Math.max(-1e290, Math.min(1e290, value));
}

/** 「好看」的刻度：间隔是 1、2、5 乘以 10 的幂，首尾两个刻度把数据包在里面 */
export function niceTicks(min: number, max: number, target: number): number[] {
  const raw = (max - min) / Math.max(1, target);
  if (!Number.isFinite(raw) || raw <= 0) return [0, 1];
  const power = 10 ** Math.floor(Math.log10(raw));
  const ratio = raw / power;
  const step = (ratio <= 1 + 1e-9 ? 1 : ratio <= 2 + 1e-9 ? 2 : ratio <= 5 + 1e-9 ? 5 : 10) * power;
  const from = Math.floor(min / step + 1e-9);
  // 用个数来循环，不用数值累加：数值很大时加一个间隔可能等于没加，会停不下来
  const count = Math.max(1, Math.min(target + 2, Math.ceil(max / step - 1e-9) - from));
  return Array.from({ length: count + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)) || 0);
}

/** 数值轴的范围。柱和面积用长度表示大小，必须从 0 开始；折线只在离 0 不远时才带上 0 */
export function valueDomain(extent: readonly [number, number] | null, fromZero: boolean): [number, number] {
  if (!extent) return [0, 1];
  let [min, max] = extent;
  const size = Math.max(Math.abs(min), Math.abs(max));
  const range = max - min;
  if (size === 0) return [0, 1];
  // 全都相等，或差别小到浮点数已经分不清：从 0 画起，不去放大误差
  const flat = range <= size * 1e-9;
  if (fromZero || flat || range >= Math.min(Math.abs(min), Math.abs(max))) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  return [min, max];
}

/** 每个系列在每个类别上的起止值。不堆叠时都从 0 起；堆叠时正数往上叠、负数往下叠 */
export function stackRanges(series: ReadonlyArray<{ values: ReadonlyArray<number | null> }>, stacked: boolean): Array<Array<[number, number] | null>> {
  const up: number[] = [];
  const down: number[] = [];
  return series.map((s) =>
    s.values.map((raw, i) => {
      if (raw === null) return null;
      const v = drawable(raw);
      if (!stacked) return [0, v];
      const side = v < 0 ? down : up;
      const start = side[i] ?? 0;
      side[i] = start + v;
      return [start, start + v];
    }),
  );
}

export interface ChartTick {
  value: number;
  pos: number;
  text: string;
}
export interface CategoryLabel {
  index: number;
  x: number;
  y: number;
  text: string;
}
export interface ChartBar {
  series: number;
  index: number;
  path: string;
}
export interface ChartPoint {
  index: number;
  x: number;
  y: number;
  /** 面积图下边缘的位置 */
  base: number;
}
export interface ChartLine {
  series: number;
  /** 遇到没有数据的点就断开，每段单独一条 */
  segments: ChartPoint[][];
  /** 要画出点形的位置：点多时隔几个画一个，前后都断开的孤立点必画，否则看不见 */
  markers: ChartPoint[];
}
export interface AxisLayout {
  width: number;
  height: number;
  plot: { x: number; y: number; width: number; height: number };
  horizontal: boolean;
  ticks: ChartTick[];
  /** 零线的位置（横向图是 x，其余是 y）；零不在范围内时没有 */
  zero: number | null;
  /** 有负值时零线在图中间，要画得更清楚 */
  hasNegative: boolean;
  /** 每个类别的中心，和类别之间的间隔 */
  centers: number[];
  slot: number;
  labels: CategoryLabel[];
  tilted: boolean;
  bars: ChartBar[];
  lines: ChartLine[];
  valueCaption: { x: number; y: number; text: string } | null;
  categoryCaption: { x: number; y: number; text: string } | null;
}

const px = (n: number): string => String(Math.round(n * 100) / 100);

/** 从零线往外长的一根柱：外端两个角是圆的，贴着零线的一端是直的 */
export function barPath(x: number, y: number, w: number, h: number, end: 'up' | 'down' | 'left' | 'right' | null): string {
  const vertical = end === 'up' || end === 'down';
  const r = end ? Math.min(4, (vertical ? w : h) / 2, vertical ? h : w) : 0;
  const [tl, tr, br, bl] = [end === 'up' || end === 'left', end === 'up' || end === 'right', end === 'down' || end === 'right', end === 'down' || end === 'left'].map((on) => (on ? r : 0)) as [
    number,
    number,
    number,
    number,
  ];
  const corner = (radius: number, dx: number, dy: number): string => (radius > 0 ? `a${px(radius)} ${px(radius)} 0 0 1 ${px(dx * radius)} ${px(dy * radius)}` : '');
  return (
    `M${px(x + tl)} ${px(y)}H${px(x + w - tr)}${corner(tr, 1, 1)}V${px(y + h - br)}${corner(br, -1, 1)}` +
    `H${px(x + bl)}${corner(bl, -1, -1)}V${px(y + tl)}${corner(tl, 1, -1)}Z`
  );
}

/** 横轴标签：放得下就平放；放不下时，每格够宽就截断，还容得下一行字的高度就倾斜，再密就隔几个显示一个 */
export function categoryLabels(texts: readonly string[], centers: readonly number[], slot: number, width: number, y: number): { labels: CategoryLabel[]; tilted: boolean; height: number } {
  const widest = Math.max(...texts.map((t) => textWidth(t, FONT)));
  // 单独一个类别时没有邻居，可以用满整个宽度
  const room = texts.length === 1 ? width : slot;
  if (widest + LABEL_GAP > room && slot >= 22 && slot < 110) {
    let height = 0;
    const labels = texts.map((full, index) => {
      const x = centers[index]! + 4;
      // 斜着往左下伸，最左边几个不能伸出图外
      const text = truncateText(full, Math.min(104, (x - 2) / Math.cos(TILT)), FONT);
      height = Math.max(height, textWidth(text, FONT) * Math.sin(TILT));
      return { index, x, y: y + 12, text };
    });
    return { labels, tilted: true, height: height + 20 };
  }
  const max = texts.length === 1 ? width - 8 : Math.max(slot - LABEL_GAP, 110);
  const shown = texts.map((t) => truncateText(t, max, FONT));
  const every = texts.length === 1 ? 1 : Math.max(1, Math.ceil((Math.max(...shown.map((t) => textWidth(t, FONT))) + LABEL_GAP) / slot - 1e-9));
  const labels: CategoryLabel[] = [];
  let right = -Infinity;
  for (let index = 0; index < texts.length; index += every) {
    const text = shown[index]!;
    const half = textWidth(text, FONT) / 2;
    const x = Math.max(half, Math.min(width - half, centers[index]!));
    // 首尾的标签可能为了不出界往里挪过，再查一次有没有压到前一个
    if (x - half < right + LABEL_GAP / 2) continue;
    right = x + half;
    labels.push({ index, x, y: y + 16, text });
  }
  return { labels, tilted: false, height: 24 };
}

export interface AxisLayoutOptions {
  units: readonly CompactUnit[];
  valueCaption: string;
  categoryCaption: string;
}

/** 柱、折线、面积图的布局 */
export function layoutAxisChart(spec: ChartSpec, outerWidth: number, options: AxisLayoutOptions): AxisLayout {
  const width = Math.max(200, Math.floor(outerWidth));
  const count = spec.labels.length;
  const isBar = spec.type === 'bar';
  const horizontal = isBar && spec.horizontal === true;
  const stacked = spec.stacked === true && spec.type !== 'line';
  const ranges = stackRanges(spec.series, stacked);
  const ends = ranges.flat().flatMap((r) => (r ? (spec.type === 'line' ? [r[1]] : r) : []));
  const extent = ends.length > 0 ? ([Math.min(...ends), Math.max(...ends)] as const) : null;
  const [min, max] = valueDomain(extent, spec.type !== 'line');
  const captionHeight = 20;
  const top = 8 + (!horizontal && options.valueCaption ? captionHeight : 0);

  const buildTicks = (target: number): { values: number[]; texts: string[] } => {
    const values = niceTicks(min, max, target);
    const format = tickFormatter(values, spec.unit, options.units);
    return { values, texts: values.map(format) };
  };

  const base = { width, horizontal, hasNegative: min < 0 };
  if (horizontal) {
    const longest = Math.max(...spec.labels.map((l) => textWidth(l, FONT)));
    const left = Math.ceil(Math.min(longest, width * 0.36, 160)) + 10;
    const perRow = stacked ? 1 : spec.series.length;
    // 类别越多每行越矮，总高封顶，免得一张图占满几屏
    const height = Math.max(96, Math.min(560, count * Math.min(56, 16 + perRow * 12)));
    let right = 12;
    let ticks = buildTicks(5);
    for (let target = 5; target >= 1; target--) {
      ticks = buildTicks(target);
      const widest = Math.max(...ticks.texts.map((t) => textWidth(t, FONT)));
      right = Math.max(12, Math.ceil(textWidth(ticks.texts.at(-1)!, FONT) / 2));
      if (widest + LABEL_GAP <= (width - left - right) / (ticks.values.length - 1)) break;
    }
    const plot = { x: left, y: top, width: width - left - right, height };
    const scale = valueScale(ticks.values, plot.x, plot.width);
    const slot = height / count;
    const centers = spec.labels.map((_, i) => plot.y + slot * (i + 0.5));
    const every = Math.max(1, Math.ceil(16 / slot));
    const labels = spec.labels.flatMap((text, index) => (index % every === 0 ? [{ index, x: left - 8, y: centers[index]!, text: truncateText(text, left - 10, FONT) }] : []));
    const bottom = plot.y + height + 24;
    return {
      ...base,
      height: bottom + (options.valueCaption ? captionHeight : 0),
      plot,
      ticks: ticks.values.map((value, i) => ({ value, pos: scale(value), text: ticks.texts[i]! })),
      zero: scale(0),
      centers,
      slot,
      labels,
      tilted: false,
      bars: layoutBars(ranges, centers, slot, scale, stacked, true),
      lines: [],
      valueCaption: options.valueCaption ? { x: plot.x + plot.width / 2, y: bottom + 12, text: truncateText(options.valueCaption, plot.width, FONT) } : null,
      // 横向图的类别名就写在左边，不再另外占一行标题；数据表的列名里仍有
      categoryCaption: null,
    };
  }

  const ticks = buildTicks(width < 420 ? 4 : 5);
  const tickWidth = Math.max(...ticks.texts.map((t) => textWidth(t, FONT)));
  const widest = Math.max(...spec.labels.map((l) => textWidth(l, FONT)));
  // 折线的首尾两点贴着绘图区边缘，标签有一半在外面，要给它留出位置
  const overhang = isBar || count === 1 ? 0 : Math.min(48, widest / 2);
  const left = Math.ceil(Math.max(tickWidth + 10, overhang));
  const right = Math.ceil(Math.max(isBar ? 4 : 10, overhang));
  const plot = { x: left, y: top, width: width - left - right, height: width < 420 ? 190 : 220 };
  const scale = valueScale(ticks.values, plot.y + plot.height, -plot.height);
  const slot = isBar || count === 1 ? plot.width / count : plot.width / (count - 1);
  const centers = spec.labels.map((_, i) => plot.x + slot * (isBar || count === 1 ? i + 0.5 : i));
  const labelled = categoryLabels(spec.labels, centers, slot, width, plot.y + plot.height);
  const bottom = plot.y + plot.height + labelled.height;
  const zeroShown = ticks.values[0]! <= 0 && ticks.values.at(-1)! >= 0;
  return {
    ...base,
    height: Math.ceil(bottom + (options.categoryCaption ? captionHeight : 0)),
    plot,
    ticks: ticks.values.map((value, i) => ({ value, pos: scale(value), text: ticks.texts[i]! })),
    zero: zeroShown ? scale(0) : null,
    centers,
    slot,
    labels: labelled.labels,
    tilted: labelled.tilted,
    bars: isBar ? layoutBars(ranges, centers, slot, scale, stacked, false) : [],
    lines: isBar ? [] : ranges.map((row, series) => layoutLine(row, series, centers, slot, scale)),
    valueCaption: options.valueCaption ? { x: 0, y: 12, text: truncateText(options.valueCaption, width, FONT) } : null,
    categoryCaption: options.categoryCaption ? { x: plot.x + plot.width / 2, y: bottom + 12, text: truncateText(options.categoryCaption, plot.width, FONT) } : null,
  };
}

function valueScale(ticks: readonly number[], start: number, length: number): (value: number) => number {
  const from = ticks[0]!;
  const span = ticks.at(-1)! - from || 1;
  return (value) => start + Math.max(0, Math.min(1, (value - from) / span)) * length;
}

function layoutBars(ranges: ReturnType<typeof stackRanges>, centers: readonly number[], slot: number, scale: (v: number) => number, stacked: boolean, horizontal: boolean): ChartBar[] {
  const columns = stacked ? 1 : ranges.length;
  const usable = slot * (slot < 12 ? 0.84 : 0.72);
  const gap = columns === 1 ? 0 : usable / columns >= 6 ? 2 : usable / columns >= 3 ? 1 : 0;
  // 类别很少时柱子不跟着变得又宽又笨
  const thickness = Math.min(columns === 1 ? 40 : 28, Math.max(0.5, (usable - gap * (columns - 1)) / columns));
  const group = thickness * columns + gap * (columns - 1);
  // 堆叠时只有最外面一段是圆角，先找出每个类别正负两侧各是哪个系列在最外面
  const outer = new Map<string, number>();
  if (stacked) ranges.forEach((row, series) => row.forEach((r, i) => r && r[0] !== r[1] && outer.set(`${i}:${r[1] < 0}`, series)));
  return ranges.flatMap((row, series) =>
    row.flatMap((range, index) => {
      if (!range || range[0] === range[1]) return [];
      const negative = range[1] < range[0];
      const [a, b] = [scale(range[0]), scale(range[1])];
      // 再小的非零值也留一条细线，和「没有数据」区分开
      let length = Math.max(1, Math.abs(b - a));
      let start = horizontal !== negative ? a : a - length;
      const isOuter = !stacked || outer.get(`${index}:${range[1] < 0}`) === series;
      if (!isOuter && length > 4) {
        // 两段之间露出底色来分隔，不描边
        length -= 2;
        if (horizontal === negative) start += 2;
      }
      const side = centers[index]! - group / 2 + (stacked ? 0 : series * (thickness + gap));
      const end = isOuter ? (horizontal ? (negative ? 'left' : 'right') : negative ? 'down' : 'up') : null;
      return [{ series, index, path: horizontal ? barPath(start, side, length, thickness, end) : barPath(side, start, thickness, length, end) }];
    }),
  );
}

function layoutLine(row: ReadonlyArray<[number, number] | null>, series: number, centers: readonly number[], slot: number, scale: (v: number) => number): ChartLine {
  const segments: ChartPoint[][] = [];
  let open: ChartPoint[] | null = null;
  row.forEach((range, index) => {
    if (!range) {
      open = null;
      return;
    }
    if (!open) segments.push((open = []));
    open.push({ index, x: centers[index]!, y: scale(range[1]), base: scale(range[0]) });
  });
  const every = Math.max(1, Math.ceil(18 / slot));
  // 各系列错开几个位置画点，线靠在一起时点形不会叠成一团
  const offset = every > 1 ? (series * Math.max(1, Math.floor(every / 3))) % every : 0;
  const markers = segments.flatMap((s) => s.filter((p) => s.length === 1 || p.index % every === offset));
  return { series, segments, markers };
}

export const linePath = (points: readonly ChartPoint[]): string => points.map((p, i) => `${i === 0 ? 'M' : 'L'}${px(p.x)} ${px(p.y)}`).join('');
export const areaPath = (points: readonly ChartPoint[]): string =>
  points.length < 2 ? '' : `${linePath(points)}${[...points].reverse().map((p) => `L${px(p.x)} ${px(p.base)}`).join('')}Z`;

/** 每个系列一种点形，黑白打印或分不清颜色时也能对上图例 */
export function markerPath(series: number, x: number, y: number, r = 4): string {
  const poly = (points: Array<[number, number]>): string => `M${points.map(([dx, dy]) => `${px(x + dx * r)} ${px(y + dy * r)}`).join('L')}Z`;
  switch (series % 6) {
    case 1:
      return poly([[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]]);
    case 2:
      return poly([[0, -1.2], [1.15, 0.85], [-1.15, 0.85]]);
    case 3:
      return poly([[0, -1.3], [1.3, 0], [0, 1.3], [-1.3, 0]]);
    case 4:
      return poly([[0, 1.2], [1.15, -0.85], [-1.15, -0.85]]);
    case 5:
      return poly([[-0.4, -1.2], [0.4, -1.2], [0.4, -0.4], [1.2, -0.4], [1.2, 0.4], [0.4, 0.4], [0.4, 1.2], [-0.4, 1.2], [-0.4, 0.4], [-1.2, 0.4], [-1.2, -0.4], [-0.4, -0.4]]);
    default:
      return `M${px(x - r)} ${px(y)}a${px(r)} ${px(r)} 0 1 0 ${px(2 * r)} 0a${px(r)} ${px(r)} 0 1 0 ${px(-2 * r)} 0Z`;
  }
}

/** 指针落在哪个类别上：离得最近的那个，不要求正好压在柱或点上 */
export function categoryAt(layout: AxisLayout, x: number, y: number): number {
  const along = layout.horizontal ? y : x;
  const nearest = Math.round((along - layout.centers[0]!) / layout.slot);
  return Math.max(0, Math.min(layout.centers.length - 1, Number.isFinite(nearest) ? nearest : 0));
}

/* ---------------------------------- 饼图 --------------------------------- */

export interface PieSlice {
  /** null 是合并出来的「其他」 */
  label: string | null;
  value: number | null;
  share: number;
  /** 配色的序号；「其他」不占用分类色 */
  color: number | null;
  /** 合并了几项 */
  items: number;
  /** 起止角度，从正上方顺时针，单位弧度 */
  start: number;
  end: number;
}

const PIE_MAX = 6;

/** 超过 6 块时只留最大的 5 块，其余合成「其他」：再多就要重复用色，细条也看不清。完整数据在数据表里 */
export function pieSlices(labels: readonly string[], values: ReadonlyArray<number | null>): PieSlice[] {
  const amount = (i: number): number => Math.max(0, drawable(values[i] ?? 0));
  const all = labels.map((_, i) => i);
  const kept = all.length <= PIE_MAX ? all : [...all].sort((a, b) => amount(b) - amount(a) || a - b).slice(0, PIE_MAX - 1).sort((a, b) => a - b);
  const rest = all.filter((i) => !kept.includes(i));
  const sum = (list: readonly number[], of: (i: number) => number): number => list.reduce((s, i) => s + of(i), 0);
  const total = sum(all, amount);
  let angle = 0;
  const slice = (part: Pick<PieSlice, 'label' | 'value' | 'color' | 'items'>, size: number): PieSlice => {
    const share = total > 0 ? size / total : 0;
    const start = angle;
    angle += share * Math.PI * 2;
    return { ...part, share, start, end: angle };
  };
  const out = kept.map((i, color) => slice({ label: labels[i]!, value: values[i] ?? null, color, items: 1 }, amount(i)));
  if (rest.length > 0) out.push(slice({ label: null, value: sum(rest, (i) => values[i] ?? 0), color: null, items: rest.length }, sum(rest, amount)));
  return out;
}

export function slicePath(slice: Pick<PieSlice, 'start' | 'end' | 'share'>, cx: number, cy: number, r: number): string {
  // 起点和终点重合的弧画不出来，整圆分两半画
  if (slice.share > 1 - 1e-6) return `M${px(cx - r)} ${px(cy)}a${px(r)} ${px(r)} 0 1 1 ${px(2 * r)} 0a${px(r)} ${px(r)} 0 1 1 ${px(-2 * r)} 0Z`;
  const at = (angle: number): string => `${px(cx + r * Math.sin(angle))} ${px(cy - r * Math.cos(angle))}`;
  return `M${px(cx)} ${px(cy)}L${at(slice.start)}A${px(r)} ${px(r)} 0 ${slice.end - slice.start > Math.PI ? 1 : 0} 1 ${at(slice.end)}Z`;
}

/** 指针在哪一块上；dx、dy 相对圆心。圆外是 null */
export function sliceAt(slices: readonly PieSlice[], dx: number, dy: number, r: number): number | null {
  if (Math.hypot(dx, dy) > r) return null;
  const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
  const index = slices.findIndex((s) => s.share > 0 && angle >= s.start && angle <= s.end);
  return index < 0 ? null : index;
}

/** 最高和最低的两个数，给读屏的概括用。没有数据，或全都一样（说最高最低没有意义）时是 null */
export function extremes(spec: ChartSpec): Array<{ series: number; index: number; value: number }> | null {
  const points = (spec.type === 'pie' ? spec.series.slice(0, 1) : spec.series).flatMap((s, series) => s.values.flatMap((value, index) => (value === null ? [] : [{ series, index, value }])));
  if (points.length === 0) return null;
  const high = points.reduce((a, b) => (b.value > a.value ? b : a));
  const low = points.reduce((a, b) => (b.value < a.value ? b : a));
  return high.value === low.value ? null : [high, low];
}
