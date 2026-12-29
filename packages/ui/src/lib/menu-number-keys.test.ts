import { describe, expect, it } from 'vitest';
import { pickByNumberKey, type NumberKeyEvent } from './menu-number-keys';

interface Item {
  id: string;
  disabled?: boolean;
}

const items: Item[] = [{ id: 'a' }, { id: 'b', disabled: true }, { id: 'c' }, { id: 'd' }];

function press(key: string, modifiers: Partial<NumberKeyEvent> = {}, list: Item[] = items) {
  const event = { key, ctrlKey: false, altKey: false, metaKey: false, repeat: false, ...modifiers };
  return pickByNumberKey(event, list, (item) => item.disabled === true)?.id;
}

describe('pickByNumberKey', () => {
  it('选中第 N 项', () => {
    expect(press('1')).toBe('a');
  });

  it('跳过禁用项，序号只数可用项', () => {
    expect(press('2')).toBe('c');
    expect(press('3')).toBe('d');
  });

  it('超出可用项数量时不触发', () => {
    expect(press('4')).toBeUndefined();
    expect(press('1', {}, [])).toBeUndefined();
  });

  it('只认 1–9', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1) }));
    expect(press('9', {}, many)).toBe('9');
    for (const key of ['0', '10', 'a', '!', 'F1', 'Enter', ' ', '']) expect(press(key, {}, many)).toBeUndefined();
  });

  it('带 Ctrl / Alt / Meta 时不触发', () => {
    expect(press('1', { ctrlKey: true })).toBeUndefined();
    expect(press('1', { altKey: true })).toBeUndefined();
    expect(press('1', { metaKey: true })).toBeUndefined();
  });

  it('按住不放的重复事件不触发', () => {
    expect(press('1', { repeat: true })).toBeUndefined();
  });
});
