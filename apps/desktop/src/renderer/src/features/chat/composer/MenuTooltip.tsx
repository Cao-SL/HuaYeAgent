import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Tooltip, type TooltipProps } from '@huaye/ui';

/** 关闭动画结束后焦点才回到触发器，窗口要比动画长 */
const FOCUS_RETURN_MS = 400;

/**
 * 菜单 / 浮层触发器的 Tooltip。选完一项后焦点会回到触发器，Radix 把它当成键盘聚焦而立刻弹出 Tooltip，
 * 正好挡住刚改好的内容，所以菜单打开时和刚关闭的一小段时间内不显示。
 */
export function MenuTooltip({
  menuOpen,
  ...props
}: Omit<TooltipProps, 'open' | 'onOpenChange' | 'disabled'> & { menuOpen: boolean }): ReactElement {
  const [open, setOpen] = useState(false);
  const closedAt = useRef(-Infinity);

  useEffect(() => {
    if (!menuOpen) return;
    setOpen(false);
    return () => {
      closedAt.current = performance.now();
    };
  }, [menuOpen]);

  return (
    <Tooltip
      {...props}
      open={open && !menuOpen}
      onOpenChange={(next) => {
        if (next && (menuOpen || performance.now() - closedAt.current < FOCUS_RETURN_MS)) return;
        setOpen(next);
      }}
    />
  );
}
