import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';

/** 一块多少行。一屏放得下二三十行，首块就能铺满 */
const CHUNK_ROWS = 50;

interface Props<T> {
  items: readonly T[];
  /** 一行的高度（CSS 长度，用设计 token 拼）；没渲染的块按它占位，滚动条才准确 */
  rowHeight: string;
  as?: 'div' | 'ul';
  render(item: T): ReactNode;
  /** 要滚到看得见的那一行（当前会话）。只在它换成另一行时滚一次：用户自己滚走之后不再拉回来 */
  revealKey?: string;
  keyOf?(item: T): string;
}

/** 第几行要滚进视野；token 每换一个目标加一，用来区分「新的目标」和「同一个目标重新渲染」 */
interface Reveal {
  index: number;
  token: number;
}

/** 焦点（含正在改的名字）或打开的菜单还在里面：卸载会让它们丢掉 */
const inUse = (el: HTMLElement): boolean => el.contains(document.activeElement) || el.querySelector('[data-state="open"]') !== null;

/**
 * 很长的列表分块渲染：只渲染看得见的和附近的块，滚远了就卸载。几千个会话一次全部渲染会让界面卡住几秒，
 * 留着不卸载则越滚越卡。外层滚动容器要带 data-scroll-root。
 */
export function LazyRows<T>({ items, rowHeight, as: Tag = 'div', render, revealKey, keyOf }: Props<T>): ReactElement | null {
  const [token, setToken] = useState(0);
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (revealKey === last.current) return;
    last.current = revealKey;
    if (revealKey !== undefined) setToken((n) => n + 1);
  }, [revealKey]);
  const index = useMemo(() => (revealKey !== undefined && keyOf ? items.findIndex((i) => keyOf(i) === revealKey) : -1), [items, revealKey, keyOf]);
  const revealIn = (at: number): Reveal | undefined => (token > 0 && index >= at && index < at + CHUNK_ROWS ? { index: index - at, token } : undefined);

  if (!items.length) return null;
  if (items.length <= CHUNK_ROWS) return <Chunk first pinned rows={items} rowHeight={rowHeight} as={Tag} render={render} reveal={revealIn(0)} />;
  const chunks: ReactElement[] = [];
  for (let at = 0; at < items.length; at += CHUNK_ROWS) {
    const rows = items.slice(at, at + CHUNK_ROWS);
    chunks.push(<Chunk key={at} first={at === 0} rows={rows} rowHeight={rowHeight} as={Tag} render={render} reveal={revealIn(at)} />);
  }
  return <>{chunks}</>;
}

function Chunk<T>({
  first,
  pinned = false,
  rows,
  rowHeight,
  as: Tag = 'div',
  render,
  reveal,
}: Pick<Props<T>, 'rowHeight' | 'as' | 'render'> & { first: boolean; pinned?: boolean; rows: readonly T[]; reveal?: Reveal }): ReactElement {
  const [shown, setShown] = useState(first);
  const box = useRef<HTMLElement | null>(null);
  const revealed = useRef(0);

  // 拆成两个数：reveal 每次渲染都是新对象，直接作依赖会让 effect 每次都跑
  const revealIndex = reveal?.index;
  const revealToken = reveal?.token;
  useLayoutEffect(() => {
    if (revealIndex === undefined || revealToken === undefined || revealed.current === revealToken) return;
    // 还没渲染的块先渲染出来，下一次再滚
    if (!shown) return setShown(true);
    revealed.current = revealToken;
    box.current?.children[revealIndex]?.scrollIntoView({ block: 'nearest' });
  }, [revealIndex, revealToken, shown]);

  useEffect(() => {
    const el = box.current;
    // 整个列表只有一块时没有卸载的必要
    if (!el || pinned) return;
    const io = new IntersectionObserver(
      (entries) => {
        const near = entries.at(-1)?.isIntersecting ?? false;
        setShown((cur) => near || (cur && inUse(el)));
      },
      // 边距只对 root 自己生效，用默认的视口作 root 就没法提前渲染
      { root: el.closest('[data-scroll-root]'), rootMargin: '200% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pinned]);

  const ref = (el: HTMLElement | null): void => void (box.current = el);
  if (shown) return <Tag ref={ref} className="space-y-px">{rows.map(render)}</Tag>;
  // 行与行之间有 1px 间隔（space-y-px）
  return <Tag ref={ref} aria-hidden style={{ height: `calc(${rows.length} * (${rowHeight} + 1px) - 1px)` }} />;
}
