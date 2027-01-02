import type { ChartSpec } from '@huaye/shared';
import { ChartColumn, Table2 } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';
import { useUiStrings, type UiStrings } from '../lib/ui-strings';
import { Button } from './button';
import { axisCaption, formatShare, formatValue, isTightUnit, parseCompactUnits } from './chart-format';
import { areaPath, categoryAt, extremes, layoutAxisChart, linePath, markerPath, pieSlices, sliceAt, slicePath, type AxisLayout, type PieSlice } from './chart-layout';
import { glassSurface } from './popover';

export interface ChartProps {
  spec: ChartSpec;
  className?: string;
}

// 类名必须整个写出来，Tailwind 才扫描得到
const FILL = ['fill-chart-1', 'fill-chart-2', 'fill-chart-3', 'fill-chart-4', 'fill-chart-5', 'fill-chart-6'] as const;
const STROKE = ['stroke-chart-1', 'stroke-chart-2', 'stroke-chart-3', 'stroke-chart-4', 'stroke-chart-5', 'stroke-chart-6'] as const;
/** 合并出来的「其他」用中性色，不占用分类色 */
const OTHER_FILL = 'fill-[var(--text-tertiary)]';
const fillOf = (color: number | null): string => (color === null ? OTHER_FILL : FILL[color % FILL.length]!);
const strokeOf = (color: number): string => STROKE[color % STROKE.length]!;

const AXIS_TEXT = 'fill-current text-xs text-tertiary tabular-nums';
const FADE = 'transition-opacity duration-fast ease-standard motion-reduce:transition-none';

/**
 * 回复里的图表。数据画成图，另有一个按钮切到同样数据的表格；鼠标悬停或用方向键可以逐项看数值。
 * 自己不带卡片外框，放在 bg-surface 的容器里用（点形外圈和扇形间隔用的是这个底色）。
 */
export function Chart({ spec, className }: ChartProps) {
  const strings = useUiStrings();
  const [showTable, setShowTable] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const width = useWidth(boxRef);
  const summary = useMemo(() => describeChart(spec, strings), [spec, strings]);
  const isPie = spec.type === 'pie';
  const hasData = (isPie ? spec.series.slice(0, 1) : spec.series).some((s) => s.values.some((v) => (isPie ? (v ?? 0) > 0 : v !== null)));

  return (
    <figure aria-label={spec.title || strings.chartSummary(spec.type, spec.labels.length)} className={cn('relative m-0 flex w-full min-w-0 flex-col gap-3', className)}>
      <div className="flex items-start gap-3">
        <figcaption className="min-w-0 flex-1 text-base font-medium break-words text-primary">{spec.title}</figcaption>
        <Button
          variant="ghost"
          size="sm"
          icon={showTable ? <ChartColumn strokeWidth={1.75} /> : <Table2 strokeWidth={1.75} />}
          onClick={() => setShowTable((on) => !on)}
        >
          {showTable ? strings.chartShowChart : strings.chartShowTable}
        </Button>
      </div>
      <div ref={boxRef} className="min-w-0">
        {showTable ? (
          <ChartTable spec={spec} name={spec.title || summary} strings={strings} />
        ) : !hasData ? (
          <div role="img" aria-label={summary} className="flex h-40 items-center justify-center rounded-md bg-subtle text-sm text-tertiary">
            {strings.chartNoData}
          </div>
        ) : isPie ? (
          <PieChart spec={spec} width={width} summary={summary} strings={strings} />
        ) : (
          <AxisChart spec={spec} width={width} summary={summary} strings={strings} />
        )}
      </div>
    </figure>
  );
}

/** 读屏听到的一句话：标题、类型和类别数、最高最低 */
function describeChart(spec: ChartSpec, strings: UiStrings): string {
  const found = extremes(spec);
  const single = spec.type === 'pie' || spec.series.length === 1;
  const say = ({ series, index, value }: { series: number; index: number; value: number }): string =>
    `${spec.labels[index]!}${single ? '' : ` ${spec.series[series]!.name}`} ${formatValue(value, spec.unit)}`;
  const parts = [spec.title, strings.chartSummary(spec.type, spec.labels.length), found && strings.chartExtremes(say(found[0]!), say(found[1]!))];
  return parts.filter(Boolean).join(', ');
}

