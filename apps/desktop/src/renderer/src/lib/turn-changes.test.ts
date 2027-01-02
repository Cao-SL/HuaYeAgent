import { describe, expect, it } from 'vitest';
import type { AuditEntry, CanonicalMessage } from '@huaye/shared';
import { callsByRun, placeTurnChanges, type TurnChange } from './turn-changes';

const file = { path: '/p/a.ts', relPath: 'a.ts', added: 1, removed: 0, status: 'modified' } as const;
const change = (runId: string, callIds: string[], files: TurnChange['summary']['files'] = [file]): TurnChange => ({
  runId,
  checkpointId: `ck-${runId}`,
  summary: { files, added: files.length, removed: 0 },
  hasLater: false,
  callIds,
});
const user = (id: string): CanonicalMessage => ({ id, role: 'user', createdAt: 0, content: [{ type: 'text', text: 'q' }] });
const reply = (id: string, calls: string[] = [], end = false): CanonicalMessage => ({
  id,
  role: 'assistant',
  createdAt: 0,
  content: calls.map((c) => ({ type: 'tool_call', id: c, name: 'edit_file', input: {} })),
  ...(end ? { meta: { runEnd: { reason: 'done', steps: 1 } } } : {}),
});
const place = (messages: CanonicalMessage[], changes: TurnChange[]) => Object.fromEntries([...placeTurnChanges(messages, changes)].map(([id, c]) => [id, c.runId]));

describe('placeTurnChanges', () => {
  it('显示在发起过这一轮调用的回复的最后一条下', () => {
    const ms = [user('u1'), reply('a1', ['c1']), reply('a2', [], true), user('u2'), reply('b1', ['c2']), reply('b2', [], true)];
    expect(place(ms, [change('r1', ['c1']), change('r2', ['c2'])])).toEqual({ a2: 'r1', b2: 'r2' });
  });

  it('不在当前分支上的、没有实际改动的不显示', () => {
    const ms = [user('u1'), reply('a1', ['c1'], true)];
    expect(place(ms, [change('hidden', ['x'])])).toEqual({});
    expect(place(ms, [change('r1', ['c1'], [])])).toEqual({});
    expect(place(ms, [change('r1', [])])).toEqual({});
  });

  it('中途插话把一轮拆成几段时只显示一次，放在最后一段', () => {
    const ms = [user('u1'), reply('a1', ['c1']), user('steer'), reply('a2', ['c2']), reply('a3', [], true)];
    expect(place(ms, [change('r1', ['c1', 'c2'])])).toEqual({ a3: 'r1' });
  });

  it('钩子让 AI 接着做还是同一轮：放在真正结束的那条，接着做的部分没改文件也一样', () => {
    const hook: CanonicalMessage = { ...user('h'), meta: { hook: { command: 'npm test' } } };
    expect(place([user('u1'), reply('a1', ['c1']), hook, reply('a2', [], true)], [change('r1', ['c1'])])).toEqual({ a2: 'r1' });
    const check: CanonicalMessage = { ...user('k'), meta: { check: { kind: 'citations', urls: [] } } };
    expect(place([user('u1'), reply('a1', ['c1']), check, reply('a2', [], true)], [change('r1', ['c1'])])).toEqual({ a2: 'r1' });
  });
});

it('callsByRun 只收要找的轮次，忽略没有调用 ID 的旧记录', () => {
  const entry = (runId: string, detail: unknown): AuditEntry => ({ id: 0, ts: 0, runId, tool: 't', kind: 'write', summary: '', verdict: 'allow', reason: '', detail });
  const entries = [entry('r1', { callId: 'c1' }), entry('r1', { callId: 'c2' }), entry('r1', undefined), entry('r2', { callId: 'c3' })];
  expect([...callsByRun(entries, new Set(['r1']))]).toEqual([['r1', ['c1', 'c2']]]);
});
