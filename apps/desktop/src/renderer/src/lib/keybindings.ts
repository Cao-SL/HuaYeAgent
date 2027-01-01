import { bindingTable, effectiveBindings, pressCombos, type KeyCommand, type KeybindingOverrides } from '@huaye/shared';
import { isMac } from './api';
import { useApp } from '../stores/app';

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { getModifierState?(key: string): boolean };

/**
 * 这次按键对应的组合（这个平台上的写法，见 platformCombo），可能有两个候选。只按了修饰键、或不可能是快捷键时为空。
 * AltGr 在 Windows 上报成 Ctrl+Alt，但它是用来打字的。
 */
export function eventCombos(e: KeyEventLike, mac: boolean = isMac): string[] {
  if (e.getModifierState?.('AltGraph')) return [];
  return pressCombos({ key: e.key, code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey }, mac);
}

let cached: { overrides: KeybindingOverrides | undefined; mac: boolean; table: Map<string, KeyCommand> } | null = null;

/** 按键 → 命令的表。设置没变就用上一次算好的：每次按键都要查 */
export function commandTable(overrides: KeybindingOverrides | undefined, mac: boolean = isMac): Map<string, KeyCommand> {
  if (!cached || cached.overrides !== overrides || cached.mac !== mac) cached = { overrides, mac, table: bindingTable(overrides, mac) };
  return cached.table;
}

/** 这次按键对应哪个命令 */
export function commandOfEvent(e: KeyEventLike, overrides: KeybindingOverrides | undefined, mac: boolean = isMac): KeyCommand | undefined {
  const table = commandTable(overrides, mac);
  for (const combo of eventCombos(e, mac)) {
    const command = table.get(combo);
    if (command) return command;
  }
  return undefined;
}

/** 一个命令现在的快捷键（有两个默认组合的给第一个）；被用户关掉了就没有 */
export function keysOf(command: KeyCommand, overrides: KeybindingOverrides | undefined): string | undefined {
  return effectiveBindings(overrides)[command][0];
}

/** 界面上显示某个命令的快捷键提示用：用户改了之后跟着变 */
export function useKeys(command: KeyCommand): string | undefined {
  return useApp((s) => keysOf(command, s.settings.keybindings));
}
