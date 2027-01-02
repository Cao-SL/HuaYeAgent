import { describe, expect, it, vi } from 'vitest';
import { formatShortcut } from '@huaye/ui';
import { checkCombo, KEY_COMMANDS } from '@huaye/shared';
// 只读源码文本：主进程入口依赖 electron，测试里不能真的加载它
import mainSource from '../../../../main/app-menu.ts?raw';

/** 平台在模块加载时就定下来了，所以两个平台各加载一份 */
async function load(mac: boolean) {
  vi.resetModules();
  vi.doMock('../../lib/api', () => ({
    api: {},
    onEvent: () => () => undefined,
    platform: mac ? 'darwin' : 'win32',
    isMac: mac,
    isWin: !mac,
    modKey: mac ? '⌘' : 'Ctrl',
  }));
  const mod = await import('./use-shortcuts');
  // 每次加载各有一份 store：改键位的用例要写进和这份模块配套的那一份
  const { useApp } = await import('../../stores/app');
  const { eventCombos } = await import('../../lib/keybindings');
  return { ...mod, useApp, eventCombos };
}
const onMac = await load(true);
const onWin = await load(false);
const PLATFORMS = [
  { name: 'macOS', mac: true, mod: onMac },
  { name: 'Windows', mac: false, mod: onWin },
];

// ---------- 合成按键 ----------

