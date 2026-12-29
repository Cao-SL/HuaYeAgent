import { describe, expect, it } from 'vitest';
import { childBounds } from './window-bounds';

const screen = { x: 0, y: 0, width: 1920, height: 1040 };
const size = { width: 900, height: 700 };

describe('childBounds', () => {
  it('offsets from the parent window', () => {
    expect(childBounds({ x: 100, y: 80, width: 1320, height: 860 }, screen, size)).toEqual({ x: 140, y: 120, ...size });
  });

  it('stays inside the work area', () => {
    expect(childBounds({ x: 1500, y: 900, width: 960, height: 600 }, screen, size)).toEqual({ x: 1020, y: 340, ...size });
    // 副屏在左侧时坐标是负的
    expect(childBounds({ x: -2000, y: -50, width: 960, height: 600 }, { ...screen, x: -1920 }, size)).toEqual({ x: -1920, y: 0, ...size });
  });

  it('shrinks on a small screen', () => {
    expect(childBounds({ x: 0, y: 0, width: 800, height: 560 }, { x: 0, y: 0, width: 800, height: 560 }, size)).toEqual({ x: 0, y: 0, width: 800, height: 560 });
  });
});
