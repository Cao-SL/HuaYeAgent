/** 修饰键的虚拟键码 */
const MODIFIERS: Record<string, number> = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12 };

const NAMED: Record<string, number> = {
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  // 美式键盘上的位置；只用在组合键里（如 ctrl+=），打标点用输入文字
  '=': 0xbb, '-': 0xbd, ',': 0xbc, '.': 0xbe, '/': 0xbf, ';': 0xba, '[': 0xdb, ']': 0xdd, "'": 0xde, '`': 0xc0, '\\': 0xdc,
};

function keyCode(name: string): number | null {
  const named = NAMED[name];
  if (named !== undefined) return named;
  if (/^[a-z0-9]$/.test(name)) return name.toUpperCase().charCodeAt(0);
  const f = /^f([1-9]|1[0-2])$/.exec(name);
  return f ? 0x6f + Number(f[1]) : null;
}

/**
 * 会离开目标窗口、或者由系统接管的组合。发出去就不再是「操作这个程序」了。
 * ctrl+alt+esc 是叫停用的，AI 自己按等于停掉自己。
 */
const SYSTEM_COMBOS: Array<(mods: ReadonlySet<number>, key: number) => boolean> = [
  (m, k) => m.has(0x12) && (k === 0x09 || k === 0x1b),
  (m, k) => m.has(0x11) && k === 0x1b,
  // 输入法和常见的全局快捷键都用 ctrl+alt；ctrl+alt+del 本来也发不出去
  (m) => m.has(0x11) && m.has(0x12),
];

export type KeyCombo = { ok: true; keys: number[] } | { ok: false; reason: 'unknown' | 'system' };

/** 把「ctrl+shift+s」这样的写法换成虚拟键码，按下的先后就是数组的先后 */
export function parseKeyCombo(combo: string): KeyCombo {
  // 「+」本身也可能是要按的键：ctrl++
  const parts = combo.trim().toLowerCase().replace(/\+\+$/, '+=').split('+').map((p) => p.trim());
  const last = parts.pop() ?? '';
  const mods: number[] = [];
  for (const p of parts) {
    if (/^(win|windows|cmd|meta|super)$/.test(p)) return { ok: false, reason: 'system' };
    const m = MODIFIERS[p];
    if (m === undefined) return { ok: false, reason: 'unknown' };
    if (!mods.includes(m)) mods.push(m);
  }
  if (/^(win|windows|cmd|meta|super|printscreen|prtsc)$/.test(last)) return { ok: false, reason: 'system' };
  const key = keyCode(last);
  if (key === null) return { ok: false, reason: 'unknown' };
  const set = new Set(mods);
  if (SYSTEM_COMBOS.some((hit) => hit(set, key))) return { ok: false, reason: 'system' };
  return { ok: true, keys: [...mods, key] };
}
