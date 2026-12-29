import { describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import type { Tool, ToolContext } from '@huaye/agent-core';
import { appendTurnNote, autoVerifyReminder, autoVerifyTurnNote, createAutoVerify } from './auto-verify';

const running = { name: 'web', status: 'running' as const, url: 'http://localhost:3000' };
const stopped = { name: 'api', status: 'stopped' as const };

describe('autoVerifyReminder', () => {
  it('改过文件、开关开着、有服务器在运行时才提醒', () => {
    const base = { wroteFiles: true, enabled: true, servers: [running, stopped] };
    const text = autoVerifyReminder(base)!;
    expect(text).toContain('web（http://localhost:3000）');
    expect(text).not.toContain('api');
    expect(autoVerifyReminder({ ...base, wroteFiles: false })).toBeNull();
    expect(autoVerifyReminder({ ...base, enabled: false })).toBeNull();
    expect(autoVerifyReminder({ ...base, servers: [stopped] })).toBeNull();
  });
  it('工具名按引擎换成模型看到的写法', () => {
    expect(autoVerifyReminder({ wroteFiles: true, enabled: true, servers: [running], toolName: (x) => `mcp__huaye__${x}` })).toContain('mcp__huaye__browser_screenshot');
  });
});

it('CLI：写在本轮用户消息末尾，不改原来的消息', () => {
  const history = [{ id: 'm', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 0 }] as CanonicalMessage[];
  const note = autoVerifyTurnNote({ enabled: true, servers: [running] });
  const out = appendTurnNote(history, note);
  expect(out[0]!.content).toHaveLength(2);
  expect(history[0]!.content).toHaveLength(1);
  expect(appendTurnNote(history, null)).toBe(history);
});

describe('createAutoVerify', () => {
  const tool = (name: string, isError = false) => ({ name, execute: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }], isError })) }) as unknown as Tool<unknown, unknown>;
  const run = async (t: Tool<unknown, unknown>) => (await t.execute({}, {} as ToolContext)).content.length;

  it('每轮只在第一次改成功之后提醒一次', async () => {
    const wrap = createAutoVerify(() => ({ enabled: true, servers: [running] }));
    expect(await run(wrap(tool('edit_file', true)))).toBe(1);
    expect(await run(wrap(tool('edit_file')))).toBe(2);
    expect(await run(wrap(tool('write_file')))).toBe(1);
  });
  it.each(['write_file', 'edit_file', 'multi_edit', 'notebook_edit', 'apply_patch'])('%s 算改文件', async (name) => {
    expect(await run(createAutoVerify(() => ({ enabled: true, servers: [running] }))(tool(name)))).toBe(2);
  });
  it('不包其他工具；没有服务器时不提醒，之后启动了再提醒', async () => {
    let servers: (typeof running)[] = [];
    const wrap = createAutoVerify(() => ({ enabled: true, servers }));
    const read = tool('read_file');
    expect(wrap(read)).toBe(read);
    expect(await run(wrap(tool('write_file')))).toBe(1);
    servers = [running];
    expect(await run(wrap(tool('write_file')))).toBe(2);
  });
});
