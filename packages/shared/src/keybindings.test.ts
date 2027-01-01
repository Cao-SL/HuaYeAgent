import { describe, expect, it } from 'vitest';
import {
  bindingTable,
  canonicalCombo,
  checkCombo,
  checkReset,
  effectiveBindings,
  KEY_COMMANDS,
  KeybindingsSchema,
  platformCombo,
  toAccelerator,
  withBinding,
} from './keybindings';

describe('组合的写法', () => {
  it('规范成固定的修饰键顺序，字母大写', () => {
    expect(canonicalCombo('shift+Mod+k')).toBeNull();
    expect(canonicalCombo('Shift+Mod+k')).toBe('Mod+Shift+K');
    expect(canonicalCombo('Alt+Control+Tab')).toBe('Control+Alt+Tab');
    expect(canonicalCombo('Mod+\\')).toBe('Mod+\\');
    expect(canonicalCombo('F6')).toBe('F6');
  });

  it.each(['', 'Mod', 'Mod+', 'Mod+Mod+K', 'Mod+AB', 'Hyper+K', 'Mod++', 'Mod+ ', 'Mod+F13x'])('不认 %j', (combo) => {
    expect(canonicalCombo(combo)).toBeNull();
  });

  it('Windows 上 Control 就是 Mod，macOS 上是两个键', () => {
    expect(platformCombo('Control+Shift+Tab', false)).toBe('Mod+Shift+Tab');
    expect(platformCombo('Mod+Control+K', false)).toBe('Mod+K');
    expect(platformCombo('Control+Shift+Tab', true)).toBe('Control+Shift+Tab');
  });

  it('转成菜单的加速键', () => {
    expect(toAccelerator('Mod+Shift+O')).toBe('CmdOrCtrl+Shift+O');
    expect(toAccelerator('Control+Alt+Enter')).toBe('Ctrl+Alt+Return');
    expect(toAccelerator('Mod+,')).toBe('CmdOrCtrl+,');
  });
});

describe('默认键位', () => {
  it.each([true, false])('每个默认组合都写得规范、能通过检查、互不相同（mac=%s）', (mac) => {
    const seen = new Map<string, string>();
    for (const c of KEY_COMMANDS) {
      for (const combo of c.defaults) {
        expect(canonicalCombo(combo), combo).toBe(combo);
        expect(checkCombo(combo, c.id, undefined, mac), `${c.id} ${combo}`).toEqual({ ok: true, combo });
        const here = platformCombo(combo, mac);
        expect(seen.get(here), `${here} 同时是 ${seen.get(here)} 和 ${c.id}`).toBeUndefined();
        seen.set(here, c.id);
      }
    }
  });

  it('没有改动时查找表就是默认键位', () => {
    const table = bindingTable(undefined, false);
    expect(table.get('Mod+K')).toBe('palette');
    expect(table.get('Mod+Tab')).toBe('next-session');
    expect(table.get('Mod+Shift+]')).toBe('next-session');
    expect(bindingTable(undefined, true).get('Control+Tab')).toBe('next-session');
    expect(bindingTable(undefined, true).get('Mod+Tab')).toBeUndefined();
    expect(table.size).toBe(KEY_COMMANDS.reduce((n, c) => n + c.defaults.length, 0));
  });
});

describe('用户的改动', () => {
  it('改过的命令只有新的组合，关掉的没有，别的不受影响', () => {
    const overrides = { new: 'Mod+Shift+G', 'next-session': 'Alt+J', palette: '' };
    const bindings = effectiveBindings(overrides);
    expect(bindings.new).toEqual(['Mod+Shift+G']);
    expect(bindings['next-session']).toEqual(['Alt+J']);
    expect(bindings.palette).toEqual([]);
    expect(bindings.settings).toEqual(['Mod+,']);
    const table = bindingTable(overrides, false);
    expect(table.get('Mod+Shift+G')).toBe('new');
    expect(table.get('Mod+N')).toBeUndefined();
    expect(table.get('Mod+K')).toBeUndefined();
    expect(table.get('Mod+Tab')).toBeUndefined();
    expect(table.get('Mod+Shift+]')).toBeUndefined();
    expect(table.get('Alt+J')).toBe('next-session');
  });

  it('读不懂的改动当作没改；不认识的命令忽略；继承来的属性不算', () => {
    const bindings = effectiveBindings({ new: '乱写', nope: 'Mod+G' });
    expect(bindings.new).toEqual(['Mod+N']);
    expect(Object.keys(bindings)).toHaveLength(KEY_COMMANDS.length);
    expect(effectiveBindings(Object.create({ new: '' }) as Record<string, string>).new).toEqual(['Mod+N']);
  });

  it('手改设置弄出两个命令同一个组合：先登记的留着，不会两个都触发', () => {
    expect(bindingTable({ new: 'Mod+K' }, false).get('Mod+K')).toBe('palette');
  });

  it('withBinding：改、清除、恢复默认；和默认一样的不存；顺手清掉不认识的命令', () => {
    expect(withBinding({ nope: 'x' }, 'new', 'shift+Mod+g'.replace('shift', 'Shift'), false)).toEqual({ new: 'Mod+Shift+G' });
    expect(withBinding({ new: 'Mod+Shift+G' }, 'palette', '', false)).toEqual({ new: 'Mod+Shift+G', palette: '' });
    expect(withBinding({ new: 'Mod+Shift+G', palette: '' }, 'new', null, false)).toEqual({ palette: '' });
    expect(withBinding({ new: 'Mod+Shift+G' }, 'new', 'Mod+N', false)).toEqual({});
    // Windows 上 Ctrl+O 就是默认的那个键
    expect(withBinding(undefined, 'transcript', 'Mod+O', false)).toEqual({});
    expect(withBinding(undefined, 'transcript', 'Mod+O', true)).toEqual({ transcript: 'Mod+O' });
    // 有两个默认组合的命令，选其中一个也是改动（另一个不再生效）
    expect(withBinding(undefined, 'next-session', 'Control+Tab', false)).toEqual({ 'next-session': 'Control+Tab' });
    expect(withBinding({ new: 'Mod+Shift+G' }, 'new', '乱写', false)).toEqual({});
  });

  it('设置的校验：只收字符串，条数有上限', () => {
    expect(KeybindingsSchema.safeParse({ new: 'Mod+G', palette: '' }).success).toBe(true);
    expect(KeybindingsSchema.safeParse({ new: 5 }).success).toBe(false);
    expect(KeybindingsSchema.safeParse({ new: 'x'.repeat(41) }).success).toBe(false);
    expect(KeybindingsSchema.safeParse(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`c${i}`, '']))).success).toBe(false);
  });
});

