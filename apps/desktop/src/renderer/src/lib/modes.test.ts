import { describe, expect, it } from 'vitest';
import { PERMISSION_MODES } from '@huaye/shared';
import { MODES } from './modes';

describe('权限模式菜单', () => {
  it('列全所有模式；数字键 1–3 的含义不变，跳过权限在最后', () => {
    expect(MODES.map((m) => m.id)).toEqual(['ask', 'auto', 'plan', 'smart', 'full']);
    expect(MODES.map((m) => m.id).sort()).toEqual(PERMISSION_MODES.map((m) => m.id).sort());
  });

  it('每种模式的指示点颜色不同', () => {
    expect(new Set(MODES.map((m) => m.dot)).size).toBe(MODES.length);
  });
});
