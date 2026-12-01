import type { ReactElement } from 'react';
import type { ChartElement } from '../layout';
import { cssColor } from '../themes';

/**
 * 纯 SVG 图表预览：坐标系以 pt 为单位（viewBox = 元素尺寸 × 72），字号直接用 pt，随容器等比缩放。
 * 视觉上贴近导出的原生图表（同色板、图例位置、起始角度），但不追求像素级一致。
 */

interface Props {
  el: ChartElement;
  /** 每英寸像素数 */
  scale: number;
}

function niceStep(range: number, ticks: number): number {
  const raw = range / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return nice * mag;
}

function fmt(n: number): string {
  if (Math.abs(n) >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return String(+n.toFixed(2));
}

function Legend({ items, x, y, w, fontSize, color, vertical }: { items: Array<{ name: string; color: string }>; x: number; y: number; w: number; fontSize: number; color: string; vertical?: boolean }): ReactElement {
  const sw = fontSize * 0.8;
  if (vertical) {
    return (
      <g>
        {items.map((it, i) => (
          <g key={i} transform={`translate(${x}, ${y + i * fontSize * 1.8})`}>
            <rect width={sw} height={sw} rx={sw * 0.2} fill={it.color} y={-sw * 0.85} />
            <text x={sw + 6} fontSize={fontSize} fill={color}>
              {it.name}
            </text>
          </g>
        ))}
      </g>
    );
  }
  const widths = items.map((it) => sw + 6 + it.name.length * fontSize * 0.9 + 16);
  const total = widths.reduce((a, c) => a + c, 0);
  let cx = x + Math.max((w - total) / 2, 0);
  return (
    <g>
      {items.map((it, i) => {
        const gx = cx;
        cx += widths[i] ?? 0;
        return (
          <g key={i} transform={`translate(${gx}, ${y})`}>
            <rect width={sw} height={sw} rx={sw * 0.2} fill={it.color} y={-sw * 0.85} />
            <text x={sw + 6} fontSize={fontSize} fill={color}>
              {it.name}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function RoundChart({ el, W, H }: { el: ChartElement; W: number; H: number }): ReactElement {
  const c = el.chart;
  const values = (c.series[0]?.values ?? []).map((v) => Math.max(v, 0));
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const fs = el.fontSize;
  const legendW = Math.min(W * 0.32, 200);
  const cx = (W - legendW) / 2;
  const cy = H / 2;
  const r = Math.min(cx, cy) * 0.86;
  const inner = c.type === 'doughnut' ? r * 0.58 : 0;
  let angle = -Math.PI / 2;
  const colors = el.colors.map((x) => cssColor(x));
  const slices = values.map((v, i) => {
    const a0 = angle;
    const sweep = (v / total) * Math.PI * 2;
    angle += sweep;
    const a1 = angle;
    const large = sweep > Math.PI ? 1 : 0;
    const p = (rad: number, a: number): string => `${cx + rad * Math.cos(a)} ${cy + rad * Math.sin(a)}`;
    const full = sweep >= Math.PI * 2 - 1e-6;
    let d: string;
    if (full) {
      d = `M ${p(r, 0)} A ${r} ${r} 0 1 1 ${p(r, Math.PI)} A ${r} ${r} 0 1 1 ${p(r, 0)} Z`;
      if (inner) d += ` M ${p(inner, 0)} A ${inner} ${inner} 0 1 0 ${p(inner, Math.PI)} A ${inner} ${inner} 0 1 0 ${p(inner, 0)} Z`;
    } else if (inner) {
      d = `M ${p(r, a0)} A ${r} ${r} 0 ${large} 1 ${p(r, a1)} L ${p(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${p(inner, a0)} Z`;
    } else {
      d = `M ${cx} ${cy} L ${p(r, a0)} A ${r} ${r} 0 ${large} 1 ${p(r, a1)} Z`;
    }
    const mid = (a0 + a1) / 2;
    const lr = inner ? (r + inner) / 2 : r * 0.62;
    return { d, color: colors[i % colors.length] ?? '#888', pct: v / total, lx: cx + lr * Math.cos(mid), ly: cy + lr * Math.sin(mid) };
  });
  return (
    <g>
      {slices.map((s, i) => (
        <path key={i} d={s.d} fill={s.color} stroke={cssColor(el.background)} strokeWidth={1.5} fillRule="evenodd" />
      ))}
      {c.showValues !== false &&
        slices.map((s, i) =>
          s.pct >= 0.04 ? (
            <text key={i} x={s.lx} y={s.ly} fontSize={fs - 1} fill="#FFFFFF" textAnchor="middle" dominantBaseline="central" fontWeight={600}>
              {`${Math.round(s.pct * 100)}%`}
            </text>
          ) : null,
        )}
      <Legend
        items={c.categories.map((name, i) => ({ name, color: colors[i % colors.length] ?? '#888' }))}
        x={W - legendW + 12}
        y={cy - ((c.categories.length - 1) * fs * 1.8) / 2 + fs * 0.35}
        w={legendW}
        fontSize={fs}
        color={cssColor(el.textColor)}
        vertical
      />
    </g>
  );
}

function AxisChart({ el, W, H }: { el: ChartElement; W: number; H: number }): ReactElement {
  const c = el.chart;
  const fs = el.fontSize;
  const text = cssColor(el.textColor);
  const grid = cssColor(el.gridColor);
  const colors = el.colors.map((x) => cssColor(x));
  const legend = c.series.length > 1;
  const all = c.series.flatMap((s) => s.values);
  const maxV = Math.max(0, ...all);
  const minV = Math.min(0, ...all);
  const step = niceStep(maxV - minV || 1, 5);
  const top = Math.ceil(maxV / step) * step || step;
  const bottom = Math.floor(minV / step) * step;
  const ticks: number[] = [];
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(+v.toFixed(10));
  const labelW = Math.max(...ticks.map((t) => fmt(t).length)) * fs * 0.6 + 10 + (c.unit ? fs * 1.6 : 0);
  const pad = { l: labelW, r: 10, t: fs * (c.showValues ? 1.6 : 0.8), b: fs * 2 + (legend ? fs * 2.2 : 0) };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const y = (v: number): number => pad.t + ph - ((v - bottom) / (top - bottom)) * ph;
  const n = c.categories.length;
  const band = pw / n;
  const xMid = (i: number): number => pad.l + band * (i + 0.5);

  return (
    <g>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={grid} strokeWidth={0.75} />
          <text x={pad.l - 8} y={y(t)} fontSize={fs} fill={text} textAnchor="end" dominantBaseline="central">
            {fmt(t)}
          </text>
        </g>
      ))}
      {c.unit && (
        <text x={fs * 0.8} y={pad.t + ph / 2} fontSize={fs} fill={text} textAnchor="middle" transform={`rotate(-90 ${fs * 0.8} ${pad.t + ph / 2})`}>
          {c.unit}
        </text>
      )}
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke={grid} strokeWidth={1.25} />
      {c.categories.map((cat, i) => (
        <text key={i} x={xMid(i)} y={pad.t + ph + fs * 1.4} fontSize={fs} fill={text} textAnchor="middle">
          {cat}
        </text>
      ))}
      {c.type === 'bar'
        ? c.series.map((s, si) => {
            // 与导出的 barGapWidthPct=70 对应：组内柱宽之和 = band / 1.7
            const groupW = band / 1.7;
            const bw = groupW / c.series.length;
            return s.values.map((v, i) => {
              const x = xMid(i) - groupW / 2 + si * bw;
              const y0 = y(Math.max(v, 0));
              const h = Math.abs(y(v) - y(0));
              return (
                <g key={`${si}-${i}`}>
                  <rect x={x} y={y0} width={Math.max(bw - 1, 1)} height={h} fill={colors[si % colors.length]} rx={Math.min(bw * 0.12, 3)} />
                  {c.showValues && (
                    <text x={x + bw / 2} y={y0 - 4} fontSize={fs - 1} fill={text} textAnchor="middle">
                      {fmt(v)}
                    </text>
                  )}
                </g>
              );
            });
          })
        : c.series.map((s, si) => {
            const color = colors[si % colors.length];
            const pts = s.values.map((v, i) => `${xMid(i)},${y(v)}`).join(' ');
            return (
              <g key={si}>
                <polyline points={pts} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
                {s.values.map((v, i) => (
                  <g key={i}>
                    <circle cx={xMid(i)} cy={y(v)} r={3.5} fill={color} stroke={cssColor(el.background)} strokeWidth={1} />
                    {c.showValues && (
                      <text x={xMid(i)} y={y(v) - 8} fontSize={fs - 1} fill={text} textAnchor="middle">
                        {fmt(v)}
                      </text>
                    )}
                  </g>
                ))}
              </g>
            );
          })}
      {legend && (
        <Legend
          items={c.series.map((s, i) => ({ name: s.name || `系列 ${i + 1}`, color: colors[i % colors.length] ?? '#888' }))}
          x={pad.l}
          y={H - fs * 0.6}
          w={pw}
          fontSize={fs}
          color={text}
        />
      )}
    </g>
  );
}

export function ChartSvg({ el, scale }: Props): ReactElement {
  const W = el.w * 72;
  const H = el.h * 72;
  const round = el.chart.type === 'pie' || el.chart.type === 'doughnut';
  return (
    <svg
      width={el.w * scale}
      height={el.h * scale}
      viewBox={`0 0 ${W} ${H}`}
      style={{ position: 'absolute', left: el.x * scale, top: el.y * scale, overflow: 'visible', fontFamily: el.fontFamilyCss }}
      role="img"
      aria-label={`${el.chart.type} 图表`}
    >
      {round ? <RoundChart el={el} W={W} H={H} /> : <AxisChart el={el} W={W} H={H} />}
    </svg>
  );
}
