import { z } from 'zod';

/**
 * 可以改快捷键的全局命令和它们的默认组合（M7-16）。主进程（macOS 菜单的加速键）和渲染进程（按键匹配、提示）共用。
 * 写法：修饰键按 Mod、Control、Alt、Shift 的顺序，最后是键名；字母大写。
 * Mod 在 macOS 上是 ⌘、其他平台是 Ctrl；Control 两个平台都是物理 Ctrl（⌘Tab、⌘` 归系统），所以在 Windows 上和 Mod 是同一个键。
 */
export const KEY_COMMANDS = [
  { id: 'palette', defaults: ['Mod+K'] },
  { id: 'new', defaults: ['Mod+N'] },
  { id: 'open-folder', defaults: ['Mod+Shift+O'] },
  { id: 'settings', defaults: ['Mod+,'] },
  { id: 'shortcuts', defaults: ['Mod+/'] },
  { id: 'next-session', defaults: ['Control+Tab', 'Mod+Shift+]'] },
  { id: 'prev-session', defaults: ['Control+Shift+Tab', 'Mod+Shift+['] },
  { id: 'close-session', defaults: ['Mod+W'] },
  { id: 'focus', defaults: ['Mod+L'] },
  { id: 'voice-input', defaults: ['Mod+Shift+S'] },
  { id: 'mode-menu', defaults: ['Mod+Shift+M'] },
  { id: 'model-menu', defaults: ['Mod+Shift+I'] },
  { id: 'effort-menu', defaults: ['Mod+Shift+E'] },
  { id: 'toggle-sidebar', defaults: ['Mod+B'] },
  { id: 'toggle-panel', defaults: ['Mod+J'] },
  { id: 'search', defaults: ['Mod+Shift+F'] },
  { id: 'terminal', defaults: ['Control+`'] },
  { id: 'transcript', defaults: ['Control+O'] },
  { id: 'changes', defaults: ['Mod+Shift+D'] },
  { id: 'browser', defaults: ['Mod+Shift+B'] },
  { id: 'side-chat', defaults: ['Mod+;'] },
  { id: 'close-pane', defaults: ['Mod+\\'] },
  { id: 'close-split', defaults: ['Mod+Alt+W'] },
] as const satisfies ReadonlyArray<{ id: string; defaults: readonly string[] }>;

export type KeyCommand = (typeof KEY_COMMANDS)[number]['id'];

/** 用户的改动：命令 → 组合。空串表示这个命令不要快捷键；没写的命令用默认 */
export type KeybindingOverrides = Readonly<Record<string, string>>;

export const KeybindingsSchema = z
  .record(z.string().min(1).max(40), z.string().max(40))
  .refine((r) => Object.keys(r).length <= 64, { message: 'too many keybindings' });

const MODS = ['Mod', 'Control', 'Alt', 'Shift'] as const;
type Mod = (typeof MODS)[number];
const isMod = (s: string): s is Mod => (MODS as readonly string[]).includes(s);

