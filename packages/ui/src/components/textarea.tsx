import { forwardRef, useCallback, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { fieldBase } from './input';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** 随内容自动增高 */
  autoResize?: boolean;
  /** 自动增高时的最大高度（px），超出后滚动 */
  maxHeight?: number;
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { autoResize = false, maxHeight = 320, invalid, className, onInput, value, rows = 3, ...props },
  forwardedRef,
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef],
  );

  const resize = useCallback(() => {
    const el = innerRef.current;
    if (!el || !autoResize) return;
    el.style.height = 'auto';
    // +2 补上上下边框，避免出现 1px 的多余滚动
    const full = el.scrollHeight + 2;
    el.style.height = `${Math.min(full, maxHeight)}px`;
    el.style.overflowY = full > maxHeight ? 'auto' : 'hidden';
  }, [autoResize, maxHeight]);

  // 受控值由外部改变（如发送后清空）时也要重新计算高度
  useLayoutEffect(resize, [resize, value]);

  return (
    <textarea
      ref={setRef}
      rows={rows}
      value={value}
      aria-invalid={invalid || undefined}
      onInput={(e) => {
        resize();
        onInput?.(e);
      }}
      className={cn(
        fieldBase,
        'block min-h-7 px-2.5 py-1.5 leading-relaxed',
        autoResize ? 'resize-none' : 'resize-y',
        className,
      )}
      {...props}
    />
  );
});
