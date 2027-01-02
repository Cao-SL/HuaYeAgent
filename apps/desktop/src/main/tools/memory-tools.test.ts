import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { MEMORY_CONTENT_MAX, MEMORY_MAX_PER_SCOPE, MEMORY_TITLE_MAX, type PermissionMode } from '@huaye/shared';
import { Store } from '@huaye/storage';
import type { ToolServices } from '@huaye/tools';
import { memoryTools } from './memory-tools';

let store: Store;
let on: boolean;
const changed = vi.fn();
beforeEach(() => {
  store = new Store(':memory:');
  on = true;
  changed.mockClear();
});
afterEach(() => store.close());

const tools = (projectId?: string) =>
  memoryTools({ store, enabled: () => on, changed })({ conversationId: 'c', ...(projectId ? { projectId } : {}), projectRoot: projectId ? 'D:/app' : null });
const tool = (name: string, projectId?: string) => tools(projectId).find((t) => t.name === name)!;
/** 与运行时一致：先校验参数再执行 */
const run = async (name: string, input: object, projectId?: string) => {
  const t = tool(name, projectId);
  const r = await t.execute(t.inputSchema.parse(input), {} as ToolContext<ToolServices>);
  return { ...r, text: r.content.map((b) => (b.type === 'text' ? b.text : '')).join('') };
};
const note = { scope: 'global', type: 'user', title: '称呼', content: '叫我小林' };

it('任何权限模式（包括计划模式）下都直接放行；存和删只给主代理', () => {
  const { id } = store.saveMemory({ scope: 'global', type: 'user', title: 'x', description: '', content: 'x', source: 'user' });
  const inputs: Record<string, unknown> = { memory_save: note, memory_delete: { id }, memory_read: { ids: [id] } };
  expect(tools().map((t) => [t.name, !!t.mainAgentOnly, t.loading ?? 'eager'])).toEqual([
    ['memory_save', true, 'eager'],
    ['memory_delete', true, 'eager'],
    ['memory_read', false, 'eager'],
  ]);
  for (const t of tools()) {
    const action = t.describe(inputs[t.name], {} as ToolDescribeContext);
    for (const mode of ['ask', 'auto', 'full', 'plan'] satisfies PermissionMode[]) {
      expect(createPermissionChecker().check(action, { mode, projectRoot: null, rules: [] }).verdict).toBe('allow');
    }
  }
});

it('总开关关掉后不提供工具；运行中途才关掉的，也不再执行', async () => {
  const save = tool('memory_save');
  on = false;
  expect(tools()).toEqual([]);
  expect(await save.execute(note, {} as ToolContext<ToolServices>)).toMatchObject({ isError: true });
  expect(store.listMemories()).toEqual([]);
});

