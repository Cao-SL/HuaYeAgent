import { useEffect, useState, type RefObject } from 'react';
import { api } from '../../../lib/api';
import { useApp } from '../../../stores/app';
import { avoidToasts, toastRegion } from './toast-space';

type Box = { x: number; y: number; width: number; height: number };

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** 菜单、浮层、对话框；提示气泡不算，否则鼠标划过按钮网页就会闪一下 */
const OVERLAY = '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]';

/** body 下面有没有浮层压在这个区域上。组件库都把浮层挂在 body 的直接子元素里 */
function isCovered(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  for (const child of document.body.children) {
    if (child.contains(el)) continue;
    const layers = [...(child.matches(OVERLAY) ? [child] : []), ...child.querySelectorAll(OVERLAY)];
    if (layers.some((l) => overlaps(l.getBoundingClientRect(), rect))) return true;
  }
  return false;
}

/**
 * 网页是贴在窗口上的原生视图，会盖住所有 DOM。这里把占位元素的位置汇报给主进程，
 * 并在有东西要显示在它上面时让它让开。返回值表示现在是不是因为被遮挡而隐藏着。
 */
export function useNativeView(ref: RefObject<HTMLElement | null>, show: boolean): boolean {
  const modal = useApp((s) => s.settingsOpen || s.commandOpen || s.shortcutsOpen || s.connectRemoteOpen);
  const [overlay, setOverlay] = useState(false);
  const [dragging, setDragging] = useState(false);
  const active = show && !modal && !overlay && !dragging;

  useEffect(() => {
    if (!show) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      // 浮层先挂到页面上，下一帧才定位
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setOverlay(!!ref.current && isCovered(ref.current)));
      });
    };
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true });
    check();
    return () => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      setOverlay(false);
    };
  }, [ref, show]);

  useEffect(() => {
    if (!show) return;
    // 拖动分隔线、拖动面板排序时，指针一移到网页上方，界面就收不到事件了
    const start = (e: Event) => {
      if (e.type === 'dragstart' || (e.target instanceof Element && e.target.closest('[role="separator"]'))) setDragging(true);
    };
    const end = () => setDragging(false);
    const starts = ['pointerdown', 'dragstart'];
    const ends = ['pointerup', 'pointercancel', 'dragend', 'drop', 'blur'];
    for (const n of starts) window.addEventListener(n, start, true);
    for (const n of ends) window.addEventListener(n, end, true);
    return () => {
      for (const n of starts) window.removeEventListener(n, start, true);
      for (const n of ends) window.removeEventListener(n, end, true);
      setDragging(false);
    };
  }, [show]);

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    let frame = 0;
    let last = '';
    const report = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      // toast 要停留好几秒，整个藏起来太打扰，只让出被它占住的那一头（toast 靠上让顶边，靠下让底边）
      const { top, bottom } = avoidToasts(r);
      const height = bottom - top;
      const rect = r.width > 0 && height > 0 ? { x: r.x, y: top, width: r.width, height } : null;
      const key = JSON.stringify(rect);
      if (key === last) return;
      last = key;
      void api.browser.setBounds(rect);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(report);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const toasts = new MutationObserver(schedule);
    const region = toastRegion();
    if (region) toasts.observe(region, { childList: true, subtree: true, attributeFilter: ['style', 'data-expanded', 'data-visible'] });
    window.addEventListener('resize', schedule);
    // 只挪位置、尺寸不变时（调整面板顺序、改别的面板高度）ResizeObserver 不会通知
    const off = useApp.subscribe(schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      toasts.disconnect();
      window.removeEventListener('resize', schedule);
      off();
      void api.browser.setBounds(null);
    };
  }, [ref, active]);

  return show && (modal || overlay);
}
