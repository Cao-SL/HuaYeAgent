import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { formatKey, formatShortcut, isMacPlatform, parseShortcut } from '../lib/platform';

export { parseShortcut };

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  /** 组合键，如 ['Ctrl', 'K']（「Ctrl」在 macOS 上显示为 ⌘）；传 children 时忽略 */
  keys?: string[];
  size?: 'sm' | 'md';
}

const keyClass = (size: 'sm' | 'md') =>
  cn(
    'inline-flex items-center justify-center rounded-sm border border-border bg-subtle font-sans font-medium whitespace-nowrap text-secondary',
    size === 'sm' ? 'h-4.5 min-w-4.5 px-1 text-[11px] leading-none' : 'h-5 min-w-5 px-1.5 text-xs leading-none',
  );

/**
 * 键盘按键提示。按平台显示：macOS 合并为一枚键帽「⇧⌘K」，Windows 为「Ctrl」「Shift」「K」多枚键帽。
 */
export const Kbd = forwardRef<HTMLElement, KbdProps>(function Kbd({ keys, size = 'md', className, children, ...props }, ref) {
  if (children !== undefined || !keys) {
    const text = typeof children === 'string' ? formatKey(children) : children;
    return (
      <kbd ref={ref} className={cn(keyClass(size), className)} {...props}>
        {text}
      </kbd>
    );
  }
  if (isMacPlatform()) {
    return (
      <kbd ref={ref} className={cn(keyClass(size), 'tracking-wider', className)} {...props}>
        {formatShortcut(keys.join('+'), true)}
      </kbd>
    );
  }
  return (
    <span ref={ref} className={cn('inline-flex items-center gap-0.5', className)} {...props}>
      {keys.map((k, i) => (
        <kbd key={`${k}-${i}`} className={keyClass(size)}>
          {formatKey(k, false)}
        </kbd>
      ))}
    </span>
  );
});
