import { describe, expect, it } from 'vitest';
import { dropTarget, gitLayout, MIN_HEIGHT_FOR_COMMIT_BOX, MIN_HEIGHT_FOR_PR_CARD, resizablePairs, resizeWeights } from './pane-layout';

describe('resizablePairs', () => {
  it('gives a handle between every two expanded neighbours', () => {
    expect(resizablePairs(['files', 'changes', 'terminal'], [])).toEqual([
      { above: 'files', below: 'changes' },
      { above: 'changes', below: 'terminal' },
    ]);
  });

  it('gives no handle next to a minimized pane', () => {
    expect(resizablePairs(['files', 'changes', 'terminal'], ['changes'])).toEqual([]);
    expect(resizablePairs(['files', 'changes', 'terminal'], ['terminal'])).toEqual([{ above: 'files', below: 'changes' }]);
    expect(resizablePairs(['files', 'terminal'], ['files', 'terminal'])).toEqual([]);
  });

  it('gives none for zero or one pane', () => {
    expect(resizablePairs([], [])).toEqual([]);
    expect(resizablePairs(['files'], [])).toEqual([]);
  });
});

describe('resizeWeights', () => {
  it('moves height between the two panes only, keeping the average weight at 1', () => {
    const w = resizeWeights({ files: 300, changes: 300, terminal: 300 }, 'files', 'changes', 60, 120)!;
    expect(w.files).toBeCloseTo(1.2);
    expect(w.changes).toBeCloseTo(0.8);
    expect(w.terminal).toBeCloseTo(1);
  });

  it('stops at the minimum height', () => {
    const w = resizeWeights({ files: 300, changes: 200 }, 'files', 'changes', 500, 120)!;
    expect(w.files! / w.changes!).toBeCloseTo(380 / 120);
  });

  it('returns null when nothing can move', () => {
    expect(resizeWeights({ files: 300, changes: 120 }, 'files', 'changes', 10, 120)).toBeNull();
  });
});

describe('gitLayout', () => {
  it('越矮收得越多：先收 PR，再收提交框', () => {
    expect(gitLayout(900)).toBe('full');
    expect(gitLayout(MIN_HEIGHT_FOR_PR_CARD)).toBe('full');
    expect(gitLayout(MIN_HEIGHT_FOR_PR_CARD - 1)).toBe('short');
    expect(gitLayout(MIN_HEIGHT_FOR_COMMIT_BOX)).toBe('short');
    expect(gitLayout(MIN_HEIGHT_FOR_COMMIT_BOX - 1)).toBe('compact');
    // 面板最矮 120，去掉标题条剩 80 多
    expect(gitLayout(83)).toBe('compact');
  });
});

describe('dropTarget', () => {
  const spans = [
    { top: 0, bottom: 200 },
    { top: 200, bottom: 400 },
    { top: 400, bottom: 436 },
  ];

  it('returns null while the pane would stay where it is', () => {
    expect(dropTarget(spans, 0, 50)).toBeNull();
    // 过了自己的中线、还没过下一个的中线：仍在原位
    expect(dropTarget(spans, 0, 250)).toBeNull();
    expect(dropTarget(spans, 1, 150)).toBeNull();
  });

  it('moves down past the middle of the next pane', () => {
    expect(dropTarget(spans, 0, 310)).toEqual({ index: 1, line: 400 });
    expect(dropTarget(spans, 0, 430)).toEqual({ index: 2, line: 436 });
  });

  it('moves up past the middle of the previous pane', () => {
    expect(dropTarget(spans, 1, 90)).toEqual({ index: 0, line: 0 });
    expect(dropTarget(spans, 2, 290)).toEqual({ index: 1, line: 200 });
  });

  it('clamps when the pointer leaves the column', () => {
    expect(dropTarget(spans, 1, -500)).toEqual({ index: 0, line: 0 });
    expect(dropTarget(spans, 1, 9999)).toEqual({ index: 2, line: 436 });
  });
});
