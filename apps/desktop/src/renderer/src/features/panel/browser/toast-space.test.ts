import { describe, expect, it } from 'vitest';
import { spanBesideToasts, toastStackHeight } from './toast-space';

const front = { index: 0, height: 40, offset: 0, expanded: false };
const back = { index: 1, height: 60, offset: 48, expanded: false };

it('没有 toast 时不占高度', () => {
  expect(toastStackHeight([], 0, 8)).toBe(0);
});
it('收起时按最前面一条的高度加露出的边', () => {
  expect(toastStackHeight([front], 40, 8)).toBe(40);
  expect(toastStackHeight([front, back], 40, 8)).toBe(48);
});
it('展开时按每条自己的位置和高度', () => {
  expect(toastStackHeight([front, back].map((b) => ({ ...b, expanded: true })), 40, 8)).toBe(108);
});

describe('网页区域避开 toast', () => {
  const area = { top: 90, bottom: 700 };
  const expandedHeight = toastStackHeight([front, back].map((b) => ({ ...b, expanded: true })), 40, 8);

  it('toast 靠上时只让顶边，多留 8px', () => {
    expect(spanBesideToasts(area, { side: 'top', edge: 60, height: 40 })).toEqual({ top: 108, bottom: 700 });
  });
  it('toast 靠下时只让底边，多留 8px', () => {
    expect(spanBesideToasts(area, { side: 'bottom', edge: 690, height: 40 })).toEqual({ top: 90, bottom: 642 });
  });
  it('展开后让出整叠的高度', () => {
    expect(spanBesideToasts(area, { side: 'top', edge: 60, height: expandedHeight })).toEqual({ top: 176, bottom: 700 });
    expect(spanBesideToasts(area, { side: 'bottom', edge: 690, height: expandedHeight })).toEqual({ top: 90, bottom: 574 });
  });
  it('没挡住时原样返回，刚好相接也不算挡住', () => {
    expect(spanBesideToasts({ top: 400, bottom: 700 }, { side: 'top', edge: 60, height: 40 })).toEqual({ top: 400, bottom: 700 });
    expect(spanBesideToasts({ top: 100, bottom: 700 }, { side: 'top', edge: 60, height: 40 })).toEqual({ top: 100, bottom: 700 });
    expect(spanBesideToasts({ top: 90, bottom: 400 }, { side: 'bottom', edge: 690, height: 40 })).toEqual({ top: 90, bottom: 400 });
  });
  it('toast 没压到区域、只是离得近时不让：否则每来一条提示网页都要跳几个像素', () => {
    // 实际布局：带按钮的提示条占 60–102，网页从 104 开始
    expect(spanBesideToasts({ top: 104, bottom: 600 }, { side: 'top', edge: 60, height: 42 })).toEqual({ top: 104, bottom: 600 });
    expect(spanBesideToasts({ top: 90, bottom: 648 }, { side: 'bottom', edge: 690, height: 40 })).toEqual({ top: 90, bottom: 648 });
  });
  it('没有 toast 时不让，即使容器落在区域里', () => {
    expect(spanBesideToasts(area, { side: 'top', edge: 100, height: 0 })).toEqual(area);
  });
  it('整块都被挡住时没有剩余高度', () => {
    const left = spanBesideToasts({ top: 70, bottom: 100 }, { side: 'top', edge: 60, height: 40 });
    expect(left.bottom - left.top).toBeLessThanOrEqual(0);
  });
});
