import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StepInterrupter } from '@huaye/agent-core';
import type { AgentEvent, CanonicalMessage } from '@huaye/shared';
import { STEERED_RESULT } from './event-mapper';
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
  const calls = (await readFile(dump, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; prompt: string; content: object[]; settings: Record<string, unknown>; system: string | null; env: Record<string, string> });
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

describe('附件与思考强度', () => {
  const image = (assetId: string) => ({ type: 'image' as const, mimeType: 'image/jpg', source: { kind: 'asset' as const, assetId } });
  const pdf = { type: 'file' as const, mimeType: 'application/pdf', name: 'a.pdf', source: { kind: 'asset' as const, assetId: 'pdf' } };
  const zip = { type: 'file' as const, mimeType: 'application/zip', name: 'c.zip', source: { kind: 'asset' as const, assetId: 'zip' } };
  const resolveMedia = async (msgs: CanonicalMessage[]): Promise<CanonicalMessage[]> =>
    msgs.map((m) => ({
      ...m,
      content: m.content.map((b) => ((b.type === 'image' || b.type === 'file') && b.source.kind === 'asset' ? { ...b, source: { kind: 'base64', data: `data-${b.source.assetId}` } } : b)),
    }));

  it('图片和 PDF 以内容块发送，文字合在一起；传不了的格式换成说明', async () => {
    const { calls } = await run(say('ok'), {
      resolveMedia,
      history: [{ id: 'u', role: 'user', createdAt: 0, content: [image('1'), pdf, zip, { type: 'text', text: '看看' }, { type: 'text', text: '提醒' }] }],
    });
    expect(calls[0]?.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'data-1' } },
      { type: 'document', title: 'a.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'data-pdf' } },
      { type: 'text', text: '[附件 c.zip（application/zip）的类型不支持，已省略]看看提醒' },
    ]);
  });

  it('续接时不重发历史附件；重建时按编号附在记录之后', async () => {
    const u1: CanonicalMessage = { id: 'u1', role: 'user', createdAt: 0, content: [image('1'), { type: 'text', text: '看图' }] };
    const first = await run(say('是猫'), { history: [u1], resolveMedia });
    const history = [u1, ...first.result.messages, user('u2', '再看看')];
    await run(say('二'), { history, session: first.result.session, resolveMedia });
    const { calls } = await run(say('三'), { history, session: null, resolveMedia });
    expect(calls[1]?.content).toEqual([{ type: 'text', text: '再看看' }]);
    expect(calls[2]?.content).toMatchObject([
      { type: 'text', text: expect.stringMatching(/看图\n\[附件 1（图片）\][\s\S]*是猫[\s\S]*附件 1（图片）：$/) as string },
      { type: 'image', source: { data: 'data-1' } },
      { type: 'text', text: expect.stringMatching(/再看看$/) as string },
    ]);
  });

  it('思考强度传给 CLI；关闭时不传档位且丢弃思考内容', async () => {
    const on = await run(say('x'), { thinking: { enabled: true, effort: 'high' } });
    expect(on.calls[0]?.args.join(' ')).toContain('--effort high');
    expect(on.calls[0]?.env.MAX_THINKING_TOKENS).toBe('24576');
    expect(on.calls[0]?.settings.showThinkingSummaries).toBe(true);
    const off = await run([{ out: wire.block('a', { type: 'thinking', thinking: '嗯', signature: 's' }, { type: 'text', text: '答' }) }, { out: wire.done() }], { thinking: { enabled: false, effort: 'high' } });
    expect(off.calls[1]?.args).not.toContain('--effort');
    expect(off.calls[1]?.env.MAX_THINKING_TOKENS).toBe('0');
    expect(off.result.messages[0]?.content).toEqual([{ type: 'text', text: '答' }]);
    expect(JSON.stringify(off.events)).not.toContain('嗯');
  });
});

