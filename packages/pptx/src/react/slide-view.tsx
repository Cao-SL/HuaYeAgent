import { memo, useMemo, type CSSProperties, type ReactElement } from 'react';
import { layoutSlide, SLIDE_H, SLIDE_W, type ImageElement, type LaidOutSlide, type ShapeElement, type TableElement, type TextElement } from '../layout';
import type { ImageRef, Slide, ThemeId, ThemeOverride } from '../schema';
import { LINE_HEIGHT_FACTOR } from '../text-fit';
import { cssColor, resolveTheme, type Theme } from '../themes';
import { ChartSvg } from './chart-svg';

export type ResolveImageUrl = (ref: ImageRef) => string | undefined;

export interface SlideViewProps {
  slide: Slide;
  theme: Theme | ThemeId | ThemeOverride;
  /** 渲染宽度（px），高度按 16:9 等比 */
  width: number;
  /** 0 基页序号：提供时显示页码（与导出一致） */
  index?: number;
  /** 预先排好的结果（DeckPreview 传入以复用 layoutDeck 的页码/章节编号） */
  laidOut?: LaidOutSlide;
  /** 把图片引用解析为可显示的 URL（如 huaye-asset://id）；未提供或返回 undefined 时，url 引用直接使用，其他显示占位 */
  resolveImageUrl?: ResolveImageUrl;
  style?: CSSProperties;
  className?: string;
}

const pt = (v: number, s: number): number => (v / 72) * s;

function TextView({ el, s }: { el: TextElement; s: number }): ReactElement {
  const justify = el.valign === 'top' ? 'flex-start' : el.valign === 'middle' ? 'center' : 'flex-end';
  return (
    <div
      style={{
        position: 'absolute',
        left: el.x * s,
        top: el.y * s,
        width: el.w * s,
        height: el.h * s,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: justify,
        fontFamily: el.fontFamilyCss,
        textAlign: el.align,
        lineHeight: el.lineSpacing * LINE_HEIGHT_FACTOR,
        letterSpacing: el.charSpacing ? pt(el.charSpacing, s) : undefined,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'break-word',
      }}
    >
      {el.paragraphs.map((p, i) => {
        const indent = p.bullet ? pt(p.bullet.indentPt, s) : 0;
        return (
          <div
            key={i}
            style={{
              position: 'relative',
              fontSize: pt(p.fontSize, s),
              color: cssColor(p.color),
              fontWeight: p.bold ? 700 : 400,
              paddingLeft: p.bullet ? indent * (p.level + 1) : 0,
              marginBottom: i < el.paragraphs.length - 1 ? pt(p.spaceAfter, s) : 0,
            }}
          >
            {p.bullet && (
              <span aria-hidden style={{ position: 'absolute', left: indent * p.level, width: indent, textAlign: 'left' }}>
                {p.bullet.char}
              </span>
            )}
            {p.text}
          </div>
        );
      })}
    </div>
  );
}

function ShapeView({ el, s }: { el: ShapeElement; s: number }): ReactElement {
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        left: el.x * s,
        top: el.y * s,
        width: el.w * s,
        height: el.h * s,
        background: cssColor(el.fill, el.opacity),
        borderRadius: el.shape === 'ellipse' ? '50%' : el.shape === 'roundRect' ? (el.radius ?? 0) * s : 0,
        border: el.line ? `${pt(el.line.width, s)}px ${el.line.dash ? 'dashed' : 'solid'} ${cssColor(el.line.color)}` : undefined,
        boxSizing: 'border-box',
      }}
    />
  );
}

function ImagePlaceholderIcon({ size, color }: { size: number; color: string }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
    </svg>
  );
}