function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  // 首帧之前就会换成真实宽度；初始值只在没有布局的环境（测试）里用到
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => {
      const next = Math.floor(el.clientWidth);
      // 所在面板收起时宽度是 0，保留原来的布局
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/* -------------------------------- 逐项查看 -------------------------------- */

interface Active {
  index: number;
  byKeyboard: boolean;
}

/** 悬停和键盘共用的「当前在看哪一项」 */
function useExplore(count: number, bothAxes: boolean, locate: (x: number, y: number) => number | null, viewWidth: number) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [state, setState] = useState<Active | null>(null);
  // 鼠标移开后再按方向键，从刚才的位置继续
  const last = useRef(0);
  // 数据换过之后，旧的位置可能已经不存在
  const active = state && state.index < count ? state : null;
  const show = (index: number, byKeyboard: boolean): void => {
    last.current = index;
    setState((s) => (s && s.index === index && s.byKeyboard === byKeyboard ? s : { index, byKeyboard }));
  };
  const onPointer = (e: PointerEvent<SVGSVGElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? viewWidth / rect.width : 1;
    const index = locate((e.clientX - rect.left) * ratio, (e.clientY - rect.top) * ratio);
    if (index === null) setState(null);
    else show(index, false);
  };
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Escape') {
      if (!active) return;
      // 只收起提示，不让外层把这次 Esc 当成「停止生成」
      e.preventDefault();
      e.stopPropagation();
      setState(null);
      return;
    }
    const from = Math.min(last.current, count - 1);
    const back = e.key === 'ArrowLeft' || (bothAxes && e.key === 'ArrowUp');
    const forward = e.key === 'ArrowRight' || (bothAxes && e.key === 'ArrowDown');
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : back ? from - 1 : forward ? from + 1 : null;
    if (next === null) return;
    e.preventDefault();
    // 提示收起时，第一下先显示当前这一项
    show(active || e.key === 'Home' || e.key === 'End' ? Math.max(0, Math.min(count - 1, next)) : from, true);
  };
  return {
    active,
    svgRef,
    handlers: {
      onPointerMove: onPointer,
      onPointerDown: onPointer,
      onPointerLeave: () => setState(null),
      onKeyDown,
      onFocus: () => {
        if (svgRef.current?.matches(':focus-visible')) show(Math.min(last.current, count - 1), true);
      },
      onBlur: () => setState(null),
    },
  };
}

interface TipRow {
  key: number;
  swatch: ReactNode;
  name: string;
  value: string;
}
interface TipContent {
  title: string;
  rows: TipRow[];
  total?: string;
}
/** 提示贴着哪里显示，坐标是 SVG 里的 */
interface TipAnchor {
  x: number;
  top: number;
  bottom: number;
  /** 离 x 多远，避免盖住正在看的那根柱 */
  clear: number;
  side: 'beside' | 'below';
}

const EDGE = 8;

