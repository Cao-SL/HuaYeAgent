import { describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ isMac: false }));
vi.mock('../stores/app', () => ({ useApp: () => undefined }));

const { commandOfEvent, eventCombos, keysOf } = await import('./keybindings');

interface Press {
  key: string;
  code: string;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  altGraph?: boolean;
}
const ev = (p: Press) => ({
  key: p.key,
  code: p.code,
  ctrlKey: !!p.ctrl,
  metaKey: !!p.meta,
  altKey: !!p.alt,
  shiftKey: !!p.shift,
  getModifierState: (m: string) => m === 'AltGraph' && !!p.altGraph,
});

describe('一次按键是哪个组合', () => {
  it('Windows：Ctrl 是 Mod；macOS：⌘ 是 Mod，Ctrl 是 Control', () => {
    expect(eventCombos(ev({ key: 'k', code: 'KeyK', ctrl: true }), false)).toEqual(['Mod+K']);
    expect(eventCombos(ev({ key: 'k', code: 'KeyK', meta: true }), true)).toEqual(['Mod+K']);
    expect(eventCombos(ev({ key: 'k', code: 'KeyK', ctrl: true }), true)).toEqual(['Control+K']);
    expect(eventCombos(ev({ key: 'K', code: 'KeyK', ctrl: true, meta: true, alt: true, shift: true }), true)).toEqual(['Mod+Control+Alt+Shift+K']);
  });

  it('只按了修饰键不是组合；Windows 键的组合归系统；AltGr 是在打字', () => {
    expect(eventCombos(ev({ key: 'Control', code: 'ControlLeft', ctrl: true }), false)).toEqual([]);
    expect(eventCombos(ev({ key: 'Shift', code: 'ShiftLeft', shift: true, ctrl: true }), false)).toEqual([]);
    expect(eventCombos(ev({ key: 'k', code: 'KeyK', ctrl: true, meta: true }), false)).toEqual([]);
    expect(eventCombos(ev({ key: '@', code: 'KeyQ', ctrl: true, alt: true, altGraph: true }), false)).toEqual([]);
  });

  it('带 Shift 的符号按物理键位认：字符已经变了', () => {
    expect(eventCombos(ev({ key: '}', code: 'BracketRight', ctrl: true, shift: true }), false)).toEqual(['Mod+Shift+]']);
    expect(eventCombos(ev({ key: '!', code: 'Digit1', ctrl: true, shift: true }), false)).toEqual(['Mod+Shift+1']);
  });

  it('不带 Shift 的符号先按字符、再按键位：法语键盘的逗号在美式键盘 M 的位置上', () => {
    expect(eventCombos(ev({ key: ',', code: 'Comma', ctrl: true }), false)).toEqual(['Mod+,']);
    expect(eventCombos(ev({ key: ',', code: 'KeyM', ctrl: true }), false)).toEqual(['Mod+,', 'Mod+M']);
  });

  it('字母跟着键盘布局走：AZERTY 上印着 A 的键就是 A，不管它在哪个位置', () => {
    expect(eventCombos(ev({ key: 'a', code: 'KeyQ', ctrl: true }), false)).toEqual(['Mod+A']);
  });

  it('macOS 上按住 ⌥ 字符会变，按键位认；不是拉丁字母的布局落到键位上', () => {
    expect(eventCombos(ev({ key: '∑', code: 'KeyW', meta: true, alt: true }), true)).toEqual(['Mod+Alt+W']);
    expect(eventCombos(ev({ key: 'к', code: 'KeyR', ctrl: true }), false)).toEqual(['Mod+К', 'Mod+R']);
  });

  it('有名字的键', () => {
    expect(eventCombos(ev({ key: 'Tab', code: 'Tab', ctrl: true, shift: true }), false)).toEqual(['Mod+Shift+Tab']);
    expect(eventCombos(ev({ key: 'Escape', code: 'Escape' }), false)).toEqual(['Esc']);
    expect(eventCombos(ev({ key: ' ', code: 'Space', ctrl: true }), false)).toEqual(['Mod+Space']);
    expect(eventCombos(ev({ key: 'ArrowUp', code: 'ArrowUp', alt: true }), false)).toEqual(['Alt+Up']);
    expect(eventCombos(ev({ key: 'F6', code: 'F6' }), false)).toEqual(['F6']);
  });
});

describe('按键对应哪个命令', () => {
  it('默认键位', () => {
    expect(commandOfEvent(ev({ key: 'k', code: 'KeyK', ctrl: true }), undefined, false)).toBe('palette');
    expect(commandOfEvent(ev({ key: 'Tab', code: 'Tab', ctrl: true }), undefined, false)).toBe('next-session');
    expect(commandOfEvent(ev({ key: 'Tab', code: 'Tab', meta: true }), undefined, true)).toBeUndefined();
    expect(commandOfEvent(ev({ key: 'k', code: 'KeyK', ctrl: true, alt: true }), undefined, false)).toBeUndefined();
    expect(commandOfEvent(ev({ key: 'k', code: 'KeyK' }), undefined, false)).toBeUndefined();
  });

  it('改过之后：新的生效，旧的不再生效；关掉的没有了；设置换了表也跟着换', () => {
    const overrides = { new: 'Mod+Shift+G', palette: '' };
    expect(commandOfEvent(ev({ key: 'G', code: 'KeyG', ctrl: true, shift: true }), overrides, false)).toBe('new');
    expect(commandOfEvent(ev({ key: 'n', code: 'KeyN', ctrl: true }), overrides, false)).toBeUndefined();
    expect(commandOfEvent(ev({ key: 'k', code: 'KeyK', ctrl: true }), overrides, false)).toBeUndefined();
    expect(commandOfEvent(ev({ key: 'n', code: 'KeyN', ctrl: true }), {}, false)).toBe('new');
    expect(commandOfEvent(ev({ key: 'n', code: 'KeyN', meta: true }), {}, true)).toBe('new');
  });

  it('俄语布局下默认键位照样能用（以前不行）', () => {
    expect(commandOfEvent(ev({ key: 'л', code: 'KeyK', ctrl: true }), undefined, false)).toBe('palette');
  });

  it('keysOf：第一个生效的组合；关掉了就没有', () => {
    expect(keysOf('next-session', undefined)).toBe('Control+Tab');
    expect(keysOf('new', { new: 'Mod+Shift+G' })).toBe('Mod+Shift+G');
    expect(keysOf('palette', { palette: '' })).toBeUndefined();
  });
});
