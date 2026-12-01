import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronsUpDown } from 'lucide-react';
import { forwardRef, useEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';
import { menuContentClass, menuItemClass } from './dropdown-menu';

export interface SelectOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** 选项下方的说明文字 */
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  options: SelectOption<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  placeholder?: ReactNode;
  size?: 'sm' | 'md';
  /** default：macOS 弹出按钮外观；ghost：无底色，适合输入框底栏等紧凑位置 */
  variant?: 'default' | 'ghost';
  disabled?: boolean;
  invalid?: boolean;
  align?: 'start' | 'center' | 'end';
  className?: string;
  contentClassName?: string;
  'aria-label'?: string;
  id?: string;
}

/**
 * macOS 风格弹出按钮（Pop-up Button）。基于 Radix DropdownMenu 的 RadioGroup：
 * 键盘上下选择、Enter 确认、Typeahead 开箱即用；打开时高亮当前选中项（主色底白字），左侧打勾。
 */
function SelectInner<T extends string>(
  {
    options,
    value,
    defaultValue,
    onValueChange,
    placeholder,
    size = 'md',
    variant = 'default',
    disabled,
    invalid,
    align = 'start',
    className,
    contentClassName,
    id,
    'aria-label': ariaLabel,
  }: SelectProps<T>,
  ref: Ref<HTMLButtonElement>,
) {
  const strings = useUiStrings();
  const [inner, setInner] = useState<T | undefined>(defaultValue);
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const current = value !== undefined ? value : inner;
  const selected = options.find((o) => o.value === current);

  // 与系统弹出菜单一致：打开时把焦点（即高亮）放到当前选中项上
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      contentRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][data-state="checked"]')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        ref={ref}
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        className={cn(
          'group inline-flex min-w-0 items-center justify-between gap-1.5 text-left text-primary outline-none',
          'transition-[background-color,box-shadow,color]',
          'focus-visible:ring-3 focus-visible:ring-accent/25',
          'disabled:cursor-not-allowed disabled:opacity-50',
          variant === 'default'
            ? 'bg-control shadow-control hover:bg-control-hover aria-invalid:ring-2 aria-invalid:ring-danger/40'
            : 'text-secondary hover:bg-subtle hover:text-primary data-[state=open]:bg-subtle data-[state=open]:text-primary',
          size === 'sm' ? 'h-6 rounded-sm pr-1 pl-2 text-xs' : 'h-7 rounded-md pr-1.5 pl-2.5 text-sm',
          '[&_svg]:shrink-0 [&_svg]:[stroke-width:1.75]',
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-secondary">
          {selected?.icon}
          <span className={cn('truncate', !selected && 'text-tertiary')}>{selected ? selected.label : (placeholder ?? strings.selectPlaceholder)}</span>
        </span>
        <ChevronsUpDown className={cn('text-tertiary', size === 'sm' ? 'size-3' : 'size-3.5')} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          ref={contentRef}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            menuContentClass,
            'max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-(--radix-dropdown-menu-trigger-width)',
            'origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto',
            contentClassName,
          )}
        >
          <Menu.RadioGroup
            value={current ?? ''}
            onValueChange={(v) => {
              const next = v as T;
              if (value === undefined) setInner(next);
              onValueChange?.(next);
            }}
          >
            {options.map((o) => (
              <Menu.RadioItem
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className={cn(menuItemClass, 'pl-6', o.description ? 'items-start py-1' : undefined)}
              >
                <span className={cn('absolute left-1.5 flex size-3.5 items-center justify-center', o.description && 'top-1.5')}>
                  <Menu.ItemIndicator className="flex">
                    <Check className="text-current!" strokeWidth={2.25} />
                  </Menu.ItemIndicator>
                </span>
                {o.icon ? <span className={cn('flex', o.description && 'mt-0.5')}>{o.icon}</span> : null}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{o.label}</span>
                  {o.description ? (
                    <span className="text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/75">{o.description}</span>
                  ) : null}
                </span>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export const Select = forwardRef(SelectInner) as <T extends string = string>(
  props: SelectProps<T> & { ref?: Ref<HTMLButtonElement> },
) => ReactElement;
