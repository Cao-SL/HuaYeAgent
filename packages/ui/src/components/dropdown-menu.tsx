import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatShortcut } from '../lib/platform';
import { glassSurface } from './popover';

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuSub = Menu.Sub;
export const DropdownMenuRadioGroup = Menu.RadioGroup;
export const DropdownMenuPortal = Menu.Portal;

/**
 * macOS 弹出菜单的菜单项：紧凑（24px）、6px 圆角，高亮项为主色底白字。
 * Select 与 DropdownMenu 共用，保证所有菜单手感一致。高亮切换不加过渡，与系统菜单一样即时。
 */
export const menuItemClass =
  'group/item relative flex min-h-6 cursor-default items-center gap-2 rounded-sm px-2 py-0.5 text-sm text-primary outline-none select-none ' +
  'data-[highlighted]:bg-accent data-[highlighted]:text-on-accent ' +
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-40 ' +
  '[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-secondary [&_svg]:[stroke-width:1.75] ' +
  'data-[highlighted]:[&_svg]:text-on-accent';

/** 菜单面板：毛玻璃、12px 圆角、内边距 4px（与 6px 菜单项圆角同心）。 */
export const menuContentClass = cn(
  'z-50 min-w-44 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg p-1',
  glassSurface,
  'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
);

export const DropdownMenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Content>>(
  function DropdownMenuContent({ className, sideOffset = 4, align = 'start', ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.Content
          ref={ref}
          sideOffset={sideOffset}
          align={align}
          collisionPadding={8}
          className={cn(
            menuContentClass,
            'max-h-(--radix-dropdown-menu-content-available-height) origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto',
            className,
          )}
          {...props}
        />
      </Menu.Portal>
    );
  },
);

/** 右侧快捷键提示：与系统菜单一样用纯文字（macOS「⇧⌘N」，Windows「Ctrl+Shift+N」）。 */
export function DropdownMenuShortcut({ children, className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'ml-auto pl-6 text-xs tracking-wide text-tertiary group-data-[highlighted]/item:text-on-accent/80',
        className,
      )}
      {...props}
    >
      {typeof children === 'string' ? formatShortcut(children) : children}
    </span>
  );
}

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof Menu.Item> {
  icon?: ReactNode;
  shortcut?: string;
  /** 危险操作（删除等）：红色文字，高亮时红底白字 */
  danger?: boolean;
  /** 与带勾选标记的项对齐 */
  inset?: boolean;
}

export const DropdownMenuItem = forwardRef<HTMLDivElement, DropdownMenuItemProps>(function DropdownMenuItem(
  { icon, shortcut, danger, inset, className, children, ...props },
  ref,
) {
  return (
    <Menu.Item
      ref={ref}
      className={cn(
        menuItemClass,
        inset && 'pl-6',
        danger && 'text-danger data-[highlighted]:bg-danger [&_svg]:text-danger',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </Menu.Item>
  );
});

function CheckMark() {
  return (
    <span className="absolute left-1.5 flex size-3.5 items-center justify-center">
      <Menu.ItemIndicator className="flex">
        <Check className="text-current!" strokeWidth={2.25} />
      </Menu.ItemIndicator>
    </span>
  );
}

export const DropdownMenuCheckboxItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.CheckboxItem> & { shortcut?: string }
>(function DropdownMenuCheckboxItem({ className, children, shortcut, ...props }, ref) {
  return (
    <Menu.CheckboxItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
      <CheckMark />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </Menu.CheckboxItem>
  );
});

export const DropdownMenuRadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.RadioItem>>(
  function DropdownMenuRadioItem({ className, children, ...props }, ref) {
    return (
      <Menu.RadioItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
        <CheckMark />
        <span className="min-w-0 flex-1 truncate">{children}</span>
      </Menu.RadioItem>
    );
  },
);

export const DropdownMenuLabel = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.Label> & { inset?: boolean }
>(function DropdownMenuLabel({ className, inset, ...props }, ref) {
  return (
    <Menu.Label
      ref={ref}
      className={cn('px-2 pt-1 pb-0.5 text-xs font-medium text-tertiary', inset && 'pl-6', className)}
      {...props}
    />
  );
});

export const DropdownMenuSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Separator>>(
  function DropdownMenuSeparator({ className, ...props }, ref) {
    return <Menu.Separator ref={ref} className={cn('mx-2 my-1 h-px bg-border', className)} {...props} />;
  },
);

export const DropdownMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubTrigger> & { icon?: ReactNode }
>(function DropdownMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <Menu.SubTrigger
      ref={ref}
      className={cn(menuItemClass, 'data-[state=open]:not-data-[highlighted]:bg-subtle', className)}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ChevronRight className="ml-auto" />
    </Menu.SubTrigger>
  );
});

export const DropdownMenuSubContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.SubContent>>(
  function DropdownMenuSubContent({ className, ...props }, ref) {
    return (
      <Menu.Portal>
        <Menu.SubContent
          ref={ref}
          collisionPadding={8}
          className={cn(menuContentClass, 'origin-(--radix-dropdown-menu-content-transform-origin)', className)}
          {...props}
        />
      </Menu.Portal>
    );
  },
);
