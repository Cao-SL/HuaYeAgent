import type { PermissionMode } from '@huaye/shared';

export interface ModeMeta {
  id: PermissionMode;
  label: string;
  description: string;
  /** 指示点颜色（token 类名）：只读灰、请求蓝、自动绿、完全橙（DESIGN 4.2） */
  dot: string;
  text: string;
}

export const MODES: ModeMeta[] = [
  { id: 'plan', label: '只读规划', description: '只读取与分析，不修改文件、不执行命令', dot: 'bg-border-strong', text: 'text-secondary' },
  { id: 'ask', label: '请求批准', description: '修改文件或执行命令前先征求你的同意', dot: 'bg-accent', text: 'text-accent' },
  { id: 'auto', label: '自动编辑', description: '项目内的文件修改自动进行，命令仍需批准', dot: 'bg-success', text: 'text-success' },
  { id: 'full', label: '完全访问', description: '除危险操作外全部自动执行，请谨慎使用', dot: 'bg-warning', text: 'text-warning' },
];

export function modeMeta(id: PermissionMode): ModeMeta {
  return MODES.find((m) => m.id === id) ?? MODES[1]!;
}