describe('memory_save', () => {
  it('新建：记下来源和会话，告诉模型 id 和范围，给界面一个展示块', async () => {
    const r = await run('memory_save', { ...note, description: '怎么称呼用户' });
    const [m] = store.listMemories();
    expect(m).toMatchObject({ ...note, description: '怎么称呼用户', source: 'ai', conversationId: 'c' });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain(m!.id);
    expect(r.text).toContain('全局');
    expect(r.display).toEqual([{ type: 'memory_note', action: 'created', memoryId: m!.id, scope: 'global', memoryType: 'user', title: '称呼', content: '叫我小林' }]);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('带 id 是修改；不填摘要时沿用原来的', async () => {
    await run('memory_save', { ...note, description: '摘要' });
    const { id } = store.listMemories()[0]!;
    const r = await run('memory_save', { ...note, id, title: '新称呼', content: '叫我阿林' });
    expect(store.listMemories()).toMatchObject([{ id, title: '新称呼', description: '摘要', content: '叫我阿林' }]);
    expect(r.display).toMatchObject([{ action: 'updated', title: '新称呼' }]);
    expect(await run('memory_save', { ...note, id: 'nope' })).toMatchObject({ isError: true, text: expect.stringContaining('nope') as string });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('同一范围里标题相同（不计空白和大小写）的，修改那一条；别的范围不算', async () => {
    const p = store.addProject({ name: 'app', path: 'D:/app' });
    await run('memory_save', { ...note, title: 'Use PNPM' }, p.id);
    const r = await run('memory_save', { ...note, title: ' use  pnpm ', content: '改' }, p.id);
    expect(r.display).toMatchObject([{ action: 'updated' }]);
    expect(r.text).toContain('同名');
    await run('memory_save', { ...note, scope: 'project', title: 'use pnpm' }, p.id);
    expect(store.listMemories().map((m) => [m.scope, m.content]).sort()).toEqual([['global', '改'], ['project', '叫我小林']]);
  });

  it('项目记忆：没有项目时报错；在独立副本里存到父项目，两边都读得到', async () => {
    expect(await run('memory_save', { ...note, scope: 'project' })).toMatchObject({ isError: true, text: expect.stringContaining('global') as string });
    const p = store.addProject({ name: 'app', path: 'D:/app' });
    const copy = store.addWorktreeProject(p.id, { name: 'x', path: 'D:/app/x', branch: 'x' });
    await run('memory_save', { ...note, scope: 'project' }, copy.id);
    const [m] = store.listMemories();
    expect(m?.projectId).toBe(p.id);
    for (const id of [p.id, copy.id]) expect((await run('memory_read', { ids: [m!.id] }, id)).text).toContain('叫我小林');
  });

  it('超长时报错并说明上限和现在的长度，不截断', () => {
    const { inputSchema } = tool('memory_save');
    const long = inputSchema.safeParse({ ...note, title: '长'.repeat(MEMORY_TITLE_MAX + 1), content: '长'.repeat(MEMORY_CONTENT_MAX + 5) });
    const messages = long.error!.issues.map((i) => i.message).join('\n');
    expect(messages).toContain(`标题最多 ${MEMORY_TITLE_MAX} 个字，现在有 ${MEMORY_TITLE_MAX + 1} 个`);
    expect(messages).toContain(`正文最多 ${MEMORY_CONTENT_MAX} 个字，现在有 ${MEMORY_CONTENT_MAX + 5} 个`);
    expect(inputSchema.safeParse({ ...note, content: '  ' }).success).toBe(false);
    expect(inputSchema.safeParse({ ...note, scope: 'session' }).success).toBe(false);
  });

  it('存满时告诉模型先删或合并', async () => {
    for (let i = 0; i < MEMORY_MAX_PER_SCOPE; i++) await run('memory_save', { ...note, title: `${i}` });
    changed.mockClear();
    expect(await run('memory_save', note)).toMatchObject({ isError: true, text: expect.stringContaining(`${MEMORY_MAX_PER_SCOPE} 条`) as string });
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('memory_delete / memory_read', () => {
  const add = (o: { scope: 'global' | 'project'; projectId?: string; title: string }) => store.saveMemory({ type: 'project', description: '', content: `${o.title}的正文`, source: 'user', ...o });

  it('删除后展示块带着删之前的内容；没有这条时描述不抛错，执行时把原因告诉模型', async () => {
    const m = add({ scope: 'global', title: '甲' });
    const del = tool('memory_delete');
    expect(del.describe({ id: m.id }, {} as ToolDescribeContext).summary).toBe('忘掉「甲」');
    const r = await run('memory_delete', { id: m.id });
    expect(r.display).toEqual([{ type: 'memory_note', action: 'deleted', memoryId: m.id, scope: 'global', memoryType: 'project', title: '甲', content: '甲的正文' }]);
    expect(store.listMemories()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(del.describe({ id: m.id }, {} as ToolDescribeContext).summary).toBe(`忘掉「${m.id}」`);
    const again = await run('memory_delete', { id: m.id });
    expect(again.isError).toBe(true);
    expect(again.text).toContain('可能已经删除');
  });

  it('只碰得到全局的和当前项目的', async () => {
    const a = store.addProject({ name: 'a', path: 'D:/a' });
    const b = store.addProject({ name: 'b', path: 'D:/b' });
    const g = add({ scope: 'global', title: '全局那条' });
    const mine = add({ scope: 'project', projectId: a.id, title: '自己的' });
    const other = add({ scope: 'project', projectId: b.id, title: '别人的' });
    const r = await run('memory_read', { ids: [g.id, mine.id, mine.id, other.id] }, a.id);
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('全局那条的正文');
    expect(r.text.split('自己的的正文')).toHaveLength(2);
    expect(r.text).not.toContain('别人的');
    expect(r.text).toContain(`没有找到这些 id：${other.id}`);
    expect((await run('memory_read', { ids: [other.id] }, a.id)).isError).toBe(true);
    expect((await run('memory_delete', { id: other.id }, a.id)).isError).toBe(true);
    expect((await run('memory_save', { ...note, id: other.id }, a.id)).isError).toBe(true);
    expect(store.getMemory(other.id)).toEqual(other);
  });
});
