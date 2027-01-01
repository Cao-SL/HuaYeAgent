import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hookTurnEndText } from '@huaye/agent-core';
import { createExecutor, detectShell, HostRestrictedExecutor } from '@huaye/sandbox';
import {
  HOOK_ENV_VALUE_MAX,
  HOOK_MAX_CONTINUES,
  HOOK_OUTPUT_MAX,
  messageText,
  type ActionDescriptor,
  type AgentEvent,
  type ExecEvent,
  type ExecOptions,
  type HookNote,
  type HookRule,
  type SandboxExecutor,
} from '@huaye/shared';
import { createRunHooks, subagentHooks, withExitCode } from './hooks';

/** 假执行器：按命令给出结果；记下每次运行 */
type Outcome = { code?: number | null; out?: string; err?: string; timedOut?: boolean } | Error | ((signal: AbortSignal) => Promise<void>);
function fakeExec(results: Record<string, Outcome>) {
  const runs: Array<{ command: string; opts: ExecOptions }> = [];
  const exec: SandboxExecutor = {
    level: 'host-restricted',
    async *run(command, opts, signal): AsyncGenerator<ExecEvent> {
      runs.push({ command, opts });
      const r = results[command] ?? {};
      if (r instanceof Error) throw r;
      if (typeof r === 'function') {
        await r(signal);
        yield { type: 'exit', code: null, signal: 'SIGKILL' };
        return;
      }
      if (r.out) yield { type: 'stdout', data: r.out };
      if (r.err) yield { type: 'stderr', data: r.err };
      yield { type: 'exit', code: r.timedOut ? null : (r.code ?? 0), ...(r.timedOut ? { timedOut: true } : {}) };
    },
  };
  return { exec, runs, ran: () => runs.map((r) => r.command) };
}

let seq = 0;
const rule = (command: string, o: Partial<HookRule> = {}): HookRule => ({ id: `h${++seq}`, enabled: true, event: 'before_tool', match: 'any', command, ...o });

function setup(rules: HookRule[], results: Record<string, Outcome> = {}, projectId: string | undefined = 'p1') {
  const fake = fakeExec(results);
  const events: AgentEvent[] = [];
  const hooks = createRunHooks({ rules, projectId, cwd: '/work/app', conversationId: 'c1', runId: 'r1', exec: fake.exec, emit: (e) => events.push(e) });
  const notes = (): HookNote[] => events.flatMap((e) => (e.type === 'hook' ? [e.note] : []));
  return { ...fake, hooks, events, notes };
}

const edit: ActionDescriptor = { tool: 'edit_file', kind: 'write', summary: '编辑 a.ts', paths: ['/work/app/a.ts', '/work/app/b.ts'] };
const shell: ActionDescriptor = { tool: 'shell', kind: 'execute', summary: '执行命令：ls', command: 'ls -a', paths: ['/work/app'] };
const call = (action = edit) => ({ callId: 't1', action });
const live = () => new AbortController().signal;

describe('哪些钩子会运行', () => {
  it('没有适用的钩子时两个函数都不给', () => {
    const off = [rule('a', { enabled: false }), rule('b', { projectId: 'other' }), rule('  ')];
    expect(setup([]).hooks).toEqual({});
    expect(setup(off).hooks).toEqual({});
    expect(setup([rule('a'), rule('b', { event: 'turn_end' })], {}, '').hooks).toEqual({});
    expect(Object.keys(setup([rule('a')]).hooks)).toEqual(['tool']);
    expect(Object.keys(setup([rule('a', { event: 'turn_end', projectId: 'p1' })]).hooks)).toEqual(['beforeEnd']);
  });

  it('按范围和时机匹配，按列表顺序运行；应用内部的工具不运行', async () => {
    const s = setup([rule('any'), rule('write', { match: 'write' }), rule('execute', { match: 'execute' }), rule('after', { event: 'after_tool' }), rule('end', { event: 'turn_end', match: 'write' })]);
    await s.hooks.tool!.beforeTool(call(edit), live());
    expect(s.ran()).toEqual(['any', 'write']);
    await s.hooks.tool!.beforeTool(call(shell), live());
    expect(s.ran().slice(2)).toEqual(['any', 'execute']);
    await s.hooks.tool!.beforeTool(call({ tool: 'todo_write', kind: 'meta', summary: '' }), live());
    await s.hooks.tool!.afterTool(call(edit), live());
    await s.hooks.beforeEnd!(live());
    expect(s.ran().slice(4)).toEqual(['after', 'end']);
    expect(s.events).toEqual([]);
  });
});

