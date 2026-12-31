import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * 审批预览和改动汇总在出现之后才读到内容、继续长高，这时没有新消息，贴底滚动不会跟上，按钮会落到屏幕外。
 * key 变化时如果正贴着底部，就跟着内容一起往下滚，直到用户在列表里有任何操作：
 * 用户自己展开条目引起的长高不能带着列表跑。
 */
export function useFollowGrowth(box: RefObject<HTMLDivElement | null>, atBottom: boolean, key: string): RefObject<HTMLDivElement | null> {
  const content = useRef<HTMLDivElement>(null);
  const wasAtBottom = useRef(atBottom);
  wasAtBottom.current = atBottom;

  useLayoutEffect(() => {
    const el = box.current;
    const inner = content.current;
    if (!key || !el || !inner || !wasAtBottom.current) return;
    const observer = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(inner);
    const stop = (): void => observer.disconnect();
    const events = ['wheel', 'pointerdown', 'keydown'] as const;
    for (const e of events) el.addEventListener(e, stop, { passive: true });
    return () => {
      stop();
      for (const e of events) el.removeEventListener(e, stop);
    };
  }, [box, key]);

  return content;
}
