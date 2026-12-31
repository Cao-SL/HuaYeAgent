import type { PermissionMode } from '@huaye/shared';
import type { MessageKey } from '../i18n/core';

export interface ModeMeta {
  id: PermissionMode;
  label: MessageKey;
  description: MessageKey;
  /** 指示点颜色（token 类名）：只读灰、请求蓝、自动绿、完全橙（DESIGN 4.2） */
  dot: string;
  text: string;
}

/** 顺序与菜单里按数字键选择的序号一致：越往下自动程度越高，跳过权限放最后 */
export const MODES: ModeMeta[] = [
  { id: 'ask', label: 'mode.ask', description: 'mode.ask.desc', dot: 'bg-accent', text: 'text-accent' },
  { id: 'auto', label: 'mode.auto', description: 'mode.auto.desc', dot: 'bg-success', text: 'text-success' },
  { id: 'plan', label: 'mode.plan', description: 'mode.plan.desc', dot: 'bg-border-strong', text: 'text-secondary' },
  { id: 'full', label: 'mode.full', description: 'mode.full.desc', dot: 'bg-warning', text: 'text-warning' },
];

export function modeMeta(id: PermissionMode): ModeMeta {
  return MODES.find((m) => m.id === id) ?? MODES[0]!;
}