/** 除字母、数字、符号之外认得的键 */
const NAMED_KEYS = new Set([
  'Tab', 'Enter', 'Esc', 'Space', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

const isFunctionKey = (key: string): boolean => /^F\d{1,2}$/.test(key);

function keyName(raw: string): string | null {
  if (NAMED_KEYS.has(raw)) return raw;
  // 加号是分隔符，不能当键名；空白和控制字符也不行
  if ([...raw].length !== 1 || raw === '+' || /[\s\p{Cc}]/u.test(raw)) return null;
  return raw.toUpperCase();
}

/** 规范写法；写得不对返回 null */
export function canonicalCombo(combo: string): string | null {
  const parts = combo.split('+').map((s) => s.trim());
  const key = keyName(parts.pop() ?? '');
  if (!key || parts.some((p) => !isMod(p)) || new Set(parts).size !== parts.length) return null;
  return [...MODS.filter((m) => parts.includes(m)), key].join('+');
}

/**
 * 这个平台上实际按的是什么：Windows / Linux 上 Control 就是 Mod。
 * 比较两个组合是不是同一个、查一次按键对应哪个命令，都要先经过这里。
 */
export function platformCombo(combo: string, mac: boolean): string {
  if (mac) return combo;
  const parts = combo.split('+');
  const key = parts.pop()!;
  const mods = new Set(parts.map((p) => (p === 'Control' ? 'Mod' : p)));
  return [...MODS.filter((m) => mods.has(m)), key].join('+');
}

const known = new Set<string>(KEY_COMMANDS.map((c) => c.id));
export const isKeyCommand = (id: string): id is KeyCommand => known.has(id);

/** 每个命令现在生效的组合（显示用的写法）。改过的命令只有一个组合或没有；没改过的用默认 */
export function effectiveBindings(overrides: KeybindingOverrides | undefined): Record<KeyCommand, readonly string[]> {
  const out = {} as Record<KeyCommand, readonly string[]>;
  for (const c of KEY_COMMANDS) {
    const custom = overrides && Object.hasOwn(overrides, c.id) ? overrides[c.id] : undefined;
    if (custom === undefined) out[c.id] = c.defaults;
    else if (custom === '') out[c.id] = [];
    else {
      const combo = canonicalCombo(custom);
      // 存的东西读不懂就当没改过：宁可回到默认，也不让一个命令悄悄没了快捷键
      out[c.id] = combo ? [combo] : c.defaults;
    }
  }
  return out;
}

/** 按键 → 命令的查找表，键是这个平台上的组合 */
export function bindingTable(overrides: KeybindingOverrides | undefined, mac: boolean): Map<string, KeyCommand> {
  const table = new Map<string, KeyCommand>();
  for (const [id, combos] of Object.entries(effectiveBindings(overrides)) as Array<[KeyCommand, readonly string[]]>) {
    for (const combo of combos) {
      const key = platformCombo(combo, mac);
      // 两个命令撞了同一个组合（只可能来自手改的设置）：先登记的留着
      if (!table.has(key)) table.set(key, id);
    }
  }
  return table;
}

/** 留给编辑、界面里别处和系统的组合，不能绑给命令 */
const RESERVED = [
  'Mod+C', 'Mod+V', 'Mod+X', 'Mod+A', 'Mod+Z', 'Mod+Y', 'Mod+Shift+Z', 'Mod+Shift+V',
  'Mod+S', 'Mod+F', 'Mod+R', 'Mod+Shift+R', 'Mod+=', 'Mod+-', 'Mod+0',
  'Alt+C', 'Alt+F4', 'F2', 'F5', 'F11', 'F12',
];
/** macOS 系统和原生菜单占着的 */
const RESERVED_MAC = [
  'Mod+Q', 'Mod+Shift+Q', 'Mod+Control+Q', 'Mod+H', 'Mod+Alt+H', 'Mod+M', 'Mod+Alt+M', 'Mod+Shift+W',
  'Mod+Tab', 'Mod+Shift+Tab', 'Mod+`', 'Mod+Shift+`', 'Mod+Control+F', 'Mod+Alt+D', 'Mod+Control+D',
  'Mod+Shift+3', 'Mod+Shift+4', 'Mod+Shift+5', 'Mod+Shift+/',
];
/** 这些键带什么修饰键都是在编辑文字或操作界面。Tab 例外见下 */
const EDITING_KEYS = new Set(['Enter', 'Esc', 'Space', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown']);

export type ComboProblem =
  | { reason: 'invalid' }
  /** 只有字母或只带 Shift：那是在打字 */
  | { reason: 'needs-modifier' }
  | { reason: 'reserved' }
  | { reason: 'conflict'; with: KeyCommand };

/**
 * 这个组合能不能绑给 command。能就返回规范写法。
 * 判断按所在平台做：Windows 上 Ctrl+O 和 Mod+O 是同一个键，算冲突。
 */
export function checkCombo(combo: string, command: KeyCommand, overrides: KeybindingOverrides | undefined, mac: boolean): { ok: true; combo: string } | ({ ok: false } & ComboProblem) {
  const canon = canonicalCombo(combo);
  if (!canon) return { ok: false, reason: 'invalid' };
  const here = platformCombo(canon, mac);
  const parts = here.split('+');
  const key = parts.pop()!;
  const strong = parts.includes('Mod') || parts.includes('Control') || (parts.includes('Alt') && !mac);
  // macOS 上 ⌥ 加字母是在输入特殊字符，不算修饰
  if (!strong && !isFunctionKey(key)) return { ok: false, reason: 'needs-modifier' };
  // Tab 只在和 Ctrl / ⌘ 一起、不带 Alt 时可用（Alt+Tab 是系统的）
  if (EDITING_KEYS.has(key) || (key === 'Tab' && (parts.includes('Alt') || !strong))) return { ok: false, reason: 'reserved' };
  const reserved = [...RESERVED, ...(mac ? RESERVED_MAC : [])].map((r) => platformCombo(r, mac));
  if (reserved.includes(here)) return { ok: false, reason: 'reserved' };
  for (const [id, combos] of Object.entries(effectiveBindings(overrides)) as Array<[KeyCommand, readonly string[]]>) {
    if (id !== command && combos.some((c) => platformCombo(c, mac) === here)) return { ok: false, reason: 'conflict', with: id };
  }
  return { ok: true, combo: canon };
}

/**
 * 能不能把一个命令恢复成默认键位：它的默认组合可能已经被用户改给了别的命令，恢复了就成了两个命令同一个键。
 * 「全部恢复默认」不用查：默认组合之间互不相同。
 */
export function checkReset(command: KeyCommand, overrides: KeybindingOverrides | undefined, mac: boolean): { ok: true } | { ok: false; reason: 'conflict'; with: KeyCommand; combo: string } {
  const rest = Object.fromEntries(Object.entries(overrides ?? {}).filter(([id]) => id !== command));
  for (const combo of KEY_COMMANDS.find((c) => c.id === command)?.defaults ?? []) {
    const result = checkCombo(combo, command, rest, mac);
    if (!result.ok && result.reason === 'conflict') return { ok: false, reason: 'conflict', with: result.with, combo: platformCombo(combo, mac) };
  }
  return { ok: true };
}

/** 改一个命令的快捷键后的新设置。combo：组合；''：不要快捷键；null：恢复默认。和默认一样的不存 */
export function withBinding(overrides: KeybindingOverrides | undefined, command: KeyCommand, combo: string | null, mac: boolean): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, value] of Object.entries(overrides ?? {})) if (id !== command && isKeyCommand(id)) next[id] = value;
  if (combo === null) return next;
  const defaults = KEY_COMMANDS.find((c) => c.id === command)!.defaults as readonly string[];
  const canon = combo === '' ? '' : canonicalCombo(combo);
  if (canon === null) return next;
  // 只有一个默认组合、新的和它是同一个键：等于没改
  if (canon !== '' && defaults.length === 1 && platformCombo(defaults[0]!, mac) === platformCombo(canon, mac)) return next;
  next[command] = canon;
  return next;
}

const ACCELERATOR_KEYS: Record<string, string> = { Enter: 'Return', Esc: 'Escape' };

/** 转成 Electron 菜单的加速键写法 */
export function toAccelerator(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === 'Mod' ? 'CmdOrCtrl' : m === 'Control' ? 'Ctrl' : m));
  return [...mods, ACCELERATOR_KEYS[key] ?? key].join('+');
}