function ImageView({ el, s, resolveImageUrl }: { el: ImageElement; s: number; resolveImageUrl?: ResolveImageUrl }): ReactElement {
  const box: CSSProperties = { position: 'absolute', left: el.x * s, top: el.y * s, width: el.w * s, height: el.h * s, overflow: 'hidden' };
  const url = resolveImageUrl?.(el.ref) ?? ('url' in el.ref ? el.ref.url : undefined);
  if (url) {
    const alt = 'alt' in el.ref && el.ref.alt ? el.ref.alt : '';
    return (
      <div style={box}>
        <img src={url} alt={alt} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      </div>
    );
  }
  const ph = el.placeholder;
  const color = cssColor(ph.color);
  return (
    <div
      style={{
        ...box,
        background: `linear-gradient(135deg, ${cssColor(ph.fill)} 0%, ${cssColor(ph.border, 0.6)} 100%)`,
        border: `${Math.max(1, pt(1, s))}px dashed ${cssColor(ph.border)}`,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: pt(8, s),
        padding: 0.3 * s,
        fontFamily: ph.fontFamilyCss,
        color,
        textAlign: 'center',
      }}
    >
      <ImagePlaceholderIcon size={pt(40, s)} color={color} />
      <div style={{ fontSize: pt(12, s), fontWeight: 700, letterSpacing: pt(1, s), opacity: 0.8 }}>图片占位</div>
      <div style={{ fontSize: pt(14, s), lineHeight: 1.4, maxWidth: '90%', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical' }}>{ph.label}</div>
    </div>
  );
}

function TableView({ el, s }: { el: TableElement; s: number }): ReactElement {
  const [py, px] = el.cellPadding;
  const cell = (ri: number, ci: number): CSSProperties => ({
    width: (el.colW[ci] ?? 0) * s,
    height: (el.rowH[ri] ?? 0) * s,
    padding: `${py * s}px ${px * s}px`,
    boxSizing: 'border-box',
    verticalAlign: 'middle',
    textAlign: 'left',
    lineHeight: LINE_HEIGHT_FACTOR,
    overflowWrap: 'break-word',
  });
  return (
    <table
      style={{
        position: 'absolute',
        left: el.x * s,
        top: el.y * s,
        width: el.w * s,
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
        fontFamily: el.fontFamilyCss,
        fontSize: pt(el.fontSize, s),
        color: cssColor(el.textColor),
      }}
    >
      <thead>
        <tr>
          {el.headers.map((h, ci) => (
            <th key={ci} style={{ ...cell(0, ci), background: cssColor(el.headerFill), color: cssColor(el.headerColor), fontWeight: 700 }}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {el.rows.map((r, ri) => (
          <tr key={ri} style={{ background: ri % 2 === 1 ? cssColor(el.zebraFill) : 'transparent' }}>
            {r.map((c, ci) => (
              <td key={ci} style={{ ...cell(ri + 1, ci), borderBottom: `${Math.max(1, pt(0.75, s))}px solid ${cssColor(el.borderColor)}` }}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 单页幻灯片：按宽度等比缩放，绝对定位渲染布局结果（与 PPTX 导出同源）。 */
export const SlideView = memo(function SlideView({ slide, theme, width, index, laidOut, resolveImageUrl, style, className }: SlideViewProps): ReactElement {
  const resolved = useMemo(() => resolveTheme(theme), [theme]);
  const ls = useMemo(
    () => laidOut ?? layoutSlide(slide, resolved, index !== undefined ? { index } : {}),
    [laidOut, slide, resolved, index],
  );
  const s = width / SLIDE_W;
  return (
    <div
      className={className}
      style={{
        position: 'relative',
        width,
        height: (width * SLIDE_H) / SLIDE_W,
        overflow: 'hidden',
        background: cssColor(ls.background),
        userSelect: 'none',
        ...style,
      }}
    >
      {ls.elements.map((el) => {
        switch (el.kind) {
          case 'text':
            return <TextView key={el.id} el={el} s={s} />;
          case 'shape':
            return <ShapeView key={el.id} el={el} s={s} />;
          case 'image':
            return <ImageView key={el.id} el={el} s={s} resolveImageUrl={resolveImageUrl} />;
          case 'chart':
            return <ChartSvg key={el.id} el={el} scale={s} />;
          case 'table':
            return <TableView key={el.id} el={el} s={s} />;
        }
      })}
    </div>
  );
});
