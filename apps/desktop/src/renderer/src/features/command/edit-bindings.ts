import { toast, toastUndo, formatShortcut } from '@huaye/ui';
import { checkCombo, checkReset, platformCombo, withBinding, type ComboProblem, type KeyCommand, type KeybindingOverrides } from '@huaye/shared';
import { isMac } from '../../lib/api';
import { eventCombos } from '../../lib/keybindings';
import { useApp } from '../../stores/app';
import { t as translate, type MessageKey } from '../../i18n/core';
import { errorMessage } from '../settings/parts';
import { shortcutRows } from './use-shortcuts';

// ---------- 录制 ----------

type KeyEventLike = Parameters<typeof eventCombos>[0] & { repeat?: boolean };

/** 不能用的原因，连同按下的组合：提示里要说清楚是哪个组合不行 */
export type KeyProblem = ComboProblem & { combo: string };

export type RecordResult =
  /** 还不是一个组合（只按了修饰键、按住不放的连发），继续等 */
  | { type: 'wait' }
  /** 不归录制管，交给浏览器：在这一行的按钮之间移动、按下按钮 */
  | { type: 'pass' }
  | { type: 'cancel' }
  | { type: 'save'; combo: string }
  | { type: 'reject'; problem: KeyProblem };

/**
 * 录制时按下一个键该怎么办。
 * current 是这一行现在的组合；onAction 表示焦点在「清除」「恢复默认」上，那时回车和空格是在按按钮。
 */
export function recordKey(
  e: KeyEventLike,
  row: { command: KeyCommand; current: string | null },
  overrides: KeybindingOverrides | undefined,
  { onAction = false, mac = isMac }: { onAction?: boolean; mac?: boolean } = {},
): RecordResult {
  const bare = !e.ctrlKey && !e.metaKey && !e.altKey;
  // 单独的 Tab 本来就不能绑，留着让键盘用户够得到这一行的按钮
  if (bare && e.key === 'Tab') return { type: 'pass' };
  if (bare && onAction && (e.key === 'Enter' || e.key === ' ')) return { type: 'pass' };
  if (e.repeat) return { type: 'wait' };
  if (bare && !e.shiftKey && e.key === 'Escape') return { type: 'cancel' };

  const candidates = eventCombos(e, mac);
  // 俄语等布局上第一个候选是当地字母（Ctrl+С），和 Ctrl+C 是同一个键却查不出冲突，所以优先用拉丁字母和符号的那个
  const combo = candidates.find((c) => /^[\x20-\x7e]+$/.test(c)) ?? candidates[0];
  if (!combo) return { type: 'wait' };
  // 按的就是现在的组合：等于没改。有两个默认组合的命令这时也不该丢掉另一个
  if (row.current && platformCombo(row.current, mac) === combo) return { type: 'cancel' };
  const result = checkCombo(combo, row.command, overrides, mac);
  if (result.ok) return { type: 'save', combo: result.combo };
  const { ok: _, ...problem } = result;
  return { type: 'reject', problem: { ...problem, combo } };
}

/** 恢复默认之前：默认组合要是已经给了别的命令，就不恢复，说出被谁占着 */
export function resetProblem(command: KeyCommand, overrides: KeybindingOverrides | undefined, mac: boolean = isMac): KeyProblem | undefined {
  const result = checkReset(command, overrides, mac);
  if (result.ok) return undefined;
  const { ok: _, ...problem } = result;
  return problem;
}

/** 命令的名字，和快捷键表里那一行写的一样 */
export function commandLabel(command: KeyCommand): MessageKey | undefined {
  return shortcutRows(undefined).find((r) => r.command === command)?.label;
}

export function problemText(problem: KeyProblem, t: typeof translate = translate, mac: boolean = isMac): string {
  const keys = formatShortcut(problem.combo, mac);
  switch (problem.reason) {
    case 'invalid':
      return t('keybindings.problem.invalid');
    case 'needs-modifier':
      // macOS 上 ⌥ 加字母是在输入特殊字符，不算数（见 checkCombo）
      return t('keybindings.problem.needsModifier', { mods: [mac ? 'Mod' : 'Control', mac ? 'Control' : 'Alt'].map((k) => formatShortcut(k, mac)).join(' / ') });
    case 'reserved':
      return t('keybindings.problem.reserved', { keys });
    case 'conflict': {
      const label = commandLabel(problem.with);
      return t('keybindings.problem.conflict', { keys, name: label ? t(label) : problem.with });
    }
  }
}

// ---------- 保存 ----------

/** 「全部恢复默认」的撤销提示。之后又改了别的键位就收掉它：那时再撤销会把新改的冲掉 */
let undoToast: string | number | undefined;

async function save(next: Record<string, string>): Promise<boolean> {
  if (undoToast !== undefined) toast.dismiss(undoToast);
  undoToast = undefined;
  const { settings, updateSettings } = useApp.getState();
  const before = settings.keybindings;
  try {
    await updateSettings({ keybindings: next });
    return true;
  } catch (e) {
    // updateSettings 先改界面再保存，没存进去就要退回，不然看起来像已经生效
    useApp.setState((s) => ({ settings: { ...s.settings, keybindings: before } }));
    toast.error(translate('common.saveFailed'), { description: errorMessage(e) });
    return false;
  }
}

/** combo：新的组合；''：不要快捷键；null：恢复默认 */
export function saveBinding(command: KeyCommand, combo: string | null): Promise<boolean> {
  return save(withBinding(useApp.getState().settings.keybindings, command, combo, isMac));
}

export async function resetAllBindings(): Promise<void> {
  const before = { ...useApp.getState().settings.keybindings };
  if (await save({})) undoToast = toastUndo(translate('keybindings.resetAll.done'), () => void save(before));
}