// ---------- 一次按键是哪个组合 ----------

/** 一次按键里和快捷键有关的部分。页面的 KeyboardEvent 和主进程收到的按键输入都整理成这个样子 */
export interface KeyPress {
  /** 打出来的字符或键名（KeyboardEvent.key） */
  key: string;
  /** 物理键位（KeyboardEvent.code）；拿不到时只按字符认 */
  code?: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/** 按住 Shift 或 ⌥ 后字符会变（] 变成 }，W 变成 ∑），这些键改按物理键位认 */
const CODE_KEYS: Readonly<Record<string, string>> = {
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Backslash: '\\',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  // macOS 上 ⌥Space 打出来的是不换行空格，按字符认不出是空格键
  Space: 'Space',
};
const KEY_NAMES: Readonly<Record<string, string>> = {
  Tab: 'Tab',
  Enter: 'Enter',
  Escape: 'Esc',
  ' ': 'Space',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

/**
 * 这次按下的是哪个键，可能有两种认法，靠前的优先：
 * - 字母按字符认，跟着键盘布局走（AZERTY 上印着 A 的键就是 A）。
 * - 符号和数字先按字符认（法语键盘的逗号不在美式键盘的位置上），再按物理键位认（带 Shift 时字符已经变了）。
 * - 不是拉丁字母的布局（如俄语）字符对不上任何组合，落到物理键位上。
 */
function keyCandidates(p: KeyPress): string[] {
  const named = KEY_NAMES[p.key] ?? (/^F\d{1,2}$/.test(p.key) ? p.key : undefined);
  if (named) return [named];
  if (/^[a-z]$/i.test(p.key) && !p.alt) return [p.key.toUpperCase()];
  const out: string[] = [];
  if ([...p.key].length === 1 && !p.shift && !p.alt && p.key !== '+' && !/\s/.test(p.key)) out.push(p.key.toUpperCase());
  const code = p.code ?? '';
  const byCode = /^Key([A-Z])$/.exec(code)?.[1] ?? /^Digit(\d)$/.exec(code)?.[1] ?? CODE_KEYS[code];
  if (byCode) out.push(byCode);
  return [...new Set(out)];
}

/**
 * 这次按键对应的组合（这个平台上的写法，见 platformCombo），可能有两个候选。只按了修饰键、或不可能是快捷键时为空。
 * Windows 键的组合归系统。
 */
export function pressCombos(p: KeyPress, mac: boolean): string[] {
  if (!mac && p.meta) return [];
  const mods = [(mac ? p.meta : p.ctrl) ? 'Mod' : '', mac && p.ctrl ? 'Control' : '', p.alt ? 'Alt' : '', p.shift ? 'Shift' : ''].filter(Boolean);
  return keyCandidates(p).map((key) => [...mods, key].join('+'));
}
