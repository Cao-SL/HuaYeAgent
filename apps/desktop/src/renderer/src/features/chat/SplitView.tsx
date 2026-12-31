import { useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import { cn } from '@huaye/ui';
import { ResizeHandle } from '../../components/ResizeHandle';
import { MIN_SPLIT_WIDTH, clampRatio, splitSides, type SplitSide } from '../../lib/split';
import { ConversationScope, useApp } from '../../stores/app';
import { focusComposer } from '../command/use-shortcuts';
import { ChatView } from './ChatView';
import { SPLIT_CLOSE_ATTR } from './split-close';
import { useT } from '../../i18n';

/**
 * 对话主区：平时一个对话区，分屏时左右各一个。
 * 宽度放不下两侧时只显示有焦点的一侧，另一侧隐藏着，滚动位置和没发出的内容都还在。
 */
export function SplitView(): ReactElement {
  const mainId = useApp((s) => splitSides(s).main);
  const splitId = useApp((s) => s.splitId);
  const activeId = useApp((s) => s.activeId);
  const focus = useApp((s) => s.splitFocus);
  const mainSlot = useApp((s) => s.mainSlot);
  const ratio = useApp((s) => s.splitRatio);
  const split = splitId !== null;
  const single = useApp((s) => s.splitSingle) && split;
  const root = useRef<HTMLDivElement>(null);
  const t = useT();

  useLayoutEffect(() => {
    const el = root.current;
    const { setSplitSingle } = useApp.getState();
    if (!el || !split) return setSplitSingle(false);
    // 减 1：缩放比例不是整数时，宽度会被舍入
    const measure = (): void => setSplitSingle(el.clientWidth < MIN_SPLIT_WIDTH * 2 - 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [split]);

  // 从侧栏、快捷键切换或关掉一侧时，键盘焦点跟着到有焦点的输入框；用户自己点过去的，焦点已经在他点的地方
  const byHand = useRef(false);
  const prev = useRef({ activeId, split });
  useEffect(() => {
    const before = prev.current;
    prev.current = { activeId, split };
    const clicked = byHand.current;
    byHand.current = false;
    if (clicked || !(split || before.split)) return;
    if (before.activeId === activeId && before.split === split) return;
    requestAnimationFrame(focusComposer);
  }, [activeId, split]);

  const focusByHand = (side: SplitSide, target: EventTarget): void => {
    const app = useApp.getState();
    if (!split || app.splitFocus === side) return;
    if (target instanceof Element && target.closest(`[${SPLIT_CLOSE_ATTR}]`)) return;
    byHand.current = true;
    app.focusSplit(side);
  };

  const resize = (dx: number): void => {
    const total = root.current?.clientWidth ?? 0;
    if (total === 0) return;
    const app = useApp.getState();
    app.setSplitRatio(clampRatio(clampRatio(app.splitRatio, total) + dx / total, total));
  };

  const renderSide = (side: SplitSide, id: string | null, slot: number): ReactElement => {
    const focused = !split || focus === side;
    const hidden = single && !focused;
    const paired = split && !single;
    return (
      <section
        key={slot}
        aria-label={split ? t(side === 'main' ? 'split.left' : 'split.right') : undefined}
        hidden={hidden}
        onPointerDownCapture={(e) => focusByHand(side, e.target)}
        onFocusCapture={(e) => focusByHand(side, e.target)}
        style={paired ? { flex: `${side === 'main' ? ratio : 1 - ratio} 1 0`, minWidth: MIN_SPLIT_WIDTH } : undefined}
        className={cn(
          '@container/side relative h-full min-w-0 flex-col transition-opacity duration-normal',
          hidden ? 'hidden' : 'flex',
          !paired && 'flex-1',
          !focused && 'opacity-75',
          paired && side === 'split' && 'border-l border-border',
        )}
      >
        <ConversationScope.Provider value={id}>
          <ChatView />
        </ConversationScope.Provider>
      </section>
    );
  };

  return (
    <div ref={root} className="flex min-h-0 w-full flex-1">
      {renderSide('main', mainId, mainSlot)}
      {split && !single && <ResizeHandle key="handle" onResize={resize} />}
      {split && renderSide('split', splitId, 1 - mainSlot)}
    </div>
  );
}