describe('恢复默认', () => {
  it('默认组合被别的命令占着时不能恢复，说出是谁；没被占就可以', () => {
    // 命令面板关掉后，Ctrl+K 给了「新会话」
    const overrides = { palette: '', new: 'Mod+K' };
    expect(checkReset('palette', overrides, false)).toEqual({ ok: false, reason: 'conflict', with: 'new', combo: 'Mod+K' });
    expect(checkReset('new', overrides, false)).toEqual({ ok: true });
    expect(checkReset('palette', { palette: 'Mod+Shift+P' }, false)).toEqual({ ok: true });
    // 两个默认组合里有一个被占着也不行；组合按这个平台的写法给出
    expect(checkReset('next-session', { 'next-session': 'Alt+J', new: 'Mod+Tab' }, false)).toEqual({ ok: false, reason: 'conflict', with: 'new', combo: 'Mod+Tab' });
    expect(checkReset('next-session', undefined, true)).toEqual({ ok: true });
  });
});

describe('能不能用这个组合', () => {
  const check = (combo: string, mac = false, overrides?: Record<string, string>) => checkCombo(combo, 'new', overrides, mac);

  it('要有 Ctrl / ⌘ / Alt，或者是功能键', () => {
    expect(check('G')).toMatchObject({ ok: false, reason: 'needs-modifier' });
    expect(check('Shift+G')).toMatchObject({ ok: false, reason: 'needs-modifier' });
    expect(check('Mod+G')).toEqual({ ok: true, combo: 'Mod+G' });
    expect(check('Alt+G')).toEqual({ ok: true, combo: 'Alt+G' });
    expect(check('F6')).toEqual({ ok: true, combo: 'F6' });
    expect(check('Shift+F6')).toEqual({ ok: true, combo: 'Shift+F6' });
    // macOS 上 ⌥ 加字母是在输入特殊字符
    expect(check('Alt+G', true)).toMatchObject({ ok: false, reason: 'needs-modifier' });
    expect(check('Control+G', true)).toEqual({ ok: true, combo: 'Control+G' });
    expect(check('乱写')).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it.each(['Mod+C', 'Mod+V', 'Mod+Z', 'Mod+Shift+Z', 'Mod+S', 'Mod+F', 'Mod+R', 'Alt+C', 'Alt+F4', 'F2', 'F12', 'Mod+Enter', 'Mod+Shift+Enter', 'Alt+Up', 'Mod+Backspace', 'Alt+Tab', 'Mod+Alt+Tab', 'Mod+Space', 'Control+C'])(
    '留给编辑、界面别处或系统的不能用：%s',
    (combo) => {
      expect(check(combo)).toMatchObject({ ok: false, reason: 'reserved' });
    },
  );

  it('macOS 自己的键只在 macOS 上保留；Control+C 在 macOS 上不是复制', () => {
    expect(check('Mod+Q', true)).toMatchObject({ ok: false, reason: 'reserved' });
    expect(check('Mod+Q', false)).toEqual({ ok: true, combo: 'Mod+Q' });
    expect(check('Mod+Tab', true)).toMatchObject({ ok: false, reason: 'reserved' });
    expect(check('Control+C', true)).toEqual({ ok: true, combo: 'Control+C' });
  });

  it('被别的命令用着的不能用，说出是谁；自己现在的组合可以再选', () => {
    expect(check('Mod+K')).toEqual({ ok: false, reason: 'conflict', with: 'palette' });
    expect(check('Mod+N')).toEqual({ ok: true, combo: 'Mod+N' });
    // Windows 上 Ctrl+O 和默认的 Control+O 是同一个键，macOS 上不是
    expect(check('Mod+O', false)).toEqual({ ok: false, reason: 'conflict', with: 'transcript' });
    expect(check('Mod+O', true)).toEqual({ ok: true, combo: 'Mod+O' });
    // 那个命令改走或关掉之后，它原来的组合就空出来了
    expect(check('Mod+K', false, { palette: '' })).toEqual({ ok: true, combo: 'Mod+K' });
    expect(check('Mod+K', false, { palette: 'Mod+Shift+P' })).toEqual({ ok: true, combo: 'Mod+K' });
    expect(check('Mod+Shift+P', false, { palette: 'Mod+Shift+P' })).toEqual({ ok: false, reason: 'conflict', with: 'palette' });
  });
});