describe('立即插话', () => {
  /** 在 when 指定的事件到达时插话 */
  async function steer(steps: object[], when: (e: AgentEvent) => boolean, over: Partial<ClaudeCliParams> = {}, env: Record<string, string> = {}) {
    const interrupter = new StepInterrupter();
    let queue = [user('q1', '换个方向')];
    let fired = false;
    const events: AgentEvent[] = [];
    const interrupted = vi.fn();
    const r = await run(
      steps,
      {
        interrupter,
        takeQueued: async () => {
          const out = fired ? queue : [];
          if (fired) queue = [];
          return out;
        },
        onInterrupted: interrupted,
        emit: (e) => {
          events.push(e);
          if (when(e) && !fired) {
            fired = true;
            interrupter.interrupt();
          }
        },
        ...over,
      },
      env,
    );
    return { ...r, events, interrupted, order: r.result.messages.map((m) => m.role) };
  }
  const streaming = [{ out: wire.start('a') }, { out: wire.text('写到一半') }, { sleep: 60_000 }, { turn: true }];

  it('打断输出：同一进程、同一会话里接着处理，不留下残缺状态', async () => {
    const started = Date.now();
    const { result, events, calls, interrupted } = await steer([...streaming, ...say('好的')], (e) => e.type === 'text_delta');
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result).toMatchObject({ reason: 'done', session: { sessionId: 'sess-1', lastMessageId: result.messages[2]?.id } });
    expect(result.messages).toMatchObject([
      { role: 'assistant', content: [{ text: '写到一半' }], meta: { interrupted: true } },
      { id: 'q1', role: 'user' },
      { role: 'assistant', content: [{ text: '好的' }] },
    ]);
    expect(calls.map((c) => c.prompt)).toEqual(['你好', '换个方向']);
    expect(events.filter((e) => e.type === 'run_start' || e.type === 'run_end')).toHaveLength(2);
    expect(interrupted).toHaveBeenCalledTimes(1);
  });

  it('打断工具：已完成的结果不丢，未完成的标为已中断', async () => {
    const steps = [
      { out: wire.start('a') },
      { out: wire.block('a', wire.use('t1', 'Bash', { command: 'ls' }), wire.use('t2', 'Bash', { command: 'sleep 60' })) },
      { out: wire.end('tool_use') },
      { out: wire.stop() },
      { out: wire.result('t1', '文件列表') },
      { sleep: 60_000 },
      { turn: true },
      ...say('好的'),
    ];
    const { result, order } = await steer(steps, (e) => e.type === 'tool_result');
    expect(order).toEqual(['assistant', 'tool', 'user', 'assistant']);
    expect(result.messages[1]?.content).toMatchObject([
      { callId: 't1', content: [{ text: '文件列表' }] },
      { callId: 't2', isError: true, content: [{ text: STEERED_RESULT }] },
    ]);
  });

  it('打断等待中的审批：收起询问，运行继续', async () => {
    const interrupter = new StepInterrupter();
    let aborted = false;
    const { result } = await run([...call('t1', 'Bash', { command: 'npm publish' }), { turn: true }, ...say('好的')], {
      interrupter,
      takeQueued: async () => [user('q1', '先别发布')],
      gate: (_c, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ allow: false, reason: '' });
          });
          interrupter.interrupt();
        }),
    });
    expect(result.reason).toBe('done');
    expect(aborted).toBe(true);
    expect(result.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
  });

  it('CLI 不响应打断：结束进程，带着已完成的内容和新消息重开', async () => {
    const ctrl = new AbortController();
    let deltas = 0;
    const stopLater = (e: AgentEvent) => {
      if (e.type !== 'text_delta') return false;
      if (++deltas === 2) ctrl.abort();
      return true;
    };
    const { result, calls, order } = await steer(streaming, stopLater, { signal: ctrl.signal }, { FAKE_CLI_IGNORE_INTERRUPT: '1' });
    // 重开的进程执行同一份脚本，会再次停在一半；这里只看它收到了什么
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[1]?.args).not.toContain('--resume');
    expect(calls[1]?.prompt).toMatch(/写到一半[\s\S]*换个方向$/);
    expect(order.slice(0, 2)).toEqual(['assistant', 'user']);
    expect(result.reason).toBe('cancelled');
  });

  it('开始之前就插话：原消息不丢，两条都交给 CLI', async () => {
    const interrupter = new StepInterrupter();
    interrupter.interrupt();
    const { result, calls } = await run([{ sleep: 60_000 }, { turn: true }, ...say('好的')], { interrupter, takeQueued: async () => [user('q1', '补充')] });
    expect(calls.map((c) => c.prompt)).toEqual(['你好', '补充']);
    expect(result.reason).toBe('done');
  });

  it('打断前队列已被撤回：让 CLI 接着做，不留下多余的消息', async () => {
    const { calls, order } = await steer([...streaming, ...say('继续')], (e) => e.type === 'text_delta', { takeQueued: async () => [] });
    expect(calls[1]?.prompt).toContain('请从中断处继续');
    expect(order).toEqual(['assistant', 'assistant']);
  });

  it('后台子代理运行期间（一轮已答完）也能插话', async () => {
    const tasks = (...list: object[]) => ({ out: { type: 'system', subtype: 'background_tasks_changed', tasks: list } });
    const steps = [tasks({ task_type: 'local_agent' }), { out: wire.block('a', { type: 'text', text: '已派出' }) }, { out: wire.done() }, { turn: true }, tasks(), ...say('好的')];
    const interrupter = new StepInterrupter();
    const { result, calls } = await run(steps, {
      interrupter,
      takeQueued: async () => [user('q1', '别等了')],
      emit: (e) => {
        if (e.type === 'message_end' && JSON.stringify(e.message).includes('已派出')) setTimeout(() => interrupter.interrupt(), 300);
      },
    });
    expect(result.reason).toBe('done');
    expect(calls.map((c) => c.prompt)).toEqual(['你好', '别等了']);
  });

  it('打断途中停止：取走的消息仍保存，进程结束', async () => {
    const ctrl = new AbortController();
    const { result, order } = await steer([...streaming, { sleep: 60_000 }], (e) => e.type === 'text_delta', {
      signal: ctrl.signal,
      takeQueued: async () => {
        ctrl.abort();
        await new Promise((r) => setTimeout(r, 300));
        return [user('q1', '换个方向')];
      },
    });
    expect(result).toMatchObject({ reason: 'cancelled', session: null });
    expect(order).toEqual(['assistant', 'user']);
  });
});
