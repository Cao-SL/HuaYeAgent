/** 界面文案分片（自定义快捷键）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const keybindingsZh = {
  'keybindings.hint': '点键位可以修改。',
  'keybindings.edit': '修改「{name}」的快捷键，现在是 {keys}',
  'keybindings.unset': '未设置',
  'keybindings.custom': '已修改',
  'keybindings.record': '按下新的快捷键…',
  'keybindings.record.cancel': '按 {key} 取消',
  'keybindings.clear': '清除',
  'keybindings.reset': '恢复默认',
  'keybindings.resetAll': '全部恢复默认',
  'keybindings.resetAll.done': '快捷键已全部恢复默认',
  'keybindings.manage': '查看和修改',

  'keybindings.problem.invalid': '这个键不能用作快捷键，换一个试试',
  'keybindings.problem.needsModifier': '要和 {mods} 一起按，或者用 F1–F12',
  'keybindings.problem.reserved': '{keys} 留给编辑或系统使用，换一个试试',
  'keybindings.problem.conflict': '{keys} 已用于「{name}」',
} as const;

export const keybindingsEn: Record<keyof typeof keybindingsZh, string> = {
  'keybindings.hint': 'Click a shortcut to change it.',
  'keybindings.edit': 'Change the shortcut for “{name}”, currently {keys}',
  'keybindings.unset': 'Not set',
  'keybindings.custom': 'Modified',
  'keybindings.record': 'Press new shortcut…',
  'keybindings.record.cancel': 'Press {key} to cancel',
  'keybindings.clear': 'Clear',
  'keybindings.reset': 'Restore default',
  'keybindings.resetAll': 'Restore all defaults',
  'keybindings.resetAll.done': 'All shortcuts restored to defaults',
  'keybindings.manage': 'View and edit',

  'keybindings.problem.invalid': 'This key can’t be used as a shortcut. Try another one',
  'keybindings.problem.needsModifier': 'Hold {mods} as well, or use F1–F12',
  'keybindings.problem.reserved': '{keys} is reserved for editing or the system. Try another one',
  'keybindings.problem.conflict': '{keys} is already used for “{name}”',
};
