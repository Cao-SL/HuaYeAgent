import { useCallback, type KeyboardEvent, type KeyboardEventHandler, type Ref } from 'react';

const MAX_NUMBERED_ITEMS = 9;
const MENU_ITEM_SELECTOR = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';
const EDITABLE_SELECTOR = 'input,textarea,select,[contenteditable="true"]';

/** 序号写在这个属性上，由 `menuItemClass` 里的 `::after` 显示；shortcut 元素带另一个标记，用来判断是否让位。 */
const NUMBER_ATTRIBUTE = 'data-menu-number';
const SHORTCUT_SELECTOR = '[data-menu-shortcut]';

export interface MenuNumberKeysProps {
  /** 菜单打开时按 1–9 直接触发本层第 N 个可用项，并在各项右侧显示序号 */
  numberKeys?: boolean;
}

export type NumberKeyEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'repeat'>;

/** 按键对应的菜单项；不是 1–9、带修饰键或超出范围时返回 undefined。 */
export function pickByNumberKey<T>(
  event: NumberKeyEvent,
  items: readonly T[],
  isDisabled: (item: T) => boolean,
): T | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey) return undefined;
  // 按住不放时忽略重复事件：否则数字打开子菜单后，紧接着的重复按键会误触子菜单里的项
  if (event.repeat) return undefined;
  if (!/^[1-9]$/.test(event.key)) return undefined;
  return items.filter((item) => !isDisabled(item))[Number(event.key) - 1];
}

const isItemDisabled = (item: HTMLElement) => item.hasAttribute('data-disabled');

/** 只取属于这一层菜单的项（中间可以隔着分组、单选组等普通容器）。 */
function getLayerItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (item) => item.closest('[role="menu"]') === menu,
  );
}

function clearNumbers(menu: HTMLElement) {
  for (const item of getLayerItems(menu)) item.removeAttribute(NUMBER_ATTRIBUTE);
}

function updateNumbers(menu: HTMLElement) {
  clearNumbers(menu);
  getLayerItems(menu)
    .filter((item) => !isItemDisabled(item))
    .slice(0, MAX_NUMBERED_ITEMS)
    .forEach((item, index) => {
      // 已有快捷键的项不显示序号，但仍占一个号，按键与显示才对得上
      if (!item.querySelector(SHORTCUT_SELECTOR)) item.setAttribute(NUMBER_ATTRIBUTE, String(index + 1));
    });
}

/**
 * 给菜单面板加上数字键选择，返回要传给 Radix Content / SubContent 的 ref 与 onKeyDown。
 *
 * 序号由面板统一写到 DOM 上，而不是由每个 item 自己登记：item 的顺序和禁用状态只有渲染完才确定，
 * 而且调用方可以在菜单里随意包容器，不需要额外写任何东西。
 */
export function useMenuNumberKeys(
  enabled: boolean,
  forwardedRef: Ref<HTMLDivElement>,
  onKeyDown: KeyboardEventHandler<HTMLDivElement> | undefined,
) {
  // 面板随打开/关闭挂载卸载，但外层组件一直在，所以跟着 ref 走，不能用 effect
  const ref = useCallback(
    (menu: HTMLDivElement | null) => {
      const cleanupForwarded = typeof forwardedRef === 'function' ? forwardedRef(menu) : undefined;
      if (forwardedRef && typeof forwardedRef === 'object') forwardedRef.current = menu;

      let observer: MutationObserver | undefined;
      if (menu && enabled) {
        updateNumbers(menu);
        // 菜单打开期间项可能增减或变为禁用（如异步加载的列表）
        observer = new MutationObserver(() => updateNumbers(menu));
        observer.observe(menu, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-disabled'] });
      }

      return () => {
        observer?.disconnect();
        if (menu && enabled) clearNumbers(menu);
        if (typeof cleanupForwarded === 'function') cleanupForwarded();
        else if (typeof forwardedRef === 'function') forwardedRef(null);
        else if (forwardedRef) forwardedRef.current = null;
      };
    },
    [enabled, forwardedRef],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (!enabled || event.defaultPrevented) return;
    const menu = event.currentTarget;
    const target = event.target as HTMLElement;
    // React 事件会穿过 Portal 冒泡：子菜单里的按键也会到父菜单，这里只认本层
    if (target.closest('[role="menu"]') !== menu || target.closest(EDITABLE_SELECTOR)) return;
    const item = pickByNumberKey(event, getLayerItems(menu), isItemDisabled);
    if (!item) return;
    // 同时阻止 Radix 把数字当作首字母检索
    event.preventDefault();
    item.click();
  };

  return { ref, onKeyDown: handleKeyDown };
}
