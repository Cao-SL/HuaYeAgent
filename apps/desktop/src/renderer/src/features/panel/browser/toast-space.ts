/** 一条 toast 的最终位置；直接量元素会量到进出场动画的中间状态 */
export interface ToastBox {
  index: number;
  /** 完整高度，以及展开时离底边多远 */
  height: number;
  offset: number;
  expanded: boolean;
}

/** 这一叠 toast 从底边往上占多高。收起时每条都压成最前面那条的高度，后面的各露出一条边 */
export function toastStackHeight(boxes: readonly ToastBox[], frontHeight: number, gap: number): number {
  return Math.max(0, ...boxes.map((b) => (b.expanded ? b.offset + b.height : frontHeight + b.index * gap)));
}

/** toast 上方多让出一点，阴影才不会被切断 */
const MARGIN = 8;

const px = (el: HTMLElement, name: string) => Number.parseFloat(el.style.getPropertyValue(name)) || 0;

/** toast 容器一直在页面上，里面的列表有 toast 时才出现 */
export function toastRegion(): Element | null {
  return document.querySelector('section[data-react-aria-top-layer][aria-live]');
}

/** toast 挡住这个区域时，返回区域的底边应该收到哪里；没挡住返回 null */
export function toastTop(rect: DOMRect): number | null {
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
  const height = toastStackHeight(boxes, px(list, '--front-toast-height'), px(list, '--gap'));
  const top = at.bottom - height - MARGIN;
  return height > 0 && top < rect.bottom ? top : null;
}
