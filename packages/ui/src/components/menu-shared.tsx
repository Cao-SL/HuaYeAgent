import { Check, ChevronRight } from 'lucide-react';
import type { ComponentType, HTMLAttributes, ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatShortcut } from '../lib/platform';
import { glassSurface } from './popover';

/**
 * macOS 弹出菜单的菜单项：紧凑（24px）、6px 圆角，高亮项为主色底白字。
 * Select、DropdownMenu、ContextMenu 共用，保证所有菜单手感一致。高亮切换不加过渡，与系统菜单一样即时。
 */
export const menuItemClass =
  'group/item relative flex min-h-6 cursor-default items-center gap-2 rounded-sm px-2 py-0.5 text-sm text-primary outline-none select-none ' +
  'data-[highlighted]:bg-accent data-[highlighted]:text-on-accent ' +
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-40 ' +
  '[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-secondary [&_svg]:[stroke-width:1.75] ' +
  'data-[highlighted]:[&_svg]:text-on-accent ' +
  // numberKeys 的序号（见 lib/menu-number-keys）。content 里 "/ ''" 是空的替代文本，避免读屏把序号念进菜单项名称
  "data-[menu-number]:after:ml-auto data-[menu-number]:after:pl-6 data-[menu-number]:after:text-xs data-[menu-number]:after:text-tertiary data-[menu-number]:after:content-[attr(data-menu-number)_/_''] " +
  'data-[highlighted]:data-[menu-number]:after:text-on-accent/90';

/** 菜单面板：毛玻璃、12px 圆角、内边距 4px（与 6px 菜单项圆角同心）。 */
export const menuContentClass = cn(
  'z-50 min-w-44 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg p-1',
  glassSurface,
  'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
);

export const menuDangerItemClass = 'text-danger data-[highlighted]:bg-danger [&_svg]:text-danger';
export const menuSubTriggerClass = 'data-[state=open]:not-data-[highlighted]:bg-subtle';
export const menuLabelClass = 'px-2 pt-1 pb-0.5 text-xs font-medium text-tertiary';
export const menuSeparatorClass = 'mx-2 my-1 h-px bg-border';

/** 右侧快捷键提示：与系统菜单一样用纯文字（macOS「⇧⌘N」，Windows「Ctrl+Shift+N」）。 */
export function MenuShortcut({ children, className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-menu-shortcut=""
      className={cn(
        'ml-auto pl-6 text-xs tracking-wide text-tertiary group-data-[highlighted]/item:text-on-accent/90',
        className,
      )}
      {...props}
    >
      {typeof children === 'string' ? formatShortcut(children) : children}
    </span>
  );
}

export function MenuItemBody({ icon, shortcut, children }: { icon?: ReactNode; shortcut?: string; children?: ReactNode }) {
  return (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <MenuShortcut>{shortcut}</MenuShortcut> : null}
    </>
  );
}

/** Radix 的 ItemIndicator 依赖各自菜单的 context，不能混用，所以由调用方传入。 */
export function MenuCheckMark({ indicator: Indicator }: { indicator: ComponentType<{ className?: string; children?: ReactNode }> }) {
  return (
    <span className="absolute left-1.5 flex size-3.5 items-center justify-center">
      <Indicator className="flex">
        <Check className="text-current!" strokeWidth={2.25} />
      </Indicator>
    </span>
  );
}

/** 箭头固定排在最后：序号是 ::after，否则会落到箭头右边。 */
export function MenuSubArrow() {
  return <ChevronRight className="order-last ml-auto" />;
}
