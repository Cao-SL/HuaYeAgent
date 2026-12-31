/**
 * 真实 CLI 冒烟：`pnpm test:live`。需要已安装 Claude CLI，且 .env 中有 ANTHROPIC_*；缺任一项时跳过。
 * CLAUDE_CLI_LIVE_MODEL 可指定与 ANTHROPIC_MODEL 不同的模型。
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { StepInterrupter } from '@huaye/agent-core';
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

/** 只取模型说的话：插话会把用户消息也放进返回的历史，直接搜全文会搜到提示词自己 */
const replyText = (messages: CanonicalMessage[]) => messages.filter((m) => m.role === 'assistant').map(messageText).join('\n');

/** 现场生成纯色 PNG，仓库里不必放二进制文件 */
function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8); // 每通道 8 位、RGB
  // 每行开头的 0 表示该行不做滤波
  const row = Buffer.from([0, ...Array.from({ length: size }, () => rgb).flat()]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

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

  it.concurrent('图片输入：附件引用换成 base64 后模型能看到', async () => {
    const w = await workspace();
    const data = solidPng(64, [255, 0, 0]).toString('base64');
    // 与应用一致：历史里只有引用，发送前才换成内容
    const question: CanonicalMessage = {
      id: 'u-image',
      role: 'user',
      content: [
        { type: 'image', mimeType: 'image/png', source: { kind: 'asset', assetId: 'red' } },
        { type: 'text', text: 'What color is this image? Answer with one English word.' },
      ],
      createdAt: 0,
    };
    const r = await w.run([question], {
      resolveMedia: async (msgs) =>
        msgs.map((m) => ({ ...m, content: m.content.map((b) => (b.type === 'image' && b.source.kind === 'asset' ? { ...b, source: { kind: 'base64' as const, data } } : b)) })),
    });
    expect(r, JSON.stringify(r.error)).toMatchObject({ reason: 'done' });
    expect(replyText(r.messages)).toMatch(/\bred\b/i);
  });

  it.concurrent.each(['low', 'high'] as const)('思考强度 %s 能正常回答', async (effort) => {
    const w = await workspace();
    const r = await w.run([user('What is 17 times 23? Answer with the number only.')], { thinking: { enabled: true, effort } });
    expect(r, JSON.stringify(r.error)).toMatchObject({ reason: 'done' });
    expect(r.error).toBeUndefined();
    expect(replyText(r.messages)).toContain('391');
    // 模型可以不思考，所以不要求一定有；加密的思考块本来就没有正文
    for (const b of r.messages.flatMap((m) => m.content)) if (b.type === 'thinking' && !b.redacted) expect(b.text.trim()).not.toBe('');
  });

  it.concurrent('关闭思考时没有思考内容；用量随事件发出', async () => {
    const w = await workspace();
    const r = await w.run([user('What is 17 times 23? Answer with the number only.')], { thinking: { enabled: false } });
    expect(r, JSON.stringify(r.error)).toMatchObject({ reason: 'done' });
    expect(replyText(r.messages)).toContain('391');
    expect(r.messages.flatMap((m) => m.content).filter((b) => b.type === 'thinking')).toEqual([]);
    expect(w.events.filter((e) => e.type === 'thinking_delta')).toEqual([]);
    const usages = w.events.flatMap((e) => (e.type === 'usage' ? [e.usage] : []));
    expect(usages.length).toBeGreaterThan(0);
    for (const u of usages) {
      expect(u.inputTokens).toBeGreaterThan(0);
      expect(u.outputTokens).toBeGreaterThan(0);
    }
  });

  it.concurrent('立即插话：打断正在执行的命令，按新消息继续', async () => {
    const w = await workspace();
    const interrupter = new StepInterrupter();
    const onInterrupted = vi.fn();
    const steer = user('Change of plan: do not wait and do not run anything. Reply with the single word KIWI.');
    let queue = [steer];
    let fired = false;
    const r = await w.run([user('Run exactly this in the Bash tool, in the foreground, nothing else: echo start > start.txt; sleep 20; echo late > late.txt')], {
      interrupter,
      onInterrupted,
      takeQueued: async () => {
        const out = queue;
        queue = [];
        return out;
      },
      gate: async (c) => {
        // 放行后稍等再打断，让命令真的跑起来；在闸门里直接打断测到的是「等待审批」那种情形
        if (c.name === 'shell' && !fired) {
          fired = true;
          setTimeout(() => interrupter.interrupt(), 3_000);
        }
        return { allow: true };
      },
    });
    expect(r, JSON.stringify(r.error)).toMatchObject({ reason: 'done' });
    expect(onInterrupted).toHaveBeenCalled();
    expect(existsSync(path.join(w.dir, 'start.txt'))).toBe(true);
    const at = r.messages.findIndex((m) => m.id === steer.id);
    expect(at).toBeGreaterThan(0);
    expect(replyText(r.messages.slice(at + 1))).toContain('KIWI');
  });
});
