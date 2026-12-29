import type { ProjectRecord } from '@huaye/shared';

/** 独立副本（git worktree）登记为带 parentId 的项目；对用户来说它仍属于父项目，列项目时不单独出现 */
export function topProjects(projects: readonly ProjectRecord[]): ProjectRecord[] {
  return projects.filter((p) => !p.parentId);
}

/** 界面上用来称呼它的项目：副本返回父项目，其余返回自己 */
export function homeProject<P extends ProjectRecord | undefined>(projects: readonly ProjectRecord[], project: P): P | ProjectRecord {
  return project?.parentId ? (projects.find((p) => p.id === project.parentId) ?? project) : project;
}
