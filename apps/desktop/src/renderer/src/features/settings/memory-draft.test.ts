import { describe, expect, it } from 'vitest';
import { MemoryInputSchema, type MemoryRecord, type ProjectRecord } from '@huaye/shared';
import { countField, groupMemories, isOverLimit, missingFields, sameDraft, toDraft, toInput, type MemoryDraft } from './memory-draft';

const memo = (id: string, patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  id,
  scope: 'global',
  type: 'feedback',
  title: id,
  description: '摘要',
  content: '正文',
  source: 'user',
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});
const project = (id: string, patch: Partial<ProjectRecord> = {}): ProjectRecord => ({ id, name: `项目 ${id}`, path: `/${id}`, createdAt: 0, lastOpenedAt: 0, ...patch }) as ProjectRecord;
const draft = (patch: Partial<MemoryDraft> = {}): MemoryDraft => ({ ...toDraft(), title: '标题', content: '正文', ...patch });

describe('记忆表单', () => {
  it('记录和表单互相转换，结果能通过主进程的校验', () => {
    const m = memo('m', { scope: 'project', projectId: 'p' });
    const input = toInput(toDraft(m), m.id);
    expect(input).toEqual({ id: 'm', scope: 'project', projectId: 'p', type: 'feedback', title: 'm', description: '摘要', content: '正文' });
    expect(MemoryInputSchema.safeParse(input).success).toBe(true);
    expect(toInput(draft())).not.toHaveProperty('id');
    expect(toInput(draft())).not.toHaveProperty('projectId');
  });

  it('首尾空白不算改动', () => {
    expect(sameDraft(draft(), draft({ title: ' 标题 ' }))).toBe(true);
    expect(sameDraft(draft(), draft({ scope: 'p' }))).toBe(false);
  });

  it('快满时才显示计数，超过上限不能保存，界限与校验一致', () => {
    expect(countField(draft({ title: 'x'.repeat(63) }), 'title').near).toBe(false);
    expect(countField(draft({ title: 'x'.repeat(64) }), 'title')).toEqual({ count: 64, max: 80, near: true, over: 0 });
    for (const [field, max] of [['title', 80], ['description', 150], ['content', 4000]] as const) {
      const full = draft({ [field]: ` ${'x'.repeat(max)} ` });
      const over = draft({ [field]: 'x'.repeat(max + 2) });
      expect(isOverLimit(full)).toBe(false);
      expect(MemoryInputSchema.safeParse(toInput(full)).success).toBe(true);
      expect(isOverLimit(over)).toBe(true);
      expect(countField(over, field).over).toBe(2);
      expect(MemoryInputSchema.safeParse(toInput(over)).success).toBe(false);
    }
  });

  it('标题和正文必填，摘要不必', () => {
    expect(missingFields(draft({ title: ' ', content: '' }))).toEqual(['title', 'content']);
    expect(missingFields(draft({ description: '' }))).toEqual([]);
  });
});

describe('记忆分组', () => {
  const projects = [project('p1'), project('p2'), project('copy', { parentId: 'p2' })];

  it('全局在前，项目按列表顺序，已移除的在最后；空的组不出现', () => {
    const groups = groupMemories(
      [
        memo('gone', { scope: 'project', projectId: 'x' }),
        memo('b', { scope: 'project', projectId: 'p2' }),
        memo('a', { scope: 'project', projectId: 'p1' }),
        memo('g'),
        memo('b2', { scope: 'project', projectId: 'p2' }),
      ],
      projects,
    );
    expect(groups.map((g) => [g.kind, g.items.map((m) => m.id)])).toEqual([
      ['global', ['g']],
      ['project', ['a']],
      ['project', ['b', 'b2']],
      ['removed', ['gone']],
    ]);
    expect(groups[2]).toMatchObject({ name: '项目 p2' });
    expect(groupMemories([], projects)).toEqual([]);
  });

  it('记在独立副本名下的归到父项目', () => {
    expect(groupMemories([memo('c', { scope: 'project', projectId: 'copy' })], projects)).toMatchObject([{ kind: 'project', name: '项目 p2' }]);
  });
});
