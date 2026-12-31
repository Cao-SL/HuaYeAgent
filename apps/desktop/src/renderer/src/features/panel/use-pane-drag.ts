import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { useApp, type PaneId } from '../../stores/app';
import { DRAG_THRESHOLD, dropTarget } from './pane-layout';

export interface PaneDrag {
  id: PaneId;
  /** 落点指示线相对面板列顶部的位置；null 表示松手后位置不变 */
  line: number | null;
}

/** 按住标题条上下拖动排序。松手落位，Esc 取消，移动很小时当作点击 */
export function usePaneDrag(
  column: RefObject<HTMLElement | null>,
  sections: RefObject<Partial<Record<PaneId, HTMLElement | null>>>,
): { drag: PaneDrag | null; startDrag(id: PaneId, e: ReactPointerEvent<HTMLElement>): void } {
  const [drag, setDrag] = useState<PaneDrag | null>(null);
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);

  const startDrag = useCallback(
    (id: PaneId, e: ReactPointerEvent<HTMLElement>): void => {
      if (e.button !== 0 || useApp.getState().panel.panes.length < 2) return;
      cancel.current?.();
      const el = e.currentTarget;
      const { pointerId, clientX, clientY } = e;
      let dragging = false;
      let index: number | null = null;

      const finish = (commit: boolean): void => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onCancel);
        el.removeEventListener('lostpointercapture', onCancel);
        window.removeEventListener('keydown', onKey, true);
        if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
        cancel.current = undefined;
        if (!dragging) return;
        document.body.style.cursor = '';
        setDrag(null);
        if (commit && index !== null) useApp.getState().movePane(id, index);
      };
      const onUp = (): void => finish(true);
      const onCancel = (): void => finish(false);
      const onKey = (ev: KeyboardEvent): void => {
        if (!dragging || ev.key !== 'Escape') return;
        // 拖动中的 Esc 只取消拖动，不能同时关掉别的东西
        ev.preventDefault();
        ev.stopImmediatePropagation();
        finish(false);
      };
      const onMove = (ev: PointerEvent): void => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) <= DRAG_THRESHOLD) return;
          dragging = true;
          document.body.style.cursor = 'grabbing';
        }
        // 拖动途中面板可能被快捷键关掉或打开，每次都按最新的列表算
        const { panes } = useApp.getState().panel;
        const from = panes.indexOf(id);
        const origin = column.current?.getBoundingClientRect().top;
        if (from < 0 || origin === undefined) return finish(false);
        const spans = panes.map((p) => {
          const r = sections.current?.[p]?.getBoundingClientRect();
          return { top: (r?.top ?? 0) - origin, bottom: (r?.bottom ?? 0) - origin };
        });
        const target = dropTarget(spans, from, ev.clientY - origin);
        index = target?.index ?? null;
        const line = target?.line ?? null;
        setDrag((prev) => (prev?.id === id && prev.line === line ? prev : { id, line }));
      };

      // 捕获指针：拖得快、拖到终端或网页上方时也不会丢事件
      el.setPointerCapture(pointerId);
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onCancel);
      el.addEventListener('lostpointercapture', onCancel);
      window.addEventListener('keydown', onKey, true);
      cancel.current = onCancel;
    },
    [column, sections],
  );

  return { drag, startDrag };
}
