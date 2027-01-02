import type { PermissionMode } from '@huaye/shared';
import type { MessageKey } from '../i18n/core';

export interface ModeMeta {
  id: PermissionMode;
  label: MessageKey;
  description: MessageKey;
  /** 指示点颜色（token 类名）：计划灰、手动主色、接受编辑绿、自动用正文色、跳过权限橙（DESIGN 4.2） */
  dot: string;
  text: string;
}

/**
 * 顺序就是菜单里数字键的序号，跳过权限放最后。
 * 自动排在计划后面：前三项的序号用户已经按熟了，插在中间会让想选「计划」的人按出一个会动文件的模式
 */
export const MODES: ModeMeta[] = [
  { id: 'ask', label: 'mode.ask', description: 'mode.ask.desc', dot: 'bg-accent', text: 'text-accent' },
  { id: 'auto', label: 'mode.auto', description: 'mode.auto.desc', dot: 'bg-success', text: 'text-success' },
  { id: 'plan', label: 'mode.plan', description: 'mode.plan.desc', dot: 'bg-border-strong', text: 'text-secondary' },
  // 剩下的语义色只有表示错误的红，用在这里会被当成危险，所以用正文色
  { id: 'smart', label: 'mode.smart', description: 'mode.smart.desc', dot: 'bg-inverse', text: 'text-primary' },
  { id: 'full', label: 'mode.full', description: 'mode.full.desc', dot: 'bg-warning', text: 'text-warning' },
];

export function modeMeta(id: PermissionMode): ModeMeta {
  return MODES.find((m) => m.id === id) ?? MODES[0]!;
}
