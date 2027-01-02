import { describe, expect, it } from 'vitest';
import { parseKeyCombo } from './keys';

describe('parseKeyCombo', () => {
  it('单个键和组合键换成虚拟键码，修饰键在前', () => {
    expect(parseKeyCombo('Enter')).toEqual({ ok: true, keys: [0x0d] });
    expect(parseKeyCombo('ctrl+shift+S')).toEqual({ ok: true, keys: [0x11, 0x10, 0x53] });
    expect(parseKeyCombo('alt+f4')).toEqual({ ok: true, keys: [0x12, 0x73] });
    expect(parseKeyCombo('f12')).toEqual({ ok: true, keys: [0x7b] });
    expect(parseKeyCombo('7')).toEqual({ ok: true, keys: [0x37] });
    expect(parseKeyCombo('ctrl++')).toEqual({ ok: true, keys: [0x11, 0xbb] });
    expect(parseKeyCombo(' ctrl + ctrl + a ')).toEqual({ ok: true, keys: [0x11, 0x41] });
  });

  it('会离开目标窗口、由系统接管的不给按；叫停用的 ctrl+alt+esc 也在内', () => {
    for (const k of ['win', 'win+r', 'cmd+c', 'alt+tab', 'alt+shift+tab', 'alt+esc', 'ctrl+esc', 'ctrl+shift+esc', 'ctrl+alt+del', 'ctrl+alt+esc', 'ctrl+alt+f12', 'printscreen']) {
      expect(parseKeyCombo(k), k).toEqual({ ok: false, reason: 'system' });
    }
  });

  it('不认识的写法', () => {
    for (const k of ['', '+', 'ctrl', 'ctrl+', 'hello', 'a+b', 'f13', '你']) expect(parseKeyCombo(k), k).toEqual({ ok: false, reason: 'unknown' });
  });
});