/** 挂在 body 上：图表常在会滚动、会裁剪的容器里，放在里面会被切掉一截 */
function ChartTip({ host, viewWidth, anchor, content, totalLabel }: { host: RefObject<SVGSVGElement | null>; viewWidth: number; anchor: TipAnchor; content: TipContent; totalLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { x, top: anchorTop, bottom: anchorBottom, clear, side } = anchor;
  useLayoutEffect(() => {
    const place = (): void => {
      const tip = ref.current;
      const rect = host.current?.getBoundingClientRect();
      if (!tip || !rect) return;
      const scale = rect.width / viewWidth;
      const at = rect.left + x * scale;
      let left = at;
      let top = rect.top + anchorTop * scale;
      if (side === 'beside') {
        left = at + clear * scale + EDGE;
        // 优先不超出图表右边：旁边可能是浏览器面板，那里的原生页面会盖住提示
        if (left + tip.offsetWidth > Math.min(rect.right, window.innerWidth - EDGE)) left = at - clear * scale - EDGE - tip.offsetWidth;
      } else {
        top = rect.top + anchorBottom * scale + EDGE;
        if (top + tip.offsetHeight > window.innerHeight - EDGE) top = rect.top + anchorTop * scale - EDGE - tip.offsetHeight;
      }
      tip.style.left = `${Math.round(Math.max(EDGE, Math.min(window.innerWidth - tip.offsetWidth - EDGE, left)))}px`;
      tip.style.top = `${Math.round(Math.max(EDGE, Math.min(window.innerHeight - tip.offsetHeight - EDGE, top)))}px`;
    };
    place();
    // 看着的时候对话还在往下长，图会跟着滚动
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [host, viewWidth, x, anchorTop, anchorBottom, clear, side, content]);

  return createPortal(
    // 读屏由图表里的播报区负责，这里不再读一遍
    <div ref={ref} aria-hidden className={cn(glassSurface, 'pointer-events-none fixed top-0 left-0 z-50 flex max-w-72 min-w-32 flex-col gap-1 rounded-md px-3 py-2 text-xs')}>
      <div className="font-medium break-words text-primary">{content.title}</div>
      {content.rows.map((row) => (
        <div key={row.key} className="flex items-center gap-2">
          {row.swatch}
          <span className="min-w-0 flex-1 truncate text-secondary">{row.name}</span>
          <span className="shrink-0 pl-2 font-medium text-primary tabular-nums">{row.value}</span>
        </div>
      ))}
      {content.total !== undefined && (
        <div className="flex items-center gap-2 border-t border-border pt-1">
          <span className="min-w-0 flex-1 text-secondary">{totalLabel}</span>
          <span className="shrink-0 pl-2 font-medium text-primary tabular-nums">{content.total}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}

/** 方向键移动时读给读屏听；鼠标悬停不播报 */
function Announcer({ active, content, totalLabel }: { active: Active | null; content: TipContent | null; totalLabel: string }) {
  const text = active?.byKeyboard && content ? [content.title, ...content.rows.map((r) => `${r.name} ${r.value}`), ...(content.total === undefined ? [] : [`${totalLabel} ${content.total}`])].join(', ') : '';
  return (
    <div aria-live="polite" className="sr-only">
      {text}
    </div>
  );
}

/** 图例和提示里的记号，和图上的画法一致：柱和扇形是色块，线是一截线加点形 */
function Swatch({ color, line }: { color: number | null; line: boolean }) {
  return (
    <svg aria-hidden width={line ? 20 : 12} height={12} className="shrink-0">
      {line && color !== null ? (
        <>
          <path d="M0 6H20" strokeWidth={2} className={strokeOf(color)} />
          <path d={markerPath(color, 10, 6)} className={fillOf(color)} />
        </>
      ) : (
        <rect width={12} height={12} rx={3} className={fillOf(color)} />
      )}
    </svg>
  );
}

const sumOf = (values: ReadonlyArray<number | null>): number => values.reduce<number>((sum, v) => sum + (v ?? 0), 0);

/* ------------------------------ 柱、折线、面积 ----------------------------- */

interface ViewProps {
  spec: ChartSpec;
  width: number;
  summary: string;
  strings: UiStrings;
}

function AxisChart({ spec, width, summary, strings }: ViewProps) {
  const hintId = useId();
  const isLine = spec.type !== 'bar';
  const stacked = spec.stacked === true && spec.type !== 'line';
  const layout = useMemo(() => {
    // 只有一个系列时没有图例，系列名写在数值轴的标题里，否则图上找不到它
    const valueName = spec.yLabel || (spec.series.length === 1 ? spec.series[0]!.name : undefined);
    return layoutAxisChart(spec, width, {
      units: parseCompactUnits(strings.chartCompactUnits),
      valueCaption: axisCaption(valueName, spec.unit, strings.chartAxisUnit),
      categoryCaption: spec.xLabel ?? '',
    });
  }, [spec, width, strings]);
  const { active, svgRef, handlers } = useExplore(spec.labels.length, layout.horizontal, (x, y) => categoryAt(layout, x, y), layout.width);
  const index = active?.index ?? null;
  const content = useMemo<TipContent | null>(() => {
    if (index === null) return null;
    const values = spec.series.map((s) => s.values[index] ?? null);
    return {
      title: spec.labels[index]!,
      rows: spec.series.map((s, i) => ({ key: i, swatch: <Swatch color={i} line={isLine} />, name: s.name, value: values[i] === null ? strings.chartNoData : formatValue(values[i]!, spec.unit) })),
      total: stacked && values.filter((v) => v !== null).length > 1 ? formatValue(sumOf(values), spec.unit) : undefined,
    };
  }, [index, spec, isLine, stacked, strings]);

  return (
    <div className="relative flex flex-col gap-2">
      {spec.series.length > 1 && (
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-secondary">
          {spec.series.map((s, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              <Swatch color={i} line={isLine} />
              <span className="min-w-0 break-words">{s.name}</span>
            </li>
          ))}
        </ul>
      )}
      <svg
        ref={svgRef}
        role="img"
        aria-label={summary}
        aria-describedby={hintId}
        tabIndex={0}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        height={layout.height}
        className="block w-full rounded-sm select-none"
        {...handlers}
      >
        <AxisMarks spec={spec} layout={layout} index={index} stacked={stacked} />
      </svg>
      <span id={hintId} hidden>
        {strings.chartKeyboardHint}
      </span>
      {index !== null && content && <ChartTip host={svgRef} viewWidth={layout.width} anchor={axisAnchor(layout, index)} content={content} totalLabel={strings.chartTotal} />}
      <Announcer active={active} content={content} totalLabel={strings.chartTotal} />
    </div>
  );
}

function axisAnchor(layout: AxisLayout, index: number): TipAnchor {
  const center = layout.centers[index]!;
  if (layout.horizontal) return { x: layout.plot.x + EDGE, top: center - layout.slot / 2, bottom: center + layout.slot / 2, clear: 0, side: 'below' };
  // 类别很少时一格很宽，让出整格会离得太远
  return { x: center, top: layout.plot.y, bottom: layout.plot.y, clear: layout.bars.length > 0 ? Math.min(layout.slot / 2, 80) : 0, side: 'beside' };
}

function AxisMarks({ spec, layout, index, stacked }: { spec: ChartSpec; layout: AxisLayout; index: number | null; stacked: boolean }) {
  const { plot, horizontal, slot } = layout;
  const right = plot.x + plot.width;
  const bottom = plot.y + plot.height;
  const isBar = spec.type === 'bar';
  const center = index === null ? null : layout.centers[index]!;
  const across = (pos: number): string => (horizontal ? `M${pos} ${plot.y}V${bottom}` : `M${plot.x} ${pos}H${right}`);
  return (
    <g className="animate-fade-in motion-reduce:animate-none">
      {center !== null &&
        (isBar ? (
          <rect
            x={horizontal ? plot.x : center - slot / 2}
            y={horizontal ? center - slot / 2 : plot.y}
            width={horizontal ? plot.width : slot}
            height={horizontal ? slot : plot.height}
            className="fill-subtle"
          />
        ) : (
          <path d={`M${center} ${plot.y}V${bottom}`} strokeWidth={1} className="stroke-[var(--text-tertiary)]" />
        ))}
      {layout.ticks.map((tick, i) => (
        <g key={i}>
          <path d={across(tick.pos)} strokeWidth={1} shapeRendering="crispEdges" className="stroke-border" />
          <text x={horizontal ? tick.pos : plot.x - 8} y={horizontal ? bottom + 16 : tick.pos} dy={horizontal ? undefined : '0.35em'} textAnchor={horizontal ? 'middle' : 'end'} className={AXIS_TEXT}>
            {tick.text}
          </text>
        </g>
      ))}

      {layout.bars.map((bar) => (
        <path key={`${bar.series}-${bar.index}`} d={bar.path} className={cn(fillOf(bar.series), FADE, index !== null && index !== bar.index && 'opacity-50')} />
      ))}
      {spec.type === 'area' &&
        layout.lines.map((line) =>
          line.segments.map((points, i) => <path key={`${line.series}-${i}`} d={areaPath(points)} className={fillOf(line.series)} fillOpacity={stacked ? 0.4 : 0.14} />),
        )}
      {layout.zero !== null && (
        <path d={across(layout.zero)} strokeWidth={1} shapeRendering="crispEdges" className={layout.hasNegative ? 'stroke-[var(--text-secondary)]' : 'stroke-border-strong'} />
      )}
      {layout.lines.map((line) => (
        <g key={line.series}>
          {line.segments.map((points, i) => (
            <path key={i} d={linePath(points)} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={strokeOf(line.series)} />
          ))}
          {line.markers.map((p) => (
            <path key={p.index} d={markerPath(line.series, p.x, p.y)} strokeWidth={1.5} paintOrder="stroke" className={cn(fillOf(line.series), 'stroke-surface')} />
          ))}
          {line.segments.flat().map((p) =>
            p.index === index ? <path key={p.index} d={markerPath(line.series, p.x, p.y, 5.5)} strokeWidth={2} paintOrder="stroke" className={cn(fillOf(line.series), 'stroke-surface')} /> : null,
          )}
        </g>
      ))}

      {layout.labels.map((label) => (
        <text
          key={label.index}
          x={label.x}
          y={label.y}
          dy={horizontal ? '0.35em' : undefined}
          textAnchor={horizontal || layout.tilted ? 'end' : 'middle'}
          transform={layout.tilted ? `rotate(-40 ${label.x} ${label.y})` : undefined}
          className={AXIS_TEXT}
        >
          {label.text}
        </text>
      ))}
      {layout.valueCaption && (
        <text x={layout.valueCaption.x} y={layout.valueCaption.y} textAnchor={horizontal ? 'middle' : 'start'} className={AXIS_TEXT}>
          {layout.valueCaption.text}
        </text>
      )}
      {layout.categoryCaption && (
        <text x={layout.categoryCaption.x} y={layout.categoryCaption.y} textAnchor="middle" className={AXIS_TEXT}>
          {layout.categoryCaption.text}
        </text>
      )}
    </g>
  );
}

/* ---------------------------------- 饼图 --------------------------------- */

const PIE_SIZE = 200;

function PieChart({ spec, width, summary, strings }: ViewProps) {
  const hintId = useId();
  const slices = useMemo(() => pieSlices(spec.labels, spec.series[0]!.values), [spec]);
  const center = PIE_SIZE / 2;
  const radius = center - 4;
  const { active, svgRef, handlers } = useExplore(slices.length, true, (x, y) => sliceAt(slices, x - center, y - center, radius), PIE_SIZE);
  const index = active?.index ?? null;
  const nameOf = (s: PieSlice): string => s.label ?? strings.chartOther(s.items);
  const valueOf = (s: PieSlice): string => (s.value === null ? strings.chartNoData : formatValue(s.value, spec.unit));
  const content = useMemo<TipContent | null>(() => {
    const s = index === null ? undefined : slices[index];
    if (!s) return null;
    return {
      title: s.label ?? strings.chartOther(s.items),
      rows: [
        { key: 0, swatch: <Swatch color={s.color} line={false} />, name: spec.series[0]!.name, value: s.value === null ? strings.chartNoData : formatValue(s.value, spec.unit) },
        { key: 1, swatch: <span className="w-3 shrink-0" />, name: strings.chartShare, value: formatShare(s.share) },
      ],
    };
  }, [index, slices, spec, strings]);
  const anchorOf = (s: PieSlice): TipAnchor => {
    const middle = (s.start + s.end) / 2;
    const y = center - Math.cos(middle) * radius * 0.6;
    return { x: center + Math.sin(middle) * radius * 0.6, top: y, bottom: y, clear: 0, side: 'below' };
  };

  return (
    <div className={cn('relative flex gap-6', width < 420 ? 'flex-col items-center' : 'items-center')}>
      <svg ref={svgRef} role="img" aria-label={summary} aria-describedby={hintId} tabIndex={0} viewBox={`0 0 ${PIE_SIZE} ${PIE_SIZE}`} className="block size-50 shrink-0 rounded-sm select-none" {...handlers}>
        <g className="animate-fade-in motion-reduce:animate-none">
          {slices.map((s, i) =>
            s.share > 0 ? (
              <path
                key={i}
                d={slicePath(s, center, center, radius)}
                // 用底色描边在相邻两块之间留出空隙；很窄的一块描了边就看不见了
                strokeWidth={s.share > 0.02 && s.share < 1 ? 2 : 0}
                strokeLinejoin="round"
                className={cn(fillOf(s.color), 'stroke-surface', FADE, index !== null && index !== i && 'opacity-50')}
              />
            ) : null,
          )}
        </g>
      </svg>
      <span id={hintId} hidden>
        {strings.chartKeyboardHint}
      </span>
      <ul className="m-0 flex w-full max-w-96 min-w-0 flex-1 list-none flex-col gap-1 p-0 text-sm">
        {slices.map((s, i) => (
          <li key={i} className={cn('flex min-w-0 items-center gap-2 rounded-sm px-2 py-0.5', index === i && 'bg-subtle')}>
            <Swatch color={s.color} line={false} />
            <span className="min-w-0 flex-1 break-words text-secondary">{nameOf(s)}</span>
            <span className="shrink-0 text-primary tabular-nums">{valueOf(s)}</span>
            <span className="w-14 shrink-0 text-right text-secondary tabular-nums">{formatShare(s.share)}</span>
          </li>
        ))}
      </ul>
      {index !== null && content && <ChartTip host={svgRef} viewWidth={PIE_SIZE} anchor={anchorOf(slices[index]!)} content={content} totalLabel={strings.chartTotal} />}
      <Announcer active={active} content={content} totalLabel={strings.chartTotal} />
    </div>
  );
}

/* --------------------------------- 数据表 -------------------------------- */

function ChartTable({ spec, name, strings }: { spec: ChartSpec; name: string; strings: UiStrings }) {
  const isPie = spec.type === 'pie';
  const series = isPie ? spec.series.slice(0, 1) : spec.series;
  // 短单位跟着数字，长单位只在列名里写一次
  const tight = spec.unit && isTightUnit(spec.unit) ? spec.unit : undefined;
  const heading = (text: string): string => axisCaption(text, spec.unit, strings.chartAxisUnit);
  const showTotal = spec.stacked === true && (spec.type === 'bar' || spec.type === 'area') && series.length > 1;
  const pieTotal = isPie ? sumOf(series[0]!.values) : 0;
  const cell = (value: number | null): ReactNode => (value === null ? <span className="text-tertiary">{strings.chartNoData}</span> : formatValue(value, tight));
  const head = 'sticky top-0 bg-surface px-3 py-1.5 font-medium text-secondary border-b border-border';
  const num = 'px-3 py-1.5 text-right whitespace-nowrap tabular-nums';
  return (
    // 行多时在框里滚动；能聚焦，键盘才滚得动
    <div role="region" aria-label={name} tabIndex={0} className="max-h-80 overflow-auto rounded-md border border-border">
      <table aria-label={name} className="w-full border-separate border-spacing-0 text-sm text-primary">
        <thead>
          <tr>
            <th scope="col" className={cn(head, 'text-left')}>
              {spec.xLabel || strings.chartCategory}
            </th>
            {series.map((s, i) => (
              <th key={i} scope="col" className={cn(head, 'text-right')}>
                {heading(s.name)}
              </th>
            ))}
            {showTotal && (
              <th scope="col" className={cn(head, 'text-right')}>
                {heading(strings.chartTotal)}
              </th>
            )}
            {isPie && (
              <th scope="col" className={cn(head, 'text-right')}>
                {strings.chartShare}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {spec.labels.map((label, row) => {
            const values = series.map((s) => s.values[row] ?? null);
            return (
              <tr key={row} className="hover:bg-subtle">
                <th scope="row" className="max-w-60 min-w-20 px-3 py-1.5 text-left font-normal break-words">
                  {label}
                </th>
                {values.map((value, i) => (
                  <td key={i} className={num}>
                    {cell(value)}
                  </td>
                ))}
                {showTotal && <td className={num}>{cell(values.every((v) => v === null) ? null : sumOf(values))}</td>}
                {isPie && <td className={num}>{pieTotal > 0 && values[0] != null ? formatShare(values[0] / pieTotal) : '—'}</td>}
              </tr>
            );
          })}
        </tbody>
        {isPie && (
          <tfoot>
            <tr>
              <th scope="row" className="border-t border-border px-3 py-1.5 text-left font-medium">
                {strings.chartTotal}
              </th>
              <td className={cn(num, 'border-t border-border font-medium')}>{cell(pieTotal)}</td>
              <td className={cn(num, 'border-t border-border font-medium')}>{pieTotal > 0 ? formatShare(1) : '—'}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
