import {
  MEMORY_CONTENT_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  type MemoryInput,
  type MemoryRecord,
  type MemoryType,
  type ProjectRecord,
} from '@huaye/shared';
import { homeProject } from '../../lib/worktree';

// ───────────────────────────── 表单 ─────────────────────────────

export const GLOBAL_SCOPE = 'global';

export interface MemoryDraft {
  title: string;
  description: string;
  type: MemoryType;
  /** GLOBAL_SCOPE 或项目 id：界面上是同一个下拉框 */
  scope: string;
  content: string;
}

export type MemoryTextField = 'title' | 'description' | 'content';
export const MEMORY_LIMITS: Record<MemoryTextField, number> = {
  title: MEMORY_TITLE_MAX,
  description: MEMORY_DESCRIPTION_MAX,
  content: MEMORY_CONTENT_MAX,
};
const TEXT_FIELDS: readonly MemoryTextField[] = ['title', 'description', 'content'];

export function toDraft(m?: MemoryRecord): MemoryDraft {
  if (!m) return { title: '', description: '', type: 'user', scope: GLOBAL_SCOPE, content: '' };
  return { title: m.title, description: m.description, type: m.type, scope: m.projectId ?? GLOBAL_SCOPE, content: m.content };
}

export function toInput(d: MemoryDraft, id?: string): MemoryInput {
  return {
    ...(id ? { id } : {}),
    ...(d.scope === GLOBAL_SCOPE ? { scope: 'global' as const } : { scope: 'project' as const, projectId: d.scope }),
    type: d.type,
    title: d.title.trim(),
    description: d.description.trim(),
    content: d.content.trim(),
  };
}

export function sameDraft(a: MemoryDraft, b: MemoryDraft): boolean {
  return a.type === b.type && a.scope === b.scope && TEXT_FIELDS.every((f) => a[f].trim() === b[f].trim());
}

/** 用到上限的八成才显示计数：平时不占地方，快满时来得及收笔 */
const NEAR_RATIO = 0.8;

export interface FieldCount {
  /** 与主进程的校验一致：不算首尾空白 */
  count: number;
  max: number;
  near: boolean;
  /** 超出多少字，没超是 0 */
  over: number;
}

export function countField(d: MemoryDraft, field: MemoryTextField): FieldCount {
  const count = d[field].trim().length;
  const max = MEMORY_LIMITS[field];
  return { count, max, near: count >= max * NEAR_RATIO, over: Math.max(0, count - max) };
}

export const isOverLimit = (d: MemoryDraft): boolean => TEXT_FIELDS.some((f) => countField(d, f).over > 0);

/** 必填而没填的，按表单里的顺序 */
export const missingFields = (d: MemoryDraft): MemoryTextField[] => (['title', 'content'] as const).filter((f) => !d[f].trim());

// ───────────────────────────── 列表分组 ─────────────────────────────

export type MemoryGroup = { key: string; items: MemoryRecord[] } & ({ kind: 'global' } | { kind: 'project'; name: string } | { kind: 'removed' });

/** 全局在最前，然后按项目列表的顺序，最后是已移除的项目。没有记忆的组不出现；组内保持传入的顺序 */
export function groupMemories(records: readonly MemoryRecord[], projects: readonly ProjectRecord[]): MemoryGroup[] {
  const global: MemoryRecord[] = [];
  const removed: MemoryRecord[] = [];
  const byProject = new Map<string, MemoryRecord[]>();
  for (const m of records) {
    if (m.scope === 'global') {
      global.push(m);
      continue;
    }
    const project = homeProject(
      projects,
      projects.find((p) => p.id === m.projectId),
    );
    if (!project) removed.push(m);
    else byProject.set(project.id, [...(byProject.get(project.id) ?? []), m]);
  }
  return [
    ...(global.length ? [{ kind: 'global' as const, key: GLOBAL_SCOPE, items: global }] : []),
    ...projects.flatMap((p) => {
      const items = byProject.get(p.id);
      return items ? [{ kind: 'project' as const, key: p.id, name: p.name, items }] : [];
    }),
    ...(removed.length ? [{ kind: 'removed' as const, key: 'removed', items: removed }] : []),
  ];
}
