/**
 * 真实 CLI 冒烟：`pnpm test:live`。需要已安装 Claude CLI，且 .env 中有 ANTHROPIC_*；缺任一项时跳过。
 * CLAUDE_CLI_LIVE_MODEL 可指定与 ANTHROPIC_MODEL 不同的模型。
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { messageText, type AgentEvent, type CanonicalMessage } from '@huaye/shared';
import { detectClaudeCli } from './locate';
import type { GateCall } from './gate';
import { runClaudeCli, type ClaudeCliParams } from './run';

const env = process.env;
const apiKey = env['ANTHROPIC_API_KEY'];
const model = env['CLAUDE_CLI_LIVE_MODEL'] ?? env['ANTHROPIC_MODEL'] ?? 'claude-haiku-4-5';
const cli = await detectClaudeCli();
const dirs: string[] = [];
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 }))));

const user = (text: string): CanonicalMessage => ({ id: `u-${text}`, role: 'user', content: [{ type: 'text', text }], createdAt: 0 });

async function workspace() {
  const dir = await mkdtemp(path.join(tmpdir(), 'huaye-cli-live-'));
  dirs.push(dir);
  await writeFile(path.join(dir, 'add.js'), 'module.exports = (a, b) => a - b;\n');
  const calls: GateCall[] = [];
  const events: AgentEvent[] = [];
  const run = (history: CanonicalMessage[], over: Partial<ClaudeCliParams> = {}) => {
    if (!cli.ok) throw new Error('CLI 不可用');
    return runClaudeCli({
      conversationId: 'c',
      command: cli.command,
      endpoint: { apiKey: apiKey ?? '', model, ...(env['ANTHROPIC_BASE_URL'] ? { baseURL: env['ANTHROPIC_BASE_URL'] } : {}) },
      providerId: 'p',
      cwd: dir,
      configDir: `${dir}-cfg`,
      history,
      maxTurns: 15,
      signal: new AbortController().signal,
      gate: async (c) => {
        calls.push(c);
        return { allow: true };
      },
      emit: (e) => events.push(e),
      ...over,
    });
  };
  dirs.push(`${dir}-cfg`);
  return { dir, calls, events, run };
}

describe.skipIf(!apiKey || !cli.ok)(`live: Claude CLI (${model})`, () => {
  it.concurrent('读 → 改 → 运行 → 汇报，并能续接', async () => {
    const w = await workspace();
    const h = [user('add.js should add two numbers but has a bug. Read it, fix it with Edit, run node to check add(2,3) prints 5, then report in one sentence. Remember the code word PINEAPPLE.')];
    const first = await w.run(h);
    expect(first, JSON.stringify(first.error)).toMatchObject({ reason: 'done' });
    expect(await readFile(path.join(w.dir, 'add.js'), 'utf8')).toContain('a + b');
    expect(w.calls.map((c) => c.name)).toEqual(expect.arrayContaining(['read_file', 'edit_file', 'shell']));
    // 每条带工具调用的助手消息后面紧跟结果齐全的工具消息，换回自研引擎时历史才合法
    first.messages.forEach((m, i) => {
      const ids = m.content.flatMap((b) => (b.type === 'tool_call' ? [b.id] : []));
      if (ids.length) expect(first.messages[i + 1]?.content.map((b) => (b.type === 'tool_result' ? b.callId : ''))).toEqual(ids);
    });
    const second = await w.run([...h, ...first.messages, user('What was the code word? Answer with that word only.')], { session: first.session });
    expect(second.session?.sessionId).toBe(first.session?.sessionId);
    expect(second.messages.map(messageText).join()).toContain('PINEAPPLE');
  });

  it.concurrent('没有会话时从历史重建上下文', async () => {
    const w = await workspace();
    const reply: CanonicalMessage = { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Noted: the code word is MANGO.' }], createdAt: 0 };
    const r = await w.run([user('Remember a code word.'), reply, user('What was the code word? Answer with that word only.')]);
    expect(r.messages.map(messageText).join()).toContain('MANGO');
  });

  it.concurrent('闸门拒绝后工具不执行', async () => {
    const w = await workspace();
    const r = await w.run([user('Run this exact shell command once: echo hi > out.txt . If it is blocked, stop and say BLOCKED.')], {
      gate: async () => ({ allow: false, reason: '用户拒绝了此操作' }),
    });
    expect(r.reason).toBe('done');
    expect(existsSync(path.join(w.dir, 'out.txt'))).toBe(false);
    expect(JSON.stringify(r.messages)).toContain('用户拒绝了此操作');
  });

  it.concurrent('命令读不到 API key；停止后命令不再继续', async () => {
    const w = await workspace();
    const ctrl = new AbortController();
    const r = await w.run([user('Run exactly this in the Bash tool, nothing else: env > env.txt; sleep 10; echo late > late.txt')], {
      signal: ctrl.signal,
      gate: async (c) => {
        if (c.name === 'shell') setTimeout(() => ctrl.abort(), 4_000);
        return { allow: true };
      },
    });
    expect(r).toMatchObject({ reason: 'cancelled', session: null });
    const dumped = await readFile(path.join(w.dir, 'env.txt'), 'utf8');
    expect(dumped).toContain('PATH=');
    expect(dumped.includes(apiKey ?? '')).toBe(false);
    await new Promise((done) => setTimeout(done, 9_000));
    expect(existsSync(path.join(w.dir, 'late.txt'))).toBe(false);
  });
});
