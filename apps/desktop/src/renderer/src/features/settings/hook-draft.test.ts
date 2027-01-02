import { describe, expect, it } from 'vitest';
import { HOOK_COMMAND_MAX, type HookRule, type ProjectRecord } from '@huaye/shared';
import { checkHookDraft, hookExamples, hookName, hookScope, restoreHook, sameHookDraft, toHookDraft, toHookRule } from './hook-draft';

const rule = (patch: Partial<HookRule> = {}): HookRule => ({ id: 'h', enabled: true, event: 'after_tool', match: 'write', command: 'lint', ...patch });
const base = { id: 'h', enabled: true };

describe('钩子表单', () => {
  it('来回转换不变；默认值不写进去', () => {
    for (const r of [rule(), rule({ projectId: 'p', timeoutSec: 5, enabled: false })]) expect(toHookRule(toHookDraft(r), r)).toEqual(r);
    expect(toHookRule({ ...toHookDraft(rule()), timeout: '60' }, base)).not.toHaveProperty('timeoutSec');
    expect(toHookRule({ ...toHookDraft(rule()), timeout: '  ' }, base)).not.toHaveProperty('timeoutSec');
    expect(toHookRule({ ...toHookDraft(rule({ projectId: 'p' })), scope: 'all' }, base)).not.toHaveProperty('projectId');
  });

  it('一轮结束时没有范围；命令去掉首尾空白', () => {
    expect(toHookRule({ ...toHookDraft(rule()), event: 'turn_end', command: '\n npm test \n' }, base)).toEqual(rule({ event: 'turn_end', match: 'any', command: 'npm test' }));
  });

  it('命令必填、不超长；超时是 1 到 600 的整数', () => {
    const check = (patch: Partial<ReturnType<typeof toHookDraft>>) => checkHookDraft({ ...toHookDraft(rule()), ...patch });
    expect(check({})).toEqual({});
    expect(check({ command: ' \n' }).command).toEqual({ kind: 'required' });
    expect(check({ command: 'x'.repeat(HOOK_COMMAND_MAX) })).toEqual({});
    expect(check({ command: 'x'.repeat(HOOK_COMMAND_MAX + 3) }).command).toEqual({ kind: 'over', over: 3 });
    for (const timeout of ['', '1', '600', ' 30 ']) expect(check({ timeout })).toEqual({});
    for (const timeout of ['0', '601', '1.5', '-1', 'abc', '1e2']) expect(check({ timeout }).timeout).toBe(true);
  });

  it('判断有没有改过', () => {
    const d = toHookDraft(rule());
    expect(sameHookDraft(d, { ...d, command: 'lint\n', timeout: '' })).toBe(true);
    expect(sameHookDraft(d, { ...d, timeout: 'abc' })).toBe(false);
    expect(sameHookDraft(d, { ...d, match: 'any' })).toBe(false);
    expect(sameHookDraft({ ...d, event: 'turn_end' }, { ...d, event: 'turn_end', match: 'any' })).toBe(true);
  });
});

describe('钩子列表', () => {
  it('用命令的第一行称呼，太长截断', () => {
    expect(hookName('\n npm test \nmore')).toBe('npm test');
    expect(hookName('x'.repeat(50))).toBe(`${'x'.repeat(40)}…`);
  });

  it('项目还在时用项目名，独立副本用父项目的名字，不在时标出来', () => {
    const projects = [{ id: 'p', name: '花叶' }, { id: 'w', name: 'copy', parentId: 'p' }] as ProjectRecord[];
    expect(hookScope(undefined, projects)).toEqual({ kind: 'all' });
    expect(hookScope('p', projects)).toEqual({ kind: 'project', name: '花叶' });
    expect(hookScope('w', projects)).toEqual({ kind: 'project', name: '花叶' });
    expect(hookScope('gone', projects)).toEqual({ kind: 'removed' });
  });

  it('撤销删除放回原来的位置；已经在了就不重复放', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => rule({ id })) as [HookRule, HookRule, HookRule];
    expect(restoreHook([a, c], b, 1).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(restoreHook([], b, 5).map((r) => r.id)).toEqual(['b']);
    expect(restoreHook([a, b], b, 0).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('例子都能直接保存，变量按 shell 的写法给', () => {
    for (const powershell of [true, false]) {
      const examples = hookExamples(powershell, '不要推送');
      for (const { draft } of examples) expect(checkHookDraft(draft)).toEqual({});
      const text = examples.map((e) => e.draft.command).join('\n');
      expect(text.includes('$env:HUAYE_FILE')).toBe(powershell);
      expect(text.includes('||')).toBe(!powershell);
    }
  });
});
