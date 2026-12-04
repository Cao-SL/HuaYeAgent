import { describe, expect, it } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import { afterContextStart, normalizeGoal } from './session-state';

const msg = (id: string): CanonicalMessage => ({ id, role: 'user', createdAt: 0, content: [{ type: 'text', text: id }] });

describe('afterContextStart', () => {
  const hist = [msg('a'), msg('b'), msg('c')];

  it('只保留起点之后的消息', () => {
    expect(afterContextStart(hist, 'b').map((m) => m.id)).toEqual(['c']);
    expect(afterContextStart(hist, 'c')).toEqual([]);
  });

  it('没有起点或起点已不在历史里时返回全部', () => {
    expect(afterContextStart(hist, null)).toBe(hist);
    expect(afterContextStart(hist, 'gone')).toBe(hist);
  });
});

describe('normalizeGoal', () => {
  it('压缩空白、空串视为清除', () => {
    expect(normalizeGoal('  写完\n README  ')).toBe('写完 README');
    expect(normalizeGoal('   ')).toBeNull();
    expect(normalizeGoal(null)).toBeNull();
  });

  it('超长截断', () => {
    expect(normalizeGoal('x'.repeat(5000))!.length).toBe(2000);
  });
});
