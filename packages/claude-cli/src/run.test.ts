import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, CanonicalMessage } from '@huaye/shared';
import type { GateHandler } from './gate';
import { runClaudeCli, type ClaudeCliParams } from './run';
import { wire } from './testing/wire';

const FAKE = fileURLToPath(new URL('./testing/fake-cli.mjs', import.meta.url));
const KEY = 'sk-very-secret-key';
// 每个用例都要启动真实的 Node 进程，机器忙时默认的 5 秒不够
vi.setConfig({ testTimeout: 20_000 });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'huaye-cli-'));
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

const user = (id: string, text: string): CanonicalMessage => ({ id, role: 'user', content: [{ type: 'text', text }], createdAt: 0 });

async function run(steps: object[], over: Partial<ClaudeCliParams> = {}, env: Record<string, string> = {}) {
  const scenario = path.join(dir, 'scenario.json');
  const dump = path.join(dir, 'dump.jsonl');
  await writeFile(scenario, JSON.stringify(steps));
  const events: AgentEvent[] = [];
  const result = await runClaudeCli({
    conversationId: 'c',
    command: { path: process.execPath, prefixArgs: [FAKE] },
    endpoint: { baseURL: 'https://gw.test', apiKey: KEY, model: 'claude-x' },
    providerId: 'p',
    cwd: dir,
    configDir: path.join(dir, 'cfg'),
    history: [user('u1', '你好')],
    signal: new AbortController().signal,
    gate: async () => ({ allow: true }),
    emit: (e) => events.push(e),
    baseEnv: { ...process.env, FAKE_CLI_SCENARIO: scenario, FAKE_CLI_DUMP: dump, ...env },
    ...over,
  });
  const calls = (await readFile(dump, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; prompt: string; system: string | null; env: Record<string, string> });
  return { result, events, calls };
}

const say = (text: string) => [{ out: wire.block('a', { type: 'text', text }) }, { out: wire.done() }];
const call = (id: string, tool: string, input: object, extra: object = {}) => [
  { out: wire.start(`m-${id}`) },
  { out: wire.block(`m-${id}`, wire.use(id, tool, input)) },
  { out: wire.end('tool_use') },
  { out: wire.stop() },
  { gate: { tool_name: tool, tool_input: input, tool_use_id: id, ...extra } },
];