describe('怎么运行', () => {
  it('命令原样运行，在会话的工作目录，信息只走环境变量', async () => {
    const s = setup([rule('fmt "$HUAYE_FILE"'), rule('x', { timeoutSec: 5 })]);
    await s.hooks.tool!.beforeTool(call(), live());
    expect(s.runs[0]).toEqual({
      command: 'fmt "$HUAYE_FILE"',
      opts: {
        cwd: '/work/app',
        timeoutMs: 60_000,
        network: true,
        maxOutputBytes: expect.any(Number) as number,
        env: {
          HUAYE_HOOK_EVENT: 'before_tool',
          HUAYE_PROJECT_DIR: '/work/app',
          HUAYE_CONVERSATION_ID: 'c1',
          HUAYE_TOOL: 'edit_file',
          HUAYE_TOOL_KIND: 'write',
          HUAYE_FILE: '/work/app/a.ts',
          HUAYE_FILES: '/work/app/a.ts\n/work/app/b.ts',
          HUAYE_COMMAND: '',
        },
      },
    });
    expect(s.runs[1]?.opts.timeoutMs).toBe(5_000);
  });

  it('命令类的调用给命令原文，不把工作目录当成涉及的文件；一轮结束时没有工具的变量', async () => {
    const s = setup([rule('x'), rule('end', { event: 'turn_end' })]);
    await s.hooks.tool!.beforeTool(call(shell), live());
    expect(s.runs[0]?.opts.env).toMatchObject({ HUAYE_COMMAND: 'ls -a', HUAYE_FILE: '', HUAYE_FILES: '' });
    await s.hooks.beforeEnd!(live());
    expect(s.runs[1]?.opts.env).toEqual({ HUAYE_HOOK_EVENT: 'turn_end', HUAYE_PROJECT_DIR: '/work/app', HUAYE_CONVERSATION_ID: 'c1' });
  });

  it('太长的值截断，文件列表不会留下半截路径；NUL 去掉，否则进程起不来', async () => {
    const s = setup([rule('x')]);
    const paths = Array.from({ length: 500 }, (_, i) => `/work/app/src/some/long/directory/file-${i}.ts`);
    await s.hooks.tool!.beforeTool(call({ ...edit, paths }), live());
    const files = s.runs[0]!.opts.env!.HUAYE_FILES!;
    expect(files.length).toBeLessThanOrEqual(HOOK_ENV_VALUE_MAX);
    expect(files.length).toBeGreaterThan(HOOK_ENV_VALUE_MAX - 100);
    expect(files.split('\n').every((f) => paths.includes(f))).toBe(true);
    await s.hooks.tool!.beforeTool(call({ ...shell, command: `a\0b${'x'.repeat(20_000)}` }), live());
    const command = s.runs[1]!.opts.env!.HUAYE_COMMAND!;
    expect(command).toHaveLength(HOOK_ENV_VALUE_MAX);
    expect(command.startsWith('abx')).toBe(true);
  });
});

