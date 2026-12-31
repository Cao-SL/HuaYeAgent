import { describe, expect, it, vi } from 'vitest';
import { revealLine, type CodeEditorView } from './reveal-line';

/** 每行 10 个字符、高 20 的文件，视口高 100 */
function fakeView(lines: number) {
  const dispatch = vi.fn();
  const scrollDOM = { scrollTop: 0, clientHeight: 100 };
  const view = {
    state: { doc: { lines, line: (n: number) => ({ from: (n - 1) * 10, to: (n - 1) * 10 + 9 }) } },
    scrollDOM,
    dispatch,
    lineBlockAt: (pos: number) => ({ top: (pos / 10) * 20 }),
    requestMeasure: (m: { read(v: unknown): number; write(top: number, v: unknown): void }) => m.write(m.read(view), view),
  };
  return { view: view as unknown as CodeEditorView, dispatch, scrollDOM };
}
const selected = (dispatch: ReturnType<typeof vi.fn>) => (dispatch.mock.calls[0]![0] as { selection: { head: number } }).selection.head / 10 + 1;

describe('revealLine', () => {
  it('选中那一行并滚到中间', () => {
    const { view, dispatch, scrollDOM } = fakeView(100);
    revealLine(view, 42);
    expect(dispatch).toHaveBeenCalledWith({ selection: { anchor: 419, head: 410 }, scrollIntoView: true });
    expect(scrollDOM.scrollTop).toBe(41 * 20 - 50);
  });

  it('超出文件长度落到最后一行，小于 1 落到第一行', () => {
    const long = fakeView(5);
    revealLine(long.view, 999);
    expect(selected(long.dispatch)).toBe(5);
    const zero = fakeView(5);
    revealLine(zero.view, 0);
    expect(selected(zero.dispatch)).toBe(1);
  });
});
