import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { layoutDeck, SLIDE_H, SLIDE_W } from '../layout';
import type { Deck } from '../schema';
import { SlideView, type ResolveImageUrl } from './slide-view';

export interface DeckPreviewProps {
  deck: Deck;
  /** 当前页变化（0 基） */
  onSlideChange?: (index: number) => void;
  /** 受控初始页（0 基）；变化时跳转 */
  index?: number;
  resolveImageUrl?: ResolveImageUrl;
  /** 是否显示演讲者备注栏，默认 true */
  showNotes?: boolean;
  style?: CSSProperties;
  className?: string;
  /** 界面文案；包不依赖应用的 i18n，由调用方按当前语言传入，缺省为中文 */
  strings?: Partial<DeckPreviewStrings>;
}

export interface DeckPreviewStrings {
  preview: (title: string) => string;
  thumbnails: string;
  slide: (n: number) => string;
  layoutWarning: string;
  prev: string;
  next: string;
  present: string;
  notes: string;
  presentMode: string;
  exitPresent: string;
}

export const DEFAULT_DECK_PREVIEW_STRINGS: DeckPreviewStrings = {
  preview: (title) => `演示文稿预览：${title}`,
  thumbnails: '幻灯片缩略图',
  slide: (n) => `第 ${n} 页`,
  layoutWarning: '有排版提示',
  prev: '上一页',
  next: '下一页',
  present: '演示',
  notes: '备注',
  presentMode: '演示模式',
  exitPresent: '退出演示',
};

const RATIO = SLIDE_H / SLIDE_W;
const THUMB_W = 168;

// 用 CSS 变量取应用设计 token，未注入时回退到 DESIGN.md 的亮色默认值
const CSS = `
.hy-pptx{--hy-bg:var(--bg-app,#F7F7F8);--hy-surface:var(--bg-surface,#FFFFFF);--hy-subtle:var(--bg-subtle,#F0F0F2);--hy-border:var(--border,#E6E6EA);--hy-text:var(--text-primary,#1A1A1E);--hy-text2:var(--text-secondary,#5F5F6B);--hy-text3:var(--text-tertiary,#9494A0);--hy-accent:var(--accent,#5B5BD6);--hy-accent-hover:var(--accent-hover,#4C4CC4);--hy-ease:cubic-bezier(0.2,0,0,1)}
.hy-pptx:focus{outline:none}
.hy-pptx-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;min-width:32px;padding:0 10px;border-radius:8px;border:none;background:transparent;color:var(--hy-text2);font:inherit;font-size:13px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background-color 120ms var(--hy-ease),color 120ms var(--hy-ease),transform 120ms var(--hy-ease)}
.hy-pptx-btn:hover:not(:disabled){background:var(--hy-subtle);color:var(--hy-text)}
.hy-pptx-btn:active:not(:disabled){transform:scale(0.97)}
.hy-pptx-btn:disabled{opacity:.38;cursor:default}
.hy-pptx-btn.hy-primary{background:var(--hy-accent);color:#fff;padding:0 12px}
.hy-pptx-btn.hy-primary:hover:not(:disabled){background:var(--hy-accent-hover);color:#fff}
.hy-pptx-btn:focus-visible,.hy-pptx-thumb:focus-visible{outline:2px solid var(--hy-accent);outline-offset:2px}
.hy-pptx-thumb{display:block;position:relative;padding:0;border:2px solid transparent;border-radius:8px;background:none;cursor:pointer;overflow:hidden;transition:border-color 120ms var(--hy-ease),box-shadow 120ms var(--hy-ease)}
.hy-pptx-thumb:hover{border-color:var(--hy-border)}
.hy-pptx-thumb[aria-current="true"]{border-color:var(--hy-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--hy-accent) 14%,transparent)}
.hy-pptx-num{font-size:12px;color:var(--hy-text3);width:20px;text-align:right;padding-top:2px;flex:none;font-variant-numeric:tabular-nums}
.hy-pptx-row[data-active="true"] .hy-pptx-num{color:var(--hy-accent);font-weight:600}
.hy-pptx-stage-card{border-radius:12px;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 28px rgba(0,0,0,.08)}
.hy-pptx-present{position:fixed;inset:0;z-index:2147483000;background:#000;display:flex;align-items:center;justify-content:center;cursor:none}
.hy-pptx-present:hover{cursor:default}
.hy-pptx-present-hud{position:absolute;right:20px;bottom:16px;display:flex;gap:4px;align-items:center;padding:4px;border-radius:12px;background:rgba(20,20,22,.72);color:#ECECEF;opacity:0;transition:opacity 200ms var(--hy-ease)}
.hy-pptx-present:hover .hy-pptx-present-hud{opacity:1}
.hy-pptx-present-hud .hy-pptx-btn{color:#ECECEF}
.hy-pptx-present-hud .hy-pptx-btn:hover:not(:disabled){background:rgba(255,255,255,.12);color:#fff}
@media (prefers-reduced-motion: reduce){.hy-pptx *,.hy-pptx-present *{transition:none!important}}
`;

