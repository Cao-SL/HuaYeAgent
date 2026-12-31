import type { MemoryRecord, MemoryScope, MemoryType } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import { ruleOwnerId } from './project-rules';

/** 正文累计带多少字。这段文字会随每条用户消息存一份，不能太长 */
export const MEMORY_CONTEXT_MAX_CHARS = 6000;

const TYPE_LABEL: Record<MemoryType, string> = { user: '用户', feedback: '做法', project: '项目', reference: '参考' };
export const SCOPE_LABEL: Record<MemoryScope, string> = { global: '全局', project: '当前项目' };

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** 「[id]（类型）标题 — 摘要」 */
export function memoryHeadline(m: MemoryRecord): string {
  const description = oneLine(m.description);
  return `[${m.id}]（${TYPE_LABEL[m.type]}）${oneLine(m.title)}${description ? ` — ${description}` : ''}`;
}

/** 项目记忆记在谁名下。与权限规则一致：独立副本里存的和读的都是父项目的 */
export function memoryOwnerId(store: Pick<Store, 'getProject'>, projectId: string | undefined): string | undefined {
  const project = projectId ? store.getProject(projectId) : undefined;
  return project && ruleOwnerId(project);
}

/**
 * 把记忆整理成带给模型的一段文字；没有记忆时返回 undefined。
 *
 * 结果会存进消息、与上一轮逐字比较，所以只取决于传入的记忆：自己排序，不写「几天前」这类随时间变的内容。
 * 额度按最近修改分配、不分范围，否则全局记忆多的时候，当前项目的一条正文也带不上。
 */
export function renderMemories(memories: readonly MemoryRecord[], readTool?: string): string | undefined {
  if (!memories.length) return undefined;
  const sorted = [...memories].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  const full = new Set<string>();
  let left = MEMORY_CONTEXT_MAX_CHARS;
  for (const m of sorted) {
    if (m.content.length > left) continue;
    left -= m.content.length;
    full.add(m.id);
  }
  const parts = (['global', 'project'] as const).flatMap((scope) => {
    const items = sorted.filter((m) => m.scope === scope);
    if (!items.length) return [];
    const lines = items.map((m) => `- ${memoryHeadline(m)}${full.has(m.id) ? `\n${m.content.trim().replace(/^(?=.)/gm, '  ')}` : ''}`);
    return [`### ${SCOPE_LABEL[scope]}\n${lines.join('\n')}`];
  });
  if (full.size < sorted.length) {
    parts.push(`有 ${sorted.length - full.size} 条只列出了标题和摘要${readTool ? `，需要时用 ${readTool} 按 id 取正文` : ''}。`);
  }
  // 整段放在 <system-reminder> 里，记忆里恰好写着结束标签的话，后面的内容会跑到标签外面
  return parts.join('\n\n').replace(/<\/(?=\s*system-reminder)/gi, '<\\/');
}
