import { expect, it } from 'vitest';
import { toastStackHeight } from './toast-space';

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