function Icon({ d, size = 18 }: { d: string; size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

const ICON_PREV = 'm15 18-6-6 6-6';
const ICON_NEXT = 'm9 18 6-6-6-6';
const ICON_PLAY = 'M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z';
const ICON_CLOSE = 'M18 6 6 18M6 6l12 12';

function useElementSize<T extends HTMLElement>(): [RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (): void => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

function useWidthOf(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (): void => setW(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** 容器窄于此宽度时改为上下布局：主视图在上，缩略图横向排在下方 */
const COMPACT_BELOW = 640;
const COMPACT_THUMB_W = 112;

function useWindowSize(active: boolean): { w: number; h: number } {
  const get = (): { w: number; h: number } =>
    typeof window === 'undefined' ? { w: 1280, h: 720 } : { w: window.innerWidth, h: window.innerHeight };
  const [size, setSize] = useState(get);
  useEffect(() => {
    if (!active) return;
    const update = (): void => setSize(get());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [active]);
  return size;
}

/**
 * 整份演示预览：左侧缩略图栏 + 主视图 + 翻页工具栏 + 演示模式。
 * 键盘：←/→/↑/↓/PageUp/PageDown/空格 翻页，Home/End 首尾页，F5 或 Shift+Enter 进入演示，Esc 退出演示。
 */
export function DeckPreview({
  deck,
  onSlideChange,
  index: controlled,
  resolveImageUrl,
  showNotes = true,
  style,
  className,
  strings,
}: DeckPreviewProps): ReactElement {
  const str = { ...DEFAULT_DECK_PREVIEW_STRINGS, ...strings };
  const laid = useMemo(() => layoutDeck(deck), [deck]);
  const total = laid.slides.length;
  const clamp = useCallback((i: number) => Math.min(Math.max(i, 0), Math.max(total - 1, 0)), [total]);
  const [rawCurrent, setCurrent] = useState(() => clamp(controlled ?? 0));
  const [prevControlled, setPrevControlled] = useState(controlled);
  const [presenting, setPresenting] = useState(false);
  const [stageRef, stage] = useElementSize<HTMLDivElement>();
  const rootRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const win = useWindowSize(presenting);
  const rootW = useWidthOf(rootRef);
  const compact = rootW > 0 && rootW < COMPACT_BELOW;

  // 受控 index 变化时同步（渲染期调整 state，避免 effect 回弹）
  if (controlled !== prevControlled) {
    setPrevControlled(controlled);
    if (controlled !== undefined) setCurrent(clamp(controlled));
  }
  // 删页后当前页可能越界，派生出合法值
  const current = clamp(rawCurrent);

  const go = useCallback(
    (i: number) => {
      const next = clamp(i);
      if (next === current) return;
      setCurrent(next);
      onSlideChange?.(next);
    },
    [clamp, current, onSlideChange],
  );

  useEffect(() => {
    thumbRefs.current[current]?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  const exitPresent = useCallback(() => {
    setPresenting(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    rootRef.current?.focus();
  }, []);

  const startPresent = useCallback(() => {
    setPresenting(true);
    // 真全屏失败（如权限/策略限制）时仍保留覆盖全窗口的演示层
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }, []);

  const handleNavKey = useCallback(
    (key: string, shift: boolean): boolean => {
      switch (key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
          go(current + 1);
          return true;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
          go(current - 1);
          return true;
        case 'Home':
          go(0);
          return true;
        case 'End':
          go(total - 1);
          return true;
        case 'F5':
          startPresent();
          return true;
        case 'Enter':
          if (shift) {
            startPresent();
            return true;
          }
          return false;
        default:
          return false;
      }
    },
    [current, total, go, startPresent],
  );

  useEffect(() => {
    if (!presenting) return;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        exitPresent();
        return;
      }
      if (e.key === 'F5') return;
      if (handleNavKey(e.key, e.shiftKey)) e.preventDefault();
    };
    const onFs = (): void => {
      if (!document.fullscreenElement) setPresenting(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [presenting, handleNavKey, exitPresent]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (presenting) return;
    if (handleNavKey(e.key, e.shiftKey)) e.preventDefault();
  };

  const stageW = Math.max(0, Math.floor(Math.min(stage.w, stage.h / RATIO)));
  const presentW = Math.floor(Math.min(win.w, win.h / RATIO));
  const slide = deck.slides[current];
  const ls = laid.slides[current];

  return (
    <div
      ref={rootRef}
      className={`hy-pptx${className ? ` ${className}` : ''}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={str.preview(deck.title)}
      style={{
        display: 'flex',
        flexDirection: compact ? 'column' : 'row',
        height: '100%',
        minHeight: 320,
        background: 'var(--hy-bg)',
        color: 'var(--hy-text)',
        fontFamily: 'var(--font-ui, "Inter", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif)',
        ...style,
      }}
    >
      <style>{CSS}</style>
      <nav
        aria-label={str.thumbnails}
        style={
          compact
            ? { order: 2, flex: 'none', overflowX: 'auto', overflowY: 'hidden', padding: '4px 12px 12px', display: 'flex', flexDirection: 'row', gap: 8 }
            : { width: THUMB_W + 52, flex: 'none', overflowY: 'auto', padding: '16px 12px 16px 8px', display: 'flex', flexDirection: 'column', gap: 12 }
        }
      >
        {laid.slides.map((s, i) => {
          const src = deck.slides[i];
          if (!src) return null;
          return (
            <div key={src.id ?? i} className="hy-pptx-row" data-active={i === current} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              {!compact && <span className="hy-pptx-num">{i + 1}</span>}
              <button
                ref={(el) => {
                  thumbRefs.current[i] = el;
                }}
                type="button"
                className="hy-pptx-thumb"
                aria-current={i === current}
                aria-label={str.slide(i + 1)}
                title={s.warnings.length ? s.warnings.join('\n') : undefined}
                onClick={() => go(i)}
                tabIndex={-1}
              >
                <SlideView slide={src} theme={laid.theme} width={compact ? COMPACT_THUMB_W : THUMB_W} laidOut={s} resolveImageUrl={resolveImageUrl} />
                {s.warnings.length > 0 && (
                  <span
                    aria-label={str.layoutWarning}
                    style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, borderRadius: 4, background: 'var(--warning, #D9822B)' }}
                  />
                )}
              </button>
            </div>
          );
        })}
      </nav>

      <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', padding: compact ? '12px 12px 8px' : '16px 24px 12px 12px', gap: 12 }}>
        <div ref={stageRef} style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {slide && ls && stageW > 0 && (
            <div className="hy-pptx-stage-card">
              <SlideView slide={slide} theme={laid.theme} width={stageW} laidOut={ls} resolveImageUrl={resolveImageUrl} />
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
          <button type="button" className="hy-pptx-btn" onClick={() => go(current - 1)} disabled={current <= 0} aria-label={str.prev} title={`${str.prev} (←)`}>
            <Icon d={ICON_PREV} />
          </button>
          <span style={{ fontSize: 13, color: 'var(--hy-text2)', minWidth: 56, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
            {total === 0 ? '0 / 0' : `${current + 1} / ${total}`}
          </span>
          <button type="button" className="hy-pptx-btn" onClick={() => go(current + 1)} disabled={current >= total - 1} aria-label={str.next} title={`${str.next} (→)`}>
            <Icon d={ICON_NEXT} />
          </button>
          <span
            style={{ flex: 1, minWidth: 0, margin: '0 12px', fontSize: 13, color: 'var(--hy-text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            title={deck.title}
          >
            {deck.title}
          </span>
          <button type="button" className="hy-pptx-btn hy-primary" onClick={startPresent} disabled={total === 0} title={`${str.present} (F5)`}>
            <Icon d={ICON_PLAY} size={16} />
            {str.present}
          </button>
        </div>

        {showNotes && slide?.notes && (
          <div
            style={{
              flex: 'none',
              maxHeight: 96,
              overflowY: 'auto',
              padding: '8px 12px',
              borderRadius: 8,
              background: 'var(--hy-subtle)',
              fontSize: 13,
              lineHeight: 1.6,
              color: 'var(--hy-text2)',
              whiteSpace: 'pre-wrap',
            }}
          >
            <span style={{ color: 'var(--hy-text3)', marginRight: 8 }}>{str.notes}</span>
            {slide.notes}
          </div>
        )}
      </main>

      {presenting && slide && ls && (
        <div className="hy-pptx-present" role="dialog" aria-label={str.presentMode} onClick={() => go(current + 1)}>
          <SlideView slide={slide} theme={laid.theme} width={presentW} laidOut={ls} resolveImageUrl={resolveImageUrl} />
          <div className="hy-pptx-present-hud" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="hy-pptx-btn" onClick={() => go(current - 1)} disabled={current <= 0} aria-label={str.prev}>
              <Icon d={ICON_PREV} />
            </button>
            <span style={{ fontSize: 13, minWidth: 52, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{`${current + 1} / ${total}`}</span>
            <button type="button" className="hy-pptx-btn" onClick={() => go(current + 1)} disabled={current >= total - 1} aria-label={str.next}>
              <Icon d={ICON_NEXT} />
            </button>
            <button type="button" className="hy-pptx-btn" onClick={exitPresent} aria-label={`${str.exitPresent} (Esc)`} title={`${str.exitPresent} (Esc)`}>
              <Icon d={ICON_CLOSE} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
