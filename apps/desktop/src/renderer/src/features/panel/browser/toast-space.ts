/** 一条 toast 的最终位置；直接量元素会量到进出场动画的中间状态 */
export interface ToastBox {
  index: number;
  /** 完整高度，以及展开时离这一叠的起始边多远 */
  height: number;
  offset: number;
  expanded: boolean;
}

/** 这一叠 toast 从起始边（靠上时是顶边，靠下时是底边）起占多高。收起时每条都压成最前面那条的高度，后面的各露出一条边 */
export function toastStackHeight(boxes: readonly ToastBox[], frontHeight: number, gap: number): number {
  return Math.max(0, ...boxes.map((b) => (b.expanded ? b.offset + b.height : frontHeight + b.index * gap)));
}

/** 一叠 toast 在窗口里的位置：从 edge 开始，靠上时往下排，靠下时往上排 */
export interface ToastStack {
  side: 'top' | 'bottom';
  edge: number;
  height: number;
}

export interface Span {
  top: number;
  bottom: number;
}

/** 和 toast 之间留一点空，网页不会紧贴着提示条的边 */
const MARGIN = 8;

/**
 * 让出 toast 之后，区域还剩下的上下边。没挡住就原样返回；整块都被挡住时 bottom 不大于 top。
 * 只有 toast 本身压到区域才让：网页顶边离标题栏很近，只为那点留白就让，每来一条提示网页都会上下跳几个像素。
 */
export function spanBesideToasts({ top, bottom }: Span, { side, edge, height }: ToastStack): Span {
  const near = side === 'top' ? edge : edge - height;
  const far = near + height;
  if (height <= 0 || far <= top || near >= bottom) return { top, bottom };
  return side === 'top' ? { top: far + MARGIN, bottom } : { top, bottom: near - MARGIN };
}

const px = (el: HTMLElement, name: string) => Number.parseFloat(el.style.getPropertyValue(name)) || 0;

/** toast 容器一直在页面上，里面的列表有 toast 时才出现 */
export function toastRegion(): Element | null {
  return document.querySelector('section[data-react-aria-top-layer][aria-live]');
}

/** 页面上现在这一叠 toast；没有，或者和这个区域左右错开时返回 null */
function readToastStack(rect: DOMRect): ToastStack | null {
  const list = toastRegion()?.querySelector<HTMLElement>('[data-sonner-toaster]');
  if (!list) return null;
  const at = list.getBoundingClientRect();
  if (at.right <= rect.left || at.left >= rect.right) return null;
  const boxes = [...list.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')].map((el) => ({
    index: Number(el.dataset.index) || 0,
    height: px(el, '--initial-height'),
    offset: px(el, '--offset'),
    expanded: el.dataset.expanded === 'true',
  }));
  const side = list.dataset.yPosition === 'top' ? 'top' : 'bottom';
  return {
    side,
    edge: side === 'top' ? at.top : at.bottom,
    height: toastStackHeight(boxes, px(list, '--front-toast-height'), px(list, '--gap')),
  };
}

/** 这个区域避开 toast 之后的上下边 */
export function avoidToasts(rect: DOMRect): Span {
  const stack = readToastStack(rect);
  return stack ? spanBesideToasts(rect, stack) : { top: rect.top, bottom: rect.bottom };
}
