import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { newId, type ExecEvent, type PermissionMode, type PermissionRule, type SandboxExecutor } from '@huaye/shared';
import { shellTool, type ToolServices } from '@huaye/tools';
import { BackgroundTasks } from '../background-tasks';
import { backgroundTools } from './background-tools';
import type { HostTool } from './index';

const describeCtx: ToolDescribeContext = { cwd: '/p', projectRoot: '/p', resolvePath: (p) => p };

describe('background tools', () => {
  let bg: BackgroundTasks;
  let tools: Map<string, HostTool>;
  let emit: (ev: ExecEvent) => void;
  let exec: SandboxExecutor;

  const tool = (name: string): HostTool => tools.get(name)!;
  const ctx = (extra: Partial<ToolContext<ToolServices>> = {}) => ({ cwd: '/p', exec, signal: new AbortController().signal, ...extra }) as ToolContext<ToolServices>;
  const run = async (name: string, input: unknown, c = ctx()): Promise<{ text: string; isError: boolean }> => {
    const r = await tool(name).execute(tool(name).inputSchema.parse(input), c);
    return { text: r.content.map((b) => (b.type === 'text' ? b.text : '')).join(''), isError: !!r.isError };
  };
  const action = (name: string, input: unknown) => tool(name).describe(tool(name).inputSchema.parse(input), describeCtx);

  beforeEach(() => {
    const queue: ExecEvent[] = [];
    let wake: (() => void) | null = null;
    emit = (ev) => {
      queue.push(ev);
      wake?.();
    };
    exec = {
      level: 'host-restricted',
      async *run(_command, _opts, signal) {
        signal.addEventListener('abort', () => emit({ type: 'exit', code: null }));
        for (;;) {
          while (!queue.length) await new Promise<void>((r) => (wake = r));
          const ev = queue.shift()!;
          yield ev;
          if (ev.type === 'exit') return;
        }
      },
    };
    bg = new BackgroundTasks();
    tools = new Map(backgroundTools(bg)({ conversationId: 'c', projectRoot: '/p' }).map((t) => [t.name, t]));
  });

  it('is only offered with a project, and refuses to run without an executor', async () => {
    expect(backgroundTools(bg)({ conversationId: 'c', projectRoot: null })).toEqual([]);
    const r = await run('shell_background', { command: 'x' }, ctx({ exec: null }));
    const same = await shellTool.execute({ command: 'x' }, ctx({ exec: null }));
    expect(r).toEqual({ text: (same.content[0] as { text: string }).text, isError: true });
    expect(bg.list('c')).toEqual([]);
  });

  it('validates arguments', () => {
    const bad = (name: string, input: unknown) => expect(tool(name).inputSchema.safeParse(input).success).toBe(false);
    bad('shell_background', { command: '  ' });
    bad('shell_output', {});
    bad('shell_output', { id: 'bg_1', wait_ms: 30_001 });
    bad('shell_output', { id: 'bg_1', wait_ms: -1 });
    bad('shell_kill', { id: '' });
  });

  it('describes the command the same way shell does, so permissions apply equally', () => {
    const input = { command: 'npm run dev', description: '启动服务' };
    const a = action('shell_background', input);
    const plain = shellTool.describe(input, describeCtx);
    expect({ ...a, summary: '', summaryRef: null }).toEqual({ ...plain, summary: '', summaryRef: null });
    expect(a.summary).toBe('启动服务（后台运行）：npm run dev');
    expect(action('shell_background', { command: 'ls' }).summary).toBe('在后台执行 ls');

    const checker = createPermissionChecker();
    const check = (name: string, i: unknown, mode: PermissionMode, rules: PermissionRule[] = []) => checker.check(action(name, i), { mode, projectRoot: '/p', rules }).verdict;
    const deny = { id: newId('rule'), pattern: 'Tool(shell)', effect: 'deny', scope: 'global' } as PermissionRule;
    expect(check('shell_background', input, 'ask')).toBe('ask');
    expect(check('shell_background', input, 'plan')).toBe('deny');
    expect(check('shell_background', input, 'full', [deny])).toBe('deny');
    // 查看和停止自己启动的命令，任何模式都不用批准
    for (const mode of ['plan', 'ask', 'auto', 'full'] as const) {
      expect(check('shell_output', { id: 'bg_1' }, mode)).toBe('allow');
      expect(check('shell_kill', { id: 'bg_1' }, mode)).toBe('allow');
      expect(check('shell_list', {}, mode)).toBe('allow');
    }
  });

  it('returns the id and the first output, and leaves the command running', async () => {
    emit({ type: 'stdout', data: 'ready\n' });
    const r = await run('shell_background', { command: 'npm run dev' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('ID 为 bg_1');
    expect(r.text).toContain('ready\n\n[bg_1 正在运行]');
    expect(bg.list('c')[0]!.status).toBe('running');
    expect((await run('shell_list', {})).text).toBe('- bg_1｜正在运行｜npm run dev');
  });

  it('reports an immediate failure without waiting out the first look', async () => {
    emit({ type: 'stderr', data: 'EADDRINUSE\n' });
    emit({ type: 'exit', code: 1 });
    const r = await run('shell_background', { command: 'x' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('EADDRINUSE');
    expect(r.text).toContain('退出码 1');
  });

  it('stops the command when the call is cancelled before the id is returned', async () => {
    const ctrl = new AbortController();
    const p = run('shell_background', { command: 'x' }, ctx({ signal: ctrl.signal }));
    ctrl.abort();
    await expect(p).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(bg.list('c')[0]!.status).toBe('killed'));
  });

  describe('with a running command', () => {
    beforeEach(() => {
      bg.start({ conversationId: 'c', command: 'x', exec, cwd: '/p' });
    });

    it('shell_output returns early on new output and then only what is new', async () => {
      const began = Date.now();
      const p = run('shell_output', { id: 'bg_1', wait_ms: 30_000 });
      setTimeout(() => emit({ type: 'stdout', data: 'one\n' }), 20);
      expect((await p).text).toBe('one\n\n[bg_1 正在运行]');
      expect(Date.now() - began).toBeLessThan(15_000);
      expect((await run('shell_output', { id: 'bg_1' })).text).toBe('（没有新输出）\n\n[bg_1 正在运行]');
    });

    it('shell_output returns early when the command ends', async () => {
      const p = run('shell_output', { id: 'bg_1', wait_ms: 30_000 });
      emit({ type: 'exit', code: 0 });
      expect((await p).text).toContain('[bg_1 已结束，退出码 0]');
    });

    it('a cancelled shell_output does not consume output', async () => {
      emit({ type: 'stdout', data: 'kept' });
      const ctrl = new AbortController();
      ctrl.abort();
      await expect(run('shell_output', { id: 'bg_1', wait_ms: 1000 }, ctx({ signal: ctrl.signal }))).rejects.toThrow('cancelled');
      expect((await run('shell_output', { id: 'bg_1', wait_ms: 1000 })).text).toContain('kept');
    });

    it('shell_kill stops it, can be repeated, and clears the reminder', async () => {
      expect((await run('shell_kill', { id: 'bg_1' })).text).toContain('[bg_1 已被停止]');
      expect((await run('shell_kill', { id: 'bg_1' })).isError).toBe(false);
      expect(bg.reminderFor('c')).toBeNull();
    });

    it('names the existing ids when the id is unknown', async () => {
      for (const name of ['shell_output', 'shell_kill']) {
        expect(await run(name, { id: 'bg_7' })).toEqual({ text: '没有 ID 为「bg_7」的后台命令。现有：bg_1。', isError: true });
      }
    });
  });
});