describe('工具调用前', () => {
  it('退出码 2 拦下，之后的不再运行；输出取标准错误，没有时取标准输出', async () => {
    const s = setup([rule('ok'), rule('no'), rule('later')], { no: { code: 2, out: '输出', err: ' \u001b[31m不许改\u001b[0m\n' } });
    expect(await s.hooks.tool!.beforeTool(call(), live())).toEqual({ block: '不许改' });
    expect(s.ran()).toEqual(['ok', 'no']);
    expect(s.events).toEqual([{ type: 'hook', runId: 'r1', callId: 't1', note: { event: 'before_tool', command: 'no', outcome: 'blocked', detail: '不许改' } }]);
    const o = setup([rule('no')], { no: { code: 2, out: '输出' } });
    expect(await o.hooks.tool!.beforeTool(call(), live())).toEqual({ block: '输出' });
    const silent = setup([rule('no')], { no: { code: 2 } });
    expect(await silent.hooks.tool!.beforeTool(call(), live())).toEqual({ block: '' });
  });

  it('钩子自己出错：不拦，写明原因，后面的照常运行', async () => {
    const s = setup([rule('one'), rule('slow', { timeoutSec: 7 }), rule('gone'), rule('last')], {
      one: { code: 1, err: 'x'.repeat(HOOK_OUTPUT_MAX * 2) },
      slow: { timedOut: true },
      gone: new Error('目录不存在'),
    });
    expect(await s.hooks.tool!.beforeTool(call(), live())).toEqual({});
    expect(s.ran()).toEqual(['one', 'slow', 'gone', 'last']);
    expect(s.notes().map((n) => [n.command, n.outcome])).toEqual([['one', 'failed'], ['slow', 'failed'], ['gone', 'failed']]);
    const [one, slow, gone] = s.notes().map((n) => n.detail);
    expect(one).toMatch(/^退出码 1\nx+/);
    expect(one!.length).toBeLessThan(HOOK_OUTPUT_MAX + 100);
    expect(slow).toContain('7 秒');
    expect(gone).toContain('目录不存在');
  });

  it('运行被打断：不算出错，不发事件，后面的不再运行', async () => {
    const ctrl = new AbortController();
    const s = setup([rule('wait'), rule('later')], {
      wait: (signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve());
          ctrl.abort();
        }),
    });
    expect(await s.hooks.tool!.beforeTool(call(), ctrl.signal)).toEqual({});
    expect(s.ran()).toEqual(['wait']);
    expect(s.events).toEqual([]);
  });
});

describe('工具调用后', () => {
  const after = (command: string) => rule(command, { event: 'after_tool' });

  it('全部运行，只有退出码 2 的算反馈；只有一条时不带命令', async () => {
    const s = setup([after('a'), after('b'), after('c')], { a: { code: 2, err: '格式不对' }, b: { out: '没事' } });
    expect(await s.hooks.tool!.afterTool(call(), live())).toEqual({ feedback: '格式不对' });
    expect(s.ran()).toEqual(['a', 'b', 'c']);
    expect(s.events).toMatchObject([{ callId: 't1', note: { event: 'after_tool', command: 'a', outcome: 'feedback', detail: '格式不对' } }]);
  });

  it('多条有意见时合在一起，每段前面带上命令，总长有上限', async () => {
    const s = setup([after('a'), after('b')], { a: { code: 2, err: 'x'.repeat(9000) }, b: { code: 2 } });
    const { feedback } = await s.hooks.tool!.afterTool(call(), live());
    expect(feedback).toMatch(/^\$ a\nx+[\s\S]*\n\n\$ b\n（没有输出）$/);
    expect(feedback!.length).toBeLessThan(HOOK_OUTPUT_MAX);
    expect(s.notes().map((n) => [n.command, n.outcome])).toEqual([['a', 'feedback'], ['b', 'feedback']]);
  });

  it('中途被打断时，前面已有的意见不交也不提示', async () => {
    const ctrl = new AbortController();
    const s = setup([after('a'), after('b')], { a: { code: 2, err: 'x' }, b: async () => ctrl.abort() });
    expect(await s.hooks.tool!.afterTool(call(), ctrl.signal)).toEqual({});
    expect(s.events).toEqual([]);
  });
});

describe('一轮结束时', () => {
  const end = (command: string) => rule(command, { event: 'turn_end' });

  it('没通过时返回带标记的消息；命令用第一条有意见的', async () => {
    const s = setup([end('lint'), end('test'), end('types')], { test: { code: 2, err: '1 failed' }, types: { code: 2, out: 'TS2322' } });
    const m = await s.hooks.beforeEnd!(live());
    expect(m).toMatchObject({ role: 'user', meta: { hook: { command: 'test' } } });
    expect(messageText(m!)).toBe(hookTurnEndText('$ test\n1 failed\n\n$ types\nTS2322'));
    expect(s.events).toHaveLength(2);
    expect(s.events[0]).toEqual({ type: 'hook', runId: 'r1', note: { event: 'turn_end', command: 'test', outcome: 'feedback', detail: '1 failed' } });
  });

  it('达到上限后不再运行，只提示一次', async () => {
    const s = setup([end('test')], { test: { code: 2, err: '1 failed' } });
    for (let i = 0; i < HOOK_MAX_CONTINUES; i++) expect(await s.hooks.beforeEnd!(live())).not.toBeNull();
    expect(await s.hooks.beforeEnd!(live())).toBeNull();
    expect(await s.hooks.beforeEnd!(live())).toBeNull();
    expect(s.ran()).toHaveLength(HOOK_MAX_CONTINUES);
    expect(s.notes().map((n) => n.outcome)).toEqual([...Array.from({ length: HOOK_MAX_CONTINUES }, () => 'feedback'), 'capped']);
    expect(s.notes().at(-1)?.command).toBe('test');
  });

  it('通过、出错、被打断都不算一次', async () => {
    const results: Record<string, Outcome> = { test: {} };
    const s = setup([end('test')], results);
    const ctrl = new AbortController();
    expect(await s.hooks.beforeEnd!(live())).toBeNull();
    results.test = { code: 1 };
    expect(await s.hooks.beforeEnd!(live())).toBeNull();
    results.test = async () => ctrl.abort();
    expect(await s.hooks.beforeEnd!(ctrl.signal)).toBeNull();
    results.test = { code: 2 };
    for (let i = 0; i < HOOK_MAX_CONTINUES; i++) expect(await s.hooks.beforeEnd!(live())).not.toBeNull();
  });
});

