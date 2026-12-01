import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatShortcut } from '../lib/platform';
import { useUiStrings } from '../lib/ui-strings';
import { Kbd } from './kbd';
import { glassSurface } from './popover';

export interface CommandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeholder?: string;
  /** 无匹配时的文案 */
  emptyText?: ReactNode;
  /** 受控搜索词（可选） */
  search?: string;
  onSearchChange?: (search: string) => void;
  /** 底部操作提示，默认显示 ↑↓ / ↵ / Esc */
  footer?: ReactNode | false;
  /** 自定义过滤；默认使用 cmdk 内置的模糊匹配（command-score） */
  filter?: (value: string, search: string, keywords?: string[]) => number;
  loop?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 命令面板外壳（Ctrl+K）。用 Radix Dialog 自行包裹 cmdk，而不是 Command.Dialog，
 * 以便完全掌控遮罩、动效与读屏标题。
 */
export function CommandDialog({
  open,
  onOpenChange,
  placeholder,
  emptyText,
  search,
  onSearchChange,
  footer,
  filter,
  loop = true,
  className,
  children,
}: CommandDialogProps) {
  const strings = useUiStrings();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            'fixed top-[14vh] left-1/2 z-50 w-[calc(100vw-32px)] max-w-[600px] -translate-x-1/2 overflow-hidden',
            'rounded-xl',
            glassSurface,
            'data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out',
            className,
          )}
        >
          <DialogPrimitive.Title className="sr-only">{strings.commandPalette}</DialogPrimitive.Title>
          <Command loop={loop} filter={filter} className="flex flex-col">
            <div className="flex items-center gap-2.5 border-b border-border px-3.5">
              <Search className="size-4.5 shrink-0 text-tertiary" strokeWidth={1.75} />
              <Command.Input
                value={search}
                onValueChange={onSearchChange}
                placeholder={placeholder ?? strings.commandPlaceholder}
                className="h-11 min-w-0 flex-1 bg-transparent text-md text-primary outline-none placeholder:text-tertiary"
              />
              <Kbd size="sm">Esc</Kbd>
            </div>
            <Command.List className="h-(--cmdk-list-height) max-h-[min(420px,56vh)] scroll-py-1 overflow-y-auto overscroll-contain p-1 transition-[height] duration-normal ease-standard">
              <Command.Empty className="flex h-20 items-center justify-center text-sm text-tertiary">{emptyText ?? strings.commandEmpty}</Command.Empty>
              {children}
            </Command.List>
            {footer === false ? null : (
              <div className="flex h-8 items-center gap-4 border-t border-border px-3.5 text-xs text-tertiary">
                {footer ?? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <Kbd keys={['↑', '↓']} size="sm" />
                      {strings.commandSelect}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Kbd size="sm">↵</Kbd>
                      {strings.commandRun}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Kbd size="sm">Esc</Kbd>
                      {strings.close}
                    </span>
                  </>
                )}
              </div>
            )}
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export const CommandGroup = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Command.Group>>(
  function CommandGroup({ className, ...props }, ref) {
    return (
      <Command.Group
        ref={ref}
        className={cn(
          '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-0.5',
          '[&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-tertiary',
          className,
        )}
        {...props}
      />
    );
  },
);

export const CommandSeparator = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Command.Separator>>(
  function CommandSeparator({ className, ...props }, ref) {
    return <Command.Separator ref={ref} className={cn('mx-2 my-1 h-px bg-border', className)} {...props} />;
  },
);

export interface CommandItemProps extends ComponentPropsWithoutRef<typeof Command.Item> {
  icon?: ReactNode;
  /** 右侧快捷键提示，如 'Ctrl+N' */
  shortcut?: string;
  /** 标题后的次要说明 */
  description?: ReactNode;
}

export const CommandItem = forwardRef<HTMLDivElement, CommandItemProps>(function CommandItem(
  { icon, shortcut, description, className, children, ...props },
  ref,
) {
  return (
    <Command.Item
      ref={ref}
      className={cn(
        // 与菜单一致：选中项主色底白字，切换即时无过渡
        'group/item relative flex h-8 cursor-default items-center gap-2 rounded-sm px-2 text-sm text-primary outline-none select-none',
        'data-[selected=true]:bg-accent data-[selected=true]:text-on-accent',
        'data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-40',
        '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-secondary [&_svg]:[stroke-width:1.75]',
        'data-[selected=true]:[&_svg]:text-on-accent',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
      {description ? (
        <span className="min-w-0 truncate text-xs text-tertiary group-data-[selected=true]/item:text-on-accent/75">
          {description}
        </span>
      ) : null}
      {shortcut ? (
        <span className="ml-auto shrink-0 pl-3 text-xs tracking-wide text-tertiary group-data-[selected=true]/item:text-on-accent/80">
          {formatShortcut(shortcut)}
        </span>
      ) : null}
    </Command.Item>
  );
});

export interface CommandAction {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  shortcut?: string;
  /** 额外的搜索关键词（拼音、英文别名等） */
  keywords?: string[];
  disabled?: boolean;
  onSelect: () => void;
}

export interface CommandActionGroup {
  heading?: string;
  items: CommandAction[];
}

export interface CommandPaletteProps extends Omit<CommandDialogProps, 'children'> {
  groups: CommandActionGroup[];
  /** 选中后自动关闭，默认 true */
  closeOnSelect?: boolean;
}

/** 数据驱动的命令面板：传入分组与动作即可。 */
export function CommandPalette({ groups, closeOnSelect = true, onOpenChange, ...props }: CommandPaletteProps) {
  return (
    <CommandDialog onOpenChange={onOpenChange} {...props}>
      {groups.map((group, gi) => (
        <CommandGroup key={group.heading ?? gi} heading={group.heading}>
          {group.items.map((item) => (
            <CommandItem
              key={item.id}
              // value 需唯一，否则同名项会被 cmdk 视为同一项
              value={`${item.label} ${item.id}`}
              keywords={[item.label, ...(item.description ? [item.description] : []), ...(item.keywords ?? [])]}
              icon={item.icon}
              shortcut={item.shortcut}
              description={item.description}
              disabled={item.disabled}
              onSelect={() => {
                item.onSelect();
                if (closeOnSelect) onOpenChange(false);
              }}
            >
              {item.label}
            </CommandItem>
          ))}
        </CommandGroup>
      ))}
    </CommandDialog>
  );
}
