/** 是否运行在 macOS 上（渲染进程无 Node 能力，只能看 navigator）。 */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac/i.test(navigator.platform);
}

const MAC_KEYS: Record<string, string> = {
  // 快捷键统一按「Ctrl = 主修饰键」书写，在 macOS 上显示为 ⌘
  ctrl: '⌘',
  mod: '⌘',
  cmd: '⌘',
  command: '⌘',
  meta: '⌘',
  control: '⌃',
  alt: '⌥',
  option: '⌥',
  opt: '⌥',
  shift: '⇧',
  enter: '↩',
  return: '↩',
  backspace: '⌫',
  delete: '⌫',
  del: '⌫',
  esc: 'esc',
  escape: 'esc',
  tab: '⇥',
  space: 'Space',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
};

const WIN_KEYS: Record<string, string> = {
  ctrl: 'Ctrl',
  mod: 'Ctrl',
  cmd: 'Ctrl',
  command: 'Ctrl',
  meta: 'Win',
  control: 'Ctrl',
  '⌘': 'Ctrl',
  '⌃': 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  '⌥': 'Alt',
  shift: 'Shift',
  '⇧': 'Shift',
  enter: 'Enter',
  return: 'Enter',
  '↩': 'Enter',
  backspace: 'Backspace',
  '⌫': 'Backspace',
  delete: 'Del',
  del: 'Del',
  esc: 'Esc',
  escape: 'Esc',
  tab: 'Tab',
  space: 'Space',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
};

/** 按平台显示单个按键：macOS 用 ⌘ ⌥ ⇧ 符号，Windows 用 Ctrl / Alt / Shift。 */
export function formatKey(key: string, mac: boolean = isMacPlatform()): string {
  const k = key.trim();
  const mapped = (mac ? MAC_KEYS : WIN_KEYS)[k.toLowerCase()] ?? (mac ? undefined : WIN_KEYS[k]);
  if (mapped) return mapped;
  return k.length === 1 ? k.toUpperCase() : k;
}

/** 把 'Ctrl+Shift+K' 拆成按键数组。 */
export function parseShortcut(shortcut: string): string[] {
  return shortcut
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 格式化整串快捷键：macOS 为 '⇧⌘K'（修饰键按系统顺序 ⌃⌥⇧⌘ 紧排），Windows 为 'Ctrl+Shift+K'。 */
export function formatShortcut(shortcut: string, mac: boolean = isMacPlatform()): string {
  const keys = parseShortcut(shortcut).map((k) => formatKey(k, mac));
  if (!mac) return keys.join('+');
  const order = ['⌃', '⌥', '⇧', '⌘'];
  const mods = keys.filter((k) => order.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const rest = keys.filter((k) => !order.includes(k));
  return [...mods, ...rest].join('');
}
