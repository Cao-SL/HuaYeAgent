import { describe, expect, it } from 'vitest';
import { joinDraft } from './append-text';

describe('把一句话接到输入框后面', () => {
  it('空的直接放进去', () => {
    expect(joinDraft('', '再细说')).toBe('再细说');
    expect(joinDraft(' \n', '再细说')).toBe('再细说');
  });
  it('已有内容保留，另起一行', () => {
    expect(joinDraft('先看这个', '再细说')).toBe('先看这个\n再细说');
    expect(joinDraft('先看这个\n', '再细说')).toBe('先看这个\n再细说');
  });
});
