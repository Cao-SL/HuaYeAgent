import { describe, expect, it } from 'vitest';
import { formatKey, formatShortcut, parseShortcut } from './platform';

describe('platform shortcuts', () => {
  it('拆分快捷键', () => {
    expect(parseShortcut('Ctrl + Shift+K')).toEqual(['Ctrl', 'Shift', 'K']);
  });

  it('macOS 显示符号', () => {
    expect(formatKey('Ctrl', true)).toBe('⌘');
    expect(formatKey('Alt', true)).toBe('⌥');
    expect(formatKey('Shift', true)).toBe('⇧');
    expect(formatKey('k', true)).toBe('K');
    expect(formatShortcut('Ctrl+Shift+C', true)).toBe('⇧⌘C');
    expect(formatShortcut('Ctrl+,', true)).toBe('⌘,');
  });

  it('Windows 显示文字', () => {
    expect(formatKey('Cmd', false)).toBe('Ctrl');
    expect(formatKey('⌥', false)).toBe('Alt');
    expect(formatKey('esc', false)).toBe('Esc');
    expect(formatShortcut('Ctrl+Shift+C', false)).toBe('Ctrl+Shift+C');
    expect(formatShortcut('mod+k', false)).toBe('Ctrl+K');
  });
});