describe('runClaudeCli', () => {
  it('跑完一轮：提示词走 stdin、系统提示词走文件、返回可续接的会话', async () => {
    const { result, events, calls } = await run(say('你好！'), { appendSystemPrompt: '项目记忆' });
    expect(result).toMatchObject({ reason: 'done', steps: 1, session: { sessionId: 'sess-1', lastMessageId: result.messages[0]?.id } });
    expect(events[0]).toMatchObject({ type: 'run_start', conversationId: 'c' });
    expect(events.at(-1)).toMatchObject({ type: 'run_end', reason: 'done', steps: 1 });
    expect(calls[0]).toMatchObject({ prompt: '你好', system: '项目记忆' });
    expect(calls[0]?.args.join(' ')).not.toContain(KEY);
    // 令牌和提示词文件用完即删
    expect(await readdir(path.join(dir, 'cfg'))).toEqual(['tmp']);
  });

  it('宿主工具：配置走文件、名称换回内部 ID、产物附到结果上', async () => {
    const { result, calls } = await run([...call('t1', 'mcp__huaye__generate_image', { prompt: '猫' }), ...say('ok')], {
      mcpServers: { huaye: { url: 'http://127.0.0.1:1/mcp', token: 'mcp-token' } },
      decorateResult: (r) => ({ ...r, display: [{ type: 'deck', deckId: 'd1', title: r.name }] }),
    });
    expect(calls[0]?.args.join(' ')).toMatch(/--mcp-config \S*mcp\.json/);
    expect(calls[0]?.args.join(' ')).not.toContain('mcp-token');
    expect(result.messages[0]?.content[0]).toMatchObject({ type: 'tool_call', name: 'generate_image', input: { prompt: '猫' } });
    expect(result.messages[1]?.content[0]).toMatchObject({ name: 'generate_image', display: [{ type: 'deck', title: 'generate_image' }] });
  });

  it('闸门收到内部工具名，助手消息先于询问到达', async () => {
    const order: string[] = [];
    const gate = vi.fn<GateHandler>(async () => {
      order.push('gate');
      return { allow: true };
    });
    const { result } = await run([...call('t1', 'Edit', { file_path: 'a', old_string: 'x', new_string: 'y' }), ...say('ok')], {
      gate,
      emit: (e) => {
        if (e.type === 'message_end') order.push(e.message.role);
      },
    });
    expect(gate.mock.calls[0]?.[0]).toMatchObject({ id: 't1', name: 'edit_file', input: { path: 'a' }, cliName: 'Edit', subagent: false });
    expect(order).toEqual(['assistant', 'gate', 'tool', 'assistant']);
    expect(result.reason).toBe('done');
  });

  it.each<[string, GateHandler, object, RegExp]>([
    ['拒绝', async () => ({ allow: false, reason: '只读模式' }), {}, /只读模式/],
    ['抛错', async () => Promise.reject(new Error('boom')), {}, /权限检查失败：boom/],
    ['令牌错误', async () => ({ allow: true }), { token: 'wrong' }, /HTTP 403/],
    ['请求体不合法', async () => ({ allow: true }), { hook_event_name: 'Other' }, /权限检查失败/],
  ])('闸门%s时工具不执行', async (_n, gate, extra, reason) => {
    const { result } = await run([...call('t1', 'Bash', { command: 'ls' }, extra), ...say('ok')], { gate });
    const r = result.messages[1]?.content[0];
    expect(r).toMatchObject({ type: 'tool_result', isError: true });
    expect(JSON.stringify(r)).toMatch(reason);
  });

  it('续接：带 --resume 且只发新消息', async () => {
    const first = await run(say('一'));
    const history = [user('u1', '你好'), ...first.result.messages, user('u2', '继续')];
    const { calls } = await run(say('二'), { history, session: first.result.session });
    expect(calls[1]?.args.join(' ')).toContain('--resume sess-1');
    expect(calls[1]?.prompt).toBe('继续');
  });

  it('会话文件丢失：自动带历史新开，不把错误抛给用户', async () => {
    const first = await run(say('第一次回答'));
    const history = [user('u1', '你好'), ...first.result.messages, user('u2', '继续')];
    const { result, events, calls } = await run(say('二'), { history, session: first.result.session }, { FAKE_CLI_MISSING_SESSION: '1' });
    expect(result.reason).toBe('done');
    expect(calls.at(-1)?.args).not.toContain('--resume');
    expect(calls.at(-1)?.prompt).toContain('第一次回答');
    expect(events.filter((e) => e.type === 'run_start' || e.type === 'run_end')).toHaveLength(2);
  });

  it('停止：结束进程，保留半截正文，下一轮重建会话', async () => {
    const ctrl = new AbortController();
    const started = Date.now();
    const { result, events } = await run([{ out: wire.start('a') }, { out: wire.text('写到一半') }, { sleep: 60_000 }], {
      signal: ctrl.signal,
      emit: (e) => {
        if (e.type === 'text_delta') ctrl.abort();
      },
    });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result).toMatchObject({ reason: 'cancelled', session: null });
    expect(result.messages[0]?.content).toEqual([{ type: 'text', text: '写到一半' }]);
    expect(events).toEqual([]);
  });

  it('停止时收起还没回答的审批', async () => {
    const ctrl = new AbortController();
    let aborted = false;
    const { result } = await run(call('t1', 'Bash', { command: 'ls' }), {
      signal: ctrl.signal,
      gate: (_c, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ allow: true });
          });
          ctrl.abort();
        }),
    });
    expect(result.reason).toBe('cancelled');
    expect(aborted).toBe(true);
  });

  it('开始前已取消则不启动进程', async () => {
    const { result, calls } = await run(say('x'), { signal: AbortSignal.abort() });
    expect(result.reason).toBe('cancelled');
    expect(calls).toEqual([]);
  });

  it('鉴权失败立即结束，不等重试', async () => {
    const started = Date.now();
    const { result } = await run([{ out: { type: 'system', subtype: 'api_retry', error_status: 401 } }, { sleep: 60_000 }]);
    expect(result).toMatchObject({ reason: 'error', error: expect.stringContaining('401') });
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it.each<[string, object[], string, RegExp]>([
    ['达到步数上限', [{ out: wire.done({ subtype: 'error_max_turns', is_error: true }) }], 'max_steps', /最大步数/],
    ['接口报错', [{ out: wire.done({ is_error: true, result: `bad key ${KEY}` }) }], 'error', /bad key \*\*\*/],
    ['还没输出就崩溃', [{ stderr: `panic ${KEY}` }, { exit: 3 }], 'error', /退出码 3.*panic \*\*\*/],
    ['中途崩溃', [{ out: wire.block('a', { type: 'text', text: '半' }) }, { exit: 3 }], 'incomplete', /退出码 3/],
  ])('%s', async (_n, steps, reason, error) => {
    const { result, events } = await run(steps);
    expect(result.reason).toBe(reason);
    expect(result.error).toMatch(error);
    expect(JSON.stringify([result, events])).not.toContain(KEY);
  });

  it('CLI 不存在时返回错误而不是抛异常', async () => {
    const { result } = await run([], { command: { path: path.join(dir, 'nope') } });
    expect(result).toMatchObject({ reason: 'error', error: expect.stringContaining('无法启动 Claude CLI') });
  });

  it('多字节字符跨数据块、最后一行没有换行符', async () => {
    const { result } = await run([{ out: wire.block('a', { type: 'text', text: '中文😀'.repeat(20_000) }) }, { raw: JSON.stringify(wire.done()) }]);
    expect(result.reason).toBe('done');
    expect(result.messages[0]?.content[0]).toMatchObject({ text: '中文😀'.repeat(20_000) });
  });
});
