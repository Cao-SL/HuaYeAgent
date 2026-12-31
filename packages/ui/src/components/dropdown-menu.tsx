import * as Menu from '@radix-ui/react-dropdown-menu';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useMenuNumberKeys, type MenuNumberKeysProps } from '../lib/menu-number-keys';
import {
  MenuCheckMark,
  MenuItemBody,
  MenuShortcut,
  MenuSubArrow,
  menuContentClass,
  menuDangerItemClass,
  menuItemClass,
  menuLabelClass,
  menuSeparatorClass,
  menuSubTriggerClass,
} from './menu-shared';

export { menuContentClass, menuItemClass };

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuSub = Menu.Sub;
export const DropdownMenuRadioGroup = Menu.RadioGroup;
export const DropdownMenuPortal = Menu.Portal;
export const DropdownMenuShortcut = MenuShortcut;

export const DropdownMenuContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.Content> & MenuNumberKeysProps
>(function DropdownMenuContent(
  { className, sideOffset = 4, align = 'start', numberKeys = false, onKeyDown, ...props },
  ref,
) {
  const numberKeyProps = useMenuNumberKeys(numberKeys, ref, onKeyDown);
  return (
    <Menu.Portal>
      <Menu.Content
        sideOffset={sideOffset}
        align={align}
        collisionPadding={8}
        className={cn(
          menuContentClass,
          'max-h-(--radix-dropdown-menu-content-available-height) origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto',
          className,
        )}
        {...props}
        {...numberKeyProps}
      />
    </Menu.Portal>
  );
});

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
      className={cn(menuItemClass, inset && 'pl-6', danger && menuDangerItemClass, className)}
      {...props}
    >
      <MenuItemBody icon={icon} shortcut={shortcut}>
        {children}
      </MenuItemBody>
    </Menu.Item>
  );
});

export const DropdownMenuCheckboxItem = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.CheckboxItem> & { shortcut?: string }
>(function DropdownMenuCheckboxItem({ className, children, shortcut, ...props }, ref) {
  return (
    <Menu.CheckboxItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
      <MenuCheckMark indicator={Menu.ItemIndicator} />
      <MenuItemBody shortcut={shortcut}>{children}</MenuItemBody>
    </Menu.CheckboxItem>
  );
});

export const DropdownMenuRadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.RadioItem>>(
  function DropdownMenuRadioItem({ className, children, ...props }, ref) {
    return (
      <Menu.RadioItem ref={ref} className={cn(menuItemClass, 'pl-6', className)} {...props}>
        <MenuCheckMark indicator={Menu.ItemIndicator} />
        <MenuItemBody>{children}</MenuItemBody>
      </Menu.RadioItem>
    );
  },
);

export const DropdownMenuLabel = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.Label> & { inset?: boolean }
>(function DropdownMenuLabel({ className, inset, ...props }, ref) {
  return <Menu.Label ref={ref} className={cn(menuLabelClass, inset && 'pl-6', className)} {...props} />;
});

export const DropdownMenuSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Separator>>(
  function DropdownMenuSeparator({ className, ...props }, ref) {
    return <Menu.Separator ref={ref} className={cn(menuSeparatorClass, className)} {...props} />;
  },
);

export const DropdownMenuSubTrigger = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubTrigger> & { icon?: ReactNode }
>(function DropdownMenuSubTrigger({ className, icon, children, ...props }, ref) {
  return (
    <Menu.SubTrigger ref={ref} className={cn(menuItemClass, menuSubTriggerClass, className)} {...props}>
      <MenuItemBody icon={icon}>{children}</MenuItemBody>
      <MenuSubArrow />
    </Menu.SubTrigger>
  );
});

export const DropdownMenuSubContent = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<typeof Menu.SubContent> & MenuNumberKeysProps
>(function DropdownMenuSubContent({ className, numberKeys = false, onKeyDown, ...props }, ref) {
  const numberKeyProps = useMenuNumberKeys(numberKeys, ref, onKeyDown);
  return (
    <Menu.Portal>
      <Menu.SubContent
        collisionPadding={8}
        className={cn(menuContentClass, 'origin-(--radix-dropdown-menu-content-transform-origin)', className)}
        {...props}
        {...numberKeyProps}
      />
    </Menu.Portal>
  );
});
