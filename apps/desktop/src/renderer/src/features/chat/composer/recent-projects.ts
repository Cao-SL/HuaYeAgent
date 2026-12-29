import type { ProjectRecord } from '@huaye/shared';
import { topProjects } from '../../../lib/worktree';

export const RECENT_PROJECT_LIMIT = 8;

/** 最近打开的项目。当前项目即使很久没打开也要在列表里，否则菜单里看不出选中的是哪个 */
export function recentProjects(
  projects: readonly ProjectRecord[],
  currentId: string | undefined,
  limit = RECENT_PROJECT_LIMIT,
): ProjectRecord[] {
  const sorted = topProjects(projects).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const top = sorted.slice(0, limit);
  const current = sorted.find((p) => p.id === currentId);
  if (!current || top.includes(current)) return top;
  return [...top.slice(0, limit - 1), current];
}
