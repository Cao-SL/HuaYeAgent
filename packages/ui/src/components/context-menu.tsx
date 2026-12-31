import * as Menu from '@radix-ui/react-context-menu';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useMenuNumberKeys, type MenuNumberKeysProps } from '../lib/menu-number-keys';
import {
  MenuCheckMark,
  MenuItemBody,
  MenuSubArrow,
  menuContentClass,
  menuDangerItemClass,
  menuItemClass,
  menuLabelClass,
  menuSeparatorClass,
  menuSubTriggerClass,
} from './menu-shared';

export const ContextMenu = Menu.Root;
export const ContextMenuTrigger = Menu.Trigger;
export const ContextMenuSub = Menu.Sub;
export const ContextMenuRadioGroup = Menu.RadioGroup;

export const ContextMenuContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.Content> & MenuNumberKeysProps
>(function ContextMenuContent({ className, numberKeys = false, onKeyDown, ...props }, ref) {
  const numberKeyProps = useMenuNumberKeys(numberKeys, ref, onKeyDown);
  return (
    <Menu.Portal>
      <Menu.Content
        collisionPadding={8}
        className={cn(
          menuContentClass,
          'max-h-(--radix-context-menu-content-available-height) origin-(--radix-context-menu-content-transform-origin) overflow-y-auto',
          className,
        )}
        {...props}
        {...numberKeyProps}
      />
    </Menu.Portal>
  );
});

export interface ContextMenuItemProps extends ComponentPropsWithoutRef<typeof Menu.Item> {
  icon?: ReactNode;
  shortcut?: string;
  /** 危险操作（删除等）：红色文字，高亮时红底白字 */
  danger?: boolean;
  /** 与带勾选标记的项对齐 */
  inset?: boolean;
}

export const ContextMenuItem = forwardRef<HTMLDivElement, ContextMenuItemProps>(function ContextMenuItem(
  { icon, shortcut, danger, inset, className, children, ...props },
  ref,
) {
  return (
    <Menu.Item
      ref={ref}
      className={cn(menuItemClass, inset && 'pl-6', danger && menuDangerItemClass, className)}
      {...props}
    >
      <MenuItemBody icon={icon} shortcut={shortcut}>
        {children}
      </MenuItemBody>
    </Menu.Item>
  );
});

export const ContextMenuCheckboxItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.CheckboxItem> & { shortcut?: string }
>(function ContextMenuCheckboxItem({ className, children, shortcut, ...props }, ref) {
  return (
    <Menu.CheckboxItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
      <MenuCheckMark indicator={Menu.ItemIndicator} />
      <MenuItemBody shortcut={shortcut}>{children}</MenuItemBody>
    </Menu.CheckboxItem>
  );
});

export const ContextMenuRadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.RadioItem>>(
  function ContextMenuRadioItem({ className, children, ...props }, ref) {
    return (
      <Menu.RadioItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
        <MenuCheckMark indicator={Menu.ItemIndicator} />
        <MenuItemBody>{children}</MenuItemBody>
      </Menu.RadioItem>
    );
  },
);

export const ContextMenuLabel = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.Label> & { inset?: boolean }
>(function ContextMenuLabel({ className, inset, ...props }, ref) {
  return <Menu.Label ref={ref} className={cn(menuLabelClass, inset && 'pl-6', className)} {...props} />;
});

export const ContextMenuSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Separator>>(
  function ContextMenuSeparator({ className, ...props }, ref) {
    return <Menu.Separator ref={ref} className={cn(menuSeparatorClass, className)} {...props} />;
  },
);

export const ContextMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubTrigger> & { icon?: ReactNode }
>(function ContextMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <Menu.SubTrigger ref={ref} className={cn(menuItemClass, menuSubTriggerClass, className)} {...props}>
      <MenuItemBody icon={icon}>{children}</MenuItemBody>
      <MenuSubArrow />
    </Menu.SubTrigger>
  );
});

export const ContextMenuSubContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubContent> & MenuNumberKeysProps
>(function ContextMenuSubContent({ className, numberKeys = false, onKeyDown, ...props }, ref) {
  const numberKeyProps = useMenuNumberKeys(numberKeys, ref, onKeyDown);
  return (
    <Menu.Portal>
      <Menu.SubContent
        collisionPadding={8}
        className={cn(menuContentClass, 'origin-(--radix-context-menu-content-transform-origin)', className)}
        {...props}
        {...numberKeyProps}
      />
    </Menu.Portal>
  );
});
