import { forwardRef, type SVGAttributes } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface SpinnerProps extends SVGAttributes<SVGSVGElement> {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** 读屏文字 */
  label?: string;
}

const sizes = { xs: 'size-3', sm: 'size-3.5', md: 'size-4', lg: 'size-6' } as const;

/** 圆弧旋转指示器；颜色继承 currentColor，放在按钮里自动与文字同色。 */
export const Spinner = forwardRef<SVGSVGElement, SpinnerProps>(function Spinner(
  { size = 'md', label, className, ...props },
  ref,
) {
  const strings = useUiStrings();
  return (
    <svg
      ref={ref}
      viewBox="0 0 24 24"
      fill="none"
      role="status"
      aria-label={label ?? strings.loading}
      className={cn('shrink-0 animate-spin', sizes[size], className)}
      {...props}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
});
