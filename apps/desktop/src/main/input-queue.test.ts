import { describe, expect, it } from 'vitest';
import { InputQueue } from './input-queue';

describe('InputQueue', () => {
  it('keeps order per conversation and enforces the limit', () => {
    const q = new InputQueue<{ text: string }>(2);
    const a = q.add('c1', { text: 'a' });
    const b = q.add('c1', { text: 'b' });
    expect(q.add('c1', { text: 'c' })).toBeNull();
    expect(q.add('c2', { text: 'x' })).not.toBeNull();
    expect(q.items('c1').map((i) => i.id)).toEqual([a, b]);
    expect(q.take('c1').map((i) => i.text)).toEqual(['a', 'b']);
    expect(q.size('c1')).toBe(0);
    expect(q.size('c2')).toBe(1);
  });

  it('只取前几条时，剩下的留在队里', () => {
    const q = new InputQueue<{ text: string }>(10);
    for (const text of ['a', 'b', 'c']) q.add('c', { text });
    expect(q.take('c', 0)).toEqual([]);
    expect(q.take('c', 2).map((i) => i.text)).toEqual(['a', 'b']);
    expect(q.items('c').map((i) => i.text)).toEqual(['c']);
  });

  it('remove fails once an item has been taken', () => {
    const q = new InputQueue<{ text: string }>(10);
    const a = q.add('c', { text: 'a' })!;
    const b = q.add('c', { text: 'b' })!;
    expect(q.remove('c', a)).toBe(true);
    expect(q.items('c')).toEqual([{ id: b, text: 'b' }]);
    q.take('c');
    expect(q.remove('c', b)).toBe(false);
  });

  it('settle restarts after a normal finish and returns items otherwise', () => {
    const q = new InputQueue<{ text: string }>(10);
    expect(q.settle('c', 'done')).toEqual({ action: 'none' });

    q.add('c', { text: 'a' });
    q.add('c', { text: 'b' });
    const r = q.settle('c', 'done');
    expect(r).toMatchObject({ action: 'restart', last: { text: 'b' } });
    // 留给新一轮开跑时取走
    expect(q.size('c')).toBe(2);

    for (const reason of ['cancelled', 'error', 'max_steps', undefined] as const) {
      const id = q.add('d', { text: 'x' })!;
      expect(q.settle('d', reason)).toEqual({ action: 'return', items: [{ id, text: 'x' }] });
      expect(q.size('d')).toBe(0);
    }
  });
});
