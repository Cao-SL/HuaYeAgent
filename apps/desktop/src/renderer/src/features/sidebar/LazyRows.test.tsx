import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LazyRows } from './LazyRows';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);

const html = (count: number): string =>
  renderToStaticMarkup(<LazyRows items={Array.from({ length: count }, (_, i) => i)} rowHeight="28px" render={(i) => <p key={i}>{i}</p>} />);
const rows = (s: string): number => s.split('<p>').length - 1;

describe('LazyRows', () => {
  it('renders short lists in full', () => {
    expect(rows(html(3))).toBe(3);
    expect(html(50)).not.toContain('height');
    expect(html(0)).toBe('');
  });

  it('renders only the first chunk of a long list and reserves space for the rest', () => {
    const out = html(120);
    expect(rows(out)).toBe(50);
    expect(out).toContain('calc(50 * (28px + 1px) - 1px)');
    expect(out).toContain('calc(20 * (28px + 1px) - 1px)');
  });

  it('keeps the same markup when asked to reveal a row', () => {
    const items = Array.from({ length: 120 }, (_, i) => i);
    const out = renderToStaticMarkup(<LazyRows items={items} rowHeight="28px" revealKey="70" keyOf={String} render={(i) => <p key={i}>{i}</p>} />);
    // 服务端渲染不跑 effect：滚动和提前渲染发生在挂载之后，首屏仍然只有第一块
    expect(rows(out)).toBe(50);
  });
});