interface Mods {
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** 美式键盘：e.code → [不按 Shift, 按住 Shift] 时的 e.key */
const KEYBOARD: Record<string, [string, string]> = {
  ...Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz'].map((c) => [`Key${c.toUpperCase()}`, [c, c.toUpperCase()]])),
  ...Object.fromEntries([...')!@#$%^&*('].map((s, i) => [`Digit${i}`, [String(i), s]])),
  Comma: [',', '<'],
  Period: ['.', '>'],
  Slash: ['/', '?'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  Backquote: ['`', '~'],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  Space: [' ', ' '],
  ...Object.fromEntries(
    ['Tab', 'Enter', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F2', 'F5', 'F11', 'F12'].map((k) => [k, [k, k]]),
  ),
};

/** macOS 上按住 ⌥ 后 e.key 变成的字符；没列出的键用占位符，反正不会是原来的字母 */
const OPTION_CHARS: Record<string, string> = { KeyW: '∑', KeyC: 'ç', KeyK: '˚', KeyB: '∫', KeyO: 'ø', KeyL: '¬' };

function press(code: string, mods: Mods, mac: boolean, over: { key?: string; altGraph?: boolean } = {}): KeyboardEvent {
  const pair = KEYBOARD[code];
  if (!pair) throw new Error(`键盘表里没有 ${code}`);
  let key = pair[mods.shift ? 1 : 0];
  // 只有可打印字符会被 ⌥ 改写，Tab、方向键不会
  if (mac && mods.alt && key.length === 1) key = OPTION_CHARS[code] ?? '�';
  const e: Pick<KeyboardEvent, 'type' | 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'getModifierState'> = {
    type: 'keydown',
    key: over.key ?? key,
    code,
    ctrlKey: mods.ctrl ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
    shiftKey: mods.shift ?? false,
    getModifierState: (m) => m === 'AltGraph' && (over.altGraph ?? false),
  };
  // 测试跑在 node 环境，没有 KeyboardEvent 构造函数
  return e as unknown as KeyboardEvent;
}

const NAMED_KEYS: Record<string, string> = { Esc: 'Escape', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };

function codeOf(key: string): string {
  const name = NAMED_KEYS[key] ?? key;
  const hit = Object.entries(KEYBOARD).find(([code, [base]]) => code === name || base === name.toLowerCase());
  if (!hit) throw new Error(`认不出按键 ${key}`);
  return hit[0];
}

/** 'Mod+Shift+K' → 实际要按的键。Mod 是主修饰键，Ctrl / Control 在两个平台都是物理 Ctrl */
function chord(keys: string, mac: boolean): { code: string; mods: Mods } {
  const parts = keys.split('+');
  const mods: Mods = {};
  for (const p of parts.slice(0, -1)) {
    if (p === 'Mod') mods[mac ? 'meta' : 'ctrl'] = true;
    else if (p === 'Ctrl' || p === 'Control') mods.ctrl = true;
    else if (p === 'Alt') mods.alt = true;
    else if (p === 'Shift') mods.shift = true;
    else throw new Error(`认不出修饰键 ${p}`);
  }
  return { code: codeOf(parts.at(-1)!), mods };
}

/** 从界面上显示的文字反推用户会去按的键 */
function chordFromDisplay(text: string, mac: boolean): { code: string; mods: Mods } {
  if (!mac) return chord(text, false);
  const symbols: Record<string, keyof Mods> = { '⌃': 'ctrl', '⌥': 'alt', '⇧': 'shift', '⌘': 'meta' };
  const mods: Mods = {};
  let rest = text;
  while (rest.length > 1 && symbols[rest[0]!]) {
    mods[symbols[rest[0]!]!] = true;
    rest = rest.slice(1);
  }
  return { code: codeOf(({ '⇥': 'Tab', '↩': 'Enter' } as Record<string, string>)[rest] ?? rest), mods };
}

const chordId = (code: string, m: Mods): string => [m.ctrl && 'ctrl', m.alt && 'alt', m.shift && 'shift', m.meta && 'meta', code].filter(Boolean).join('+');

const ALL_MODS: Mods[] = Array.from({ length: 16 }, (_, i) => ({ ctrl: !!(i & 1), meta: !!(i & 2), alt: !!(i & 4), shift: !!(i & 8) }));

// ---------- 表项对照 ----------

/** 表里没写命令名，按说明文字对上。null 表示不走全局快捷键，由获得焦点的组件自己处理 */
const COMMAND_OF: Record<string, string | null> = {
  'Mod+K shortcuts.palette': 'palette',
  'Mod+N common.newChat': 'new',
  'Mod+Shift+O common.openFolder': 'open-folder',
  'Mod+, common.settings': 'settings',
  'Mod+/ shortcuts.list': 'shortcuts',
  'Ctrl+Tab shortcuts.nextSession': 'next-session',
  'Ctrl+Shift+Tab shortcuts.prevSession': 'prev-session',
  'Mod+Shift+] shortcuts.nextSession': 'next-session',
  'Mod+Shift+[ shortcuts.prevSession': 'prev-session',
  'Mod+W shortcuts.closeSession': 'close-session',
  'Mod+L shortcuts.focus': 'focus',
  'Enter shortcuts.send': null,
  'Shift+Enter shortcuts.newline': null,
  'Enter shortcuts.queue': null,
  'Mod+Enter shortcuts.steer': null,
  'Esc composer.stop': null,
  'Up shortcuts.editLast': null,
  'Mod+Shift+S speech.command': 'voice-input',
  'Mod+Shift+M shortcuts.modeMenu': 'mode-menu',
  'Mod+Shift+I shortcuts.modelMenu': 'model-menu',
  'Mod+Shift+E shortcuts.effortMenu': 'effort-menu',
  '1-9 shortcuts.menuNumber': null,
  'Y shortcuts.allowOnce': null,
  'A shortcuts.allowSession': null,
  'N approval.deny': null,
  'Mod+B command.toggleSidebar': 'toggle-sidebar',
  'Mod+J command.togglePanel': 'toggle-panel',
  'Mod+Shift+F sidebar.searchPlaceholder': 'search',
  'Ctrl+` shortcuts.terminal': 'terminal',
  'Ctrl+O shortcuts.transcript': 'transcript',
  'Mod+Shift+D shortcuts.changes': 'changes',
  'Alt+C shortcuts.commentLine': null,
  'Mod+Enter shortcuts.submitComments': null,
  'Mod+Shift+B browser.toggle': 'browser',
  'Mod+; side.shortcut': 'side-chat',
  'Mod+\\ shortcuts.closePane': 'close-pane',
  'Mod+Alt+W split.close': 'close-split',
};

/** 物理 Ctrl 写成 Ctrl 还是 Control 只影响显示，对照表不区分 */
const canonical = (keys: string): string => keys.replace(/\bControl\b/g, 'Ctrl');
const entries = onMac.SHORTCUTS.map((s) => ({ keys: s.keys, id: `${canonical(s.keys)} ${s.label}` }));
const globals = entries.flatMap((s) => {
  const command = COMMAND_OF[s.id];
  return command ? [{ ...s, command }] : [];
});

it('快捷键表的每一项都有对照：新增或改动快捷键时要同步这里', () => {
  expect(entries.map((e) => e.id).sort()).toEqual(Object.keys(COMMAND_OF).sort());
});

describe.each(PLATFORMS)('$name：按键与命令', ({ mac, mod }) => {
  it.each(globals)('$id → $command', ({ keys, command }) => {
    const { code, mods } = chord(keys, mac);
    expect(mod.shortcutCommand(press(code, mods, mac))).toBe(command);
    // 大写锁定、以及 macOS 上按住 ⌘ 时，e.key 的大小写不一定跟着 Shift 走，两种都要认
    const key = press(code, mods, mac).key;
    if (/^[a-z]$/i.test(key)) {
      for (const k of [key.toLowerCase(), key.toUpperCase()]) expect(mod.shortcutCommand(press(code, mods, mac, { key: k }))).toBe(command);
    }
    // 括号也一样：可能报成 ] 而不是 }
    if (code.startsWith('Bracket')) expect(mod.shortcutCommand(press(code, mods, mac, { key: KEYBOARD[code]![0] }))).toBe(command);
  });

  it('不归全局快捷键管的表项，全局这边不能抢', () => {
    for (const { keys, id } of entries.filter((e) => COMMAND_OF[e.id] === null)) {
      const chords = keys === '1-9' ? [...'123456789'].map((n) => chord(n, mac)) : [chord(keys, mac)];
      for (const { code, mods } of chords) expect(mod.shortcutCommand(press(code, mods, mac)), id).toBeUndefined();
    }
  });

  it('遍历全部按键和修饰键组合，会触发命令的恰好是表里写的那些', () => {
    const actual = Object.keys(KEYBOARD).flatMap((code) =>
      ALL_MODS.flatMap((m) => {
        const command = mod.shortcutCommand(press(code, m, mac));
        return command ? [`${chordId(code, m)} ${command}`] : [];
      }),
    );
    const declared = globals.map(({ keys, command }) => {
      const { code, mods } = chord(keys, mac);
      return `${chordId(code, mods)} ${command}`;
    });
    expect(actual.sort()).toEqual(declared.sort());
  });
});

describe('另一个修饰键不触发', () => {
  it('macOS：物理 Ctrl 只有约定的四个组合有效，其余留给 shell 和系统的文本编辑键', () => {
    const hits = Object.keys(KEYBOARD).flatMap((code) =>
      [{ ctrl: true }, { ctrl: true, shift: true }, { ctrl: true, alt: true }].filter((m) => onMac.shortcutCommand(press(code, m, true))).map((m) => chordId(code, m)),
    );
    expect(hits.sort()).toEqual(['ctrl+Backquote', 'ctrl+KeyO', 'ctrl+Tab', 'ctrl+shift+Tab']);
  });

  it('Windows：带 Win 键的组合都不触发', () => {
    for (const code of Object.keys(KEYBOARD)) {
      for (const m of ALL_MODS.filter((x) => x.meta)) expect(onWin.shortcutCommand(press(code, m, false)), chordId(code, m)).toBeUndefined();
    }
  });

  it('Windows：AltGr 报成 Ctrl+Alt，但它是用来打字的', () => {
    expect(onWin.shortcutCommand(press('KeyW', { ctrl: true, alt: true }, false, { altGraph: true }))).toBeUndefined();
  });
});

// ---------- macOS 系统与原生菜单 ----------

const MAC_RESERVED: Array<[string, string, Mods]> = [
  ['⌘Q 退出', 'KeyQ', { meta: true }],
  ['⇧⌘Q 注销', 'KeyQ', { meta: true, shift: true }],
  ['⌃⌘Q 锁定屏幕', 'KeyQ', { meta: true, ctrl: true }],
  ['⌘H 隐藏', 'KeyH', { meta: true }],
  ['⌥⌘H 隐藏其他', 'KeyH', { meta: true, alt: true }],
  ['⌘M 最小化', 'KeyM', { meta: true }],
  ['⌥⌘M 全部最小化', 'KeyM', { meta: true, alt: true }],
  ['⌘Tab 切换应用', 'Tab', { meta: true }],
  ['⇧⌘Tab 反向切换应用', 'Tab', { meta: true, shift: true }],
  ['⌘` 切换窗口', 'Backquote', { meta: true }],
  ['⇧⌘` 反向切换窗口', 'Backquote', { meta: true, shift: true }],
  ['⌘Space 聚焦搜索', 'Space', { meta: true }],
  ['⌥⌘Space 访达搜索', 'Space', { meta: true, alt: true }],
  ['⌃Space 切换输入法', 'Space', { ctrl: true }],
  ['⌃⌥Space 切换输入法', 'Space', { ctrl: true, alt: true }],
  ['⌃⌘Space 表情与符号', 'Space', { meta: true, ctrl: true }],
  ['⌥⌘Esc 强制退出', 'Escape', { meta: true, alt: true }],
  ['⌃⌘F 全屏', 'KeyF', { meta: true, ctrl: true }],
  ['⌥⌘D 显示隐藏程序坞', 'KeyD', { meta: true, alt: true }],
  ['⌃⌘D 查词', 'KeyD', { meta: true, ctrl: true }],
  ['⇧⌘3 截屏', 'Digit3', { meta: true, shift: true }],
  ['⇧⌘4 截屏', 'Digit4', { meta: true, shift: true }],
  ['⇧⌘5 截屏', 'Digit5', { meta: true, shift: true }],
  ['⇧⌘/ 帮助菜单搜索', 'Slash', { meta: true, shift: true }],
  ['⌃↑ 调度中心', 'ArrowUp', { ctrl: true }],
  ['⌃↓ 应用窗口', 'ArrowDown', { ctrl: true }],
  ['⌃← 切换桌面', 'ArrowLeft', { ctrl: true }],
  ['⌃→ 切换桌面', 'ArrowRight', { ctrl: true }],
  // 以下由「编辑」「显示」菜单的系统角色提供
  ['⌘C 拷贝', 'KeyC', { meta: true }],
  ['⌘V 粘贴', 'KeyV', { meta: true }],
  ['⌘X 剪切', 'KeyX', { meta: true }],
  ['⌘A 全选', 'KeyA', { meta: true }],
  ['⌘Z 撤销', 'KeyZ', { meta: true }],
  ['⇧⌘Z 重做', 'KeyZ', { meta: true, shift: true }],
  ['⌘0 实际大小', 'Digit0', { meta: true }],
  ['⌘= 放大', 'Equal', { meta: true }],
  ['⌘- 缩小', 'Minus', { meta: true }],
];

describe('macOS 系统键与原生菜单', () => {
  it.each(MAC_RESERVED)('不占用 %s', (_name, code, mods) => {
    expect(onMac.shortcutCommand(press(code, mods, true))).toBeUndefined();
  });

  // 菜单项的加速键取自和页面同一份键位（key('命令')），不再各写各的
  const menuItems = [...mainSource.matchAll(/\.\.\.key\('([^']+)'\), click: cmd\('([^']+)'\)/g)].map((m) => ({ keyOf: m[1]!, command: m[2]! }));

  it('读到了菜单里带加速键的项', () => {
    expect(menuItems.length).toBeGreaterThan(0);
    expect(mainSource).not.toMatch(/accelerator: '[^']+', click: cmd\(/);
  });

  it.each(menuItems)('菜单项 $command 的加速键取的是它自己的键位', ({ keyOf, command }) => {
    expect(keyOf).toBe(command);
    expect(KEY_COMMANDS.some((c) => c.id === command)).toBe(true);
  });

  it.each(MAC_RESERVED)('不能把命令改到 %s 上', (_name, code, mods) => {
    const combos = onMac.eventCombos(press(code, mods, true), true);
    expect(combos.length).toBeGreaterThan(0);
    for (const combo of combos) expect(checkCombo(combo, 'new', { new: '' }, true), combo).toMatchObject({ ok: false });
  });

  // Electron 的 close 角色自带 ⌘W（关闭窗口），与表里的 ⌘W（关闭会话）是同一个键
  it('⌘W 只有一个含义：菜单不能把它给「关闭窗口」', () => {
    // 给 close 角色另设加速键也算解决，所以只找没带 accelerator 的
    expect(mainSource).not.toMatch(/\{ role: 'close'(?![^}]*accelerator)[^}]*\}/);
  });
});

// ---------- 终端放行 ----------

describe('终端有焦点时', () => {
  it('macOS：⌘ 的应用快捷键全部放行', () => {
    for (const { keys, id } of globals.filter((g) => g.keys.startsWith('Mod+'))) {
      const { code, mods } = chord(keys, true);
      expect(onMac.isTerminalPassthrough(press(code, mods, true)), id).toBe(true);
    }
  });

  it('macOS：不是应用快捷键的 ⌘ 组合不放行，⌘C / ⌘V 由终端和菜单处理', () => {
    for (const code of ['KeyC', 'KeyV', 'KeyA']) expect(onMac.isTerminalPassthrough(press(code, { meta: true }, true))).toBe(false);
  });

  it('macOS：物理 Ctrl + 字母和符号都留给 shell，只有切换会话和开关终端例外', () => {
    const passed = Object.keys(KEYBOARD).filter((code) => onMac.isTerminalPassthrough(press(code, { ctrl: true }, true)));
    expect(passed.sort()).toEqual(['Backquote', 'Tab']);
    expect(onMac.isTerminalPassthrough(press('Tab', { ctrl: true, shift: true }, true))).toBe(true);
  });

  it('Windows：shell 的编辑键留给它，其余应用快捷键放行', () => {
    const passed = Object.keys(KEYBOARD).filter((code) => onWin.isTerminalPassthrough(press(code, { ctrl: true }, false)));
    expect(passed.sort()).toEqual(['Backquote', 'Backslash', 'Comma', 'KeyJ', 'Semicolon', 'Slash', 'Tab']);
    for (const { keys, id } of globals.filter((g) => g.keys.includes('Shift+') || g.keys.includes('Alt+'))) {
      const { code, mods } = chord(keys, false);
      expect(onWin.isTerminalPassthrough(press(code, mods, false)), id).toBe(true);
    }
  });
});

// ---------- 显示 ----------

/** 表以外，菜单和按钮提示里出现的写法（⌘ 开头的来自 modKey） */
const HINTS: Array<[string, string, string]> = [
  ['Mod+Shift+Enter', '⇧⌘↩', 'Ctrl+Shift+Enter'],
  ['Ctrl+N', '⌘N', 'Ctrl+N'],
  ['Ctrl+,', '⌘,', 'Ctrl+,'],
  ['Ctrl+S', '⌘S', 'Ctrl+S'],
  ['⌘+B', '⌘B', 'Ctrl+B'],
  ['⌘+Shift+F', '⇧⌘F', 'Ctrl+Shift+F'],
  ['⌘+\\', '⌘\\', 'Ctrl+\\'],
  ['⌘+Enter', '⌘↩', 'Ctrl+Enter'],
  ['Alt+Up', '⌥↑', 'Alt+↑'],
  ['Alt+Down', '⌥↓', 'Alt+↓'],
  ['Alt+Left', '⌥←', 'Alt+←'],
  ['F2', 'F2', 'F2'],
];

describe('显示', () => {
  it.each(entries)('$id：两个平台的写法都合规', ({ keys }) => {
    const mac = formatShortcut(keys, true);
    // 修饰键按 ⌃⌥⇧⌘ 的顺序各出现至多一次，后面紧跟按键
    expect(mac).toMatch(/^⌃?⌥?⇧?⌘?[^⌃⌥⇧⌘]+$/);
    expect(mac).not.toMatch(/ctrl|control|alt|shift|mod|cmd|.\+/i);
    const win = formatShortcut(keys, false);
    expect(win).toMatch(/^(Ctrl\+)?(Alt\+)?(Shift\+)?[^+]+$/);
    expect(win).not.toMatch(/[⌃⌥⇧⌘]|mod|control/i);
  });

  it.each(HINTS)('提示 %s → %s / %s', (keys, mac, win) => {
    expect(formatShortcut(keys, true)).toBe(mac);
    expect(formatShortcut(keys, false)).toBe(win);
  });

  it('Control 写法在 macOS 上显示为 ⌃，在 Windows 上仍是 Ctrl', () => {
    expect(formatShortcut('Control+Shift+Tab', true)).toBe('⌃⇧⇥');
    expect(formatShortcut('Control+`', true)).toBe('⌃`');
    expect(formatShortcut('Control+Shift+Tab', false)).toBe('Ctrl+Shift+Tab');
  });

  // formatKey 把 Ctrl 当主修饰键显示成 ⌘，所以实际要按物理 Ctrl 的项在表里必须写 Control；
  // 写错的话照着帮助页按 ⌘⇥、⌘` 会切走应用或窗口
  describe.each(PLATFORMS)('$name：照着显示的键去按，触发的就是这条命令', ({ mac, mod }) => {
    for (const { keys, id, command } of globals) {
      it(id, () => {
        const { code, mods } = chordFromDisplay(formatShortcut(keys, mac), mac);
        expect(mod.shortcutCommand(press(code, mods, mac))).toBe(command);
      });
    }
  });
});

// ---------- 用户改过键位（M7-16） ----------

describe('用户改过键位', () => {
  it('能改的命令和默认键位表对得上：每个默认组合在表里正好一行，行的命令能执行', () => {
    const rows = onWin.shortcutRows(undefined);
    for (const c of KEY_COMMANDS) {
      for (const combo of c.defaults) expect(rows.filter((r) => r.keys === combo && r.command === c.id), `${c.id} ${combo}`).toHaveLength(1);
    }
    expect(rows).toHaveLength(onWin.SHORTCUTS.length);
    expect(rows.every((r) => r.current === r.keys && !r.custom)).toBe(true);
    // 只在特定位置有效的键不能改
    for (const keys of ['Enter', 'Esc', 'Y', 'Alt+C', 'Mod+Enter']) expect(rows.filter((r) => r.keys === keys).every((r) => !r.command), keys).toBe(true);
  });

  it('改过的行显示新的组合；关掉的没有组合；两个默认组合的命令改后只剩一行', () => {
    const rows = onWin.shortcutRows({ new: 'Mod+Shift+G', palette: '', 'next-session': 'Alt+J' });
    expect(rows.find((r) => r.command === 'new')).toMatchObject({ current: 'Mod+Shift+G', custom: true, keys: 'Mod+N' });
    expect(rows.find((r) => r.command === 'palette')).toMatchObject({ current: null, custom: true });
    expect(rows.filter((r) => r.command === 'next-session')).toMatchObject([{ current: 'Alt+J', custom: true }]);
    expect(rows.filter((r) => r.command === 'prev-session')).toHaveLength(2);
    expect(rows).toHaveLength(onWin.SHORTCUTS.length - 1);
    // 存的东西读不懂：当作没改
    expect(onWin.shortcutRows({ new: '乱写' }).find((r) => r.command === 'new')).toMatchObject({ current: 'Mod+N', custom: false });
  });

  it.each(PLATFORMS)('$name：新键位触发命令，旧键位不再触发；恢复后回到原样', ({ mac, mod }) => {
    const before = mod.useApp.getState().settings;
    const plain = mac ? { meta: true } : { ctrl: true };
    try {
      mod.useApp.setState({ settings: { ...before, keybindings: { new: 'Mod+Shift+G', palette: '' } } });
      expect(mod.shortcutCommand(press('KeyG', { ...plain, shift: true }, mac))).toBe('new');
      expect(mod.shortcutCommand(press('KeyN', plain, mac))).toBeUndefined();
      expect(mod.shortcutCommand(press('KeyK', plain, mac))).toBeUndefined();
      expect(mod.shortcutCommand(press('KeyB', plain, mac))).toBe('toggle-sidebar');
    } finally {
      mod.useApp.setState({ settings: before });
    }
    expect(mod.shortcutCommand(press('KeyN', plain, mac))).toBe('new');
  });

  it('终端有焦点时（Windows）：改到 Ctrl+字母 上的留给 shell，改到别的组合上的交给应用；没改过的照旧', () => {
    const before = onWin.useApp.getState().settings;
    try {
      onWin.useApp.setState({ settings: { ...before, keybindings: { 'toggle-panel': 'Mod+G', changes: 'Mod+.', search: 'Mod+Shift+G' } } });
      expect(onWin.isTerminalPassthrough(press('KeyG', { ctrl: true }, false))).toBe(false);
      expect(onWin.isTerminalPassthrough(press('Period', { ctrl: true }, false))).toBe(true);
      expect(onWin.isTerminalPassthrough(press('KeyG', { ctrl: true, shift: true }, false))).toBe(true);
      // 原来的 Ctrl+J 不再是应用的键，终端自己收着
      expect(onWin.isTerminalPassthrough(press('KeyJ', { ctrl: true }, false))).toBe(false);
      expect(onWin.isTerminalPassthrough(press('KeyK', { ctrl: true }, false))).toBe(false);
      expect(onWin.isTerminalPassthrough(press('Backquote', { ctrl: true }, false))).toBe(true);
    } finally {
      onWin.useApp.setState({ settings: before });
    }
  });

  it('终端有焦点时（macOS）：⌘ 的自定义组合放行', () => {
    const before = onMac.useApp.getState().settings;
    try {
      onMac.useApp.setState({ settings: { ...before, keybindings: { 'toggle-panel': 'Mod+G', changes: 'Control+G' } } });
      expect(onMac.isTerminalPassthrough(press('KeyG', { meta: true }, true))).toBe(true);
      // ⌃ 加字母在 macOS 的终端里同样是 shell 的键
      expect(onMac.isTerminalPassthrough(press('KeyG', { ctrl: true }, true))).toBe(false);
    } finally {
      onMac.useApp.setState({ settings: before });
    }
  });
});