it('子代理的调用不带调用 ID', async () => {
  const s = setup([rule('no')], { no: { code: 2 } });
  await subagentHooks(s.hooks.tool!).beforeTool(call(), live());
  expect(s.events[0]).not.toHaveProperty('callId');
});

describe('PowerShell', () => {
  it('用 PowerShell 执行时在命令后面补一行把退出码带出来；别的 shell 原样运行', async () => {
    const fake = fakeExec({});
    const hooks = createRunHooks({ rules: [rule('fmt # 注释')], projectId: 'p1', cwd: '/w', conversationId: 'c1', runId: 'r1', exec: fake.exec, powershell: true, emit: () => undefined });
    await hooks.tool!.beforeTool(call(), live());
    expect(fake.ran()).toEqual([withExitCode('fmt # 注释')]);
    // 另起一行：命令以注释结尾时，接在同一行会被注释掉
    expect(withExitCode('fmt # 注释').split('\n')).toEqual(['fmt # 注释', 'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }']);
  });

  const powershell = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '';
  it.skipIf(!powershell || !existsSync(powershell))('真实的 PowerShell：外部程序以 2 退出时算「有意见」，不是出错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'huaye-hooks-ps-'));
    try {
      const events: AgentEvent[] = [];
      const hooks = createRunHooks({
        rules: [rule(`node -e "process.stderr.write('no'); process.exit(2)" # 注释`), rule(`node -e "process.exit(0)"`, { event: 'after_tool' }), rule(`node -e "process.exit(3)"`, { event: 'after_tool' })],
        projectId: 'p1',
        cwd: dir,
        conversationId: 'c1',
        runId: 'r1',
        exec: new HostRestrictedExecutor({ allowedRoots: [dir], shell: { kind: 'powershell', path: powershell } }),
        powershell: true,
        emit: (e) => events.push(e),
      });
      expect(await hooks.tool!.beforeTool(call(shell), live())).toEqual({ block: 'no' });
      expect(await hooks.tool!.afterTool(call(shell), live())).toEqual({});
      expect(events.at(-1)).toMatchObject({ note: { outcome: 'failed', detail: '退出码 3' } });
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 60_000);
});

// 这一组不带 powershell 选项：没装 Git Bash 的 Windows 上默认 shell 是 PowerShell，退出码带不出来
describe.skipIf(detectShell().kind === 'powershell')('真实的执行器', () => {
  vi.setConfig({ testTimeout: 30_000 });
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('退出码、输出和环境变量都传得到', async () => {
    dir = await mkdtemp(join(tmpdir(), 'huaye-hooks-'));
    const events: AgentEvent[] = [];
    const hooks = createRunHooks({
      rules: [rule(`node -e "process.exit(0)"`), rule(`node -e "console.error(process.env.HUAYE_TOOL + ':' + process.env.HUAYE_COMMAND); process.exit(2)"`), rule(`node -e "process.exit(3)"`, { event: 'after_tool' })],
      projectId: 'p1',
      cwd: dir,
      conversationId: 'c1',
      runId: 'r1',
      exec: createExecutor('host-restricted', { workspaceRoot: dir }),
      emit: (e) => events.push(e),
    });
    expect(await hooks.tool!.beforeTool(call(shell), live())).toEqual({ block: 'shell:ls -a' });
    expect(await hooks.tool!.afterTool(call(shell), live())).toEqual({});
    expect(events.at(-1)).toMatchObject({ note: { outcome: 'failed', detail: '退出码 3' } });
  });
});
