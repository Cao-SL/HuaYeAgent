import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { CliEventMapper, STEERED_RESULT, type MapperOptions } from './event-mapper';
import { parseCliLine } from './protocol';
import { wire } from './testing/wire';

function setup(over: Partial<MapperOptions> = {}) {
  const events: AgentEvent[] = [];
  const m = new CliEventMapper({ runId: 'r', providerId: 'p', model: 'claude-x', emit: (e) => events.push(e), ...over });
  const feed = (...list: object[]) => {
    for (const e of list) {
      const ev = parseCliLine(JSON.stringify(e));
      if (ev) m.handle(ev);
    }
  };
  return { m, events, feed, types: () => events.map((e) => (e.type === 'message_end' ? `end:${e.message.role}` : e.type)) };
}

describe('CliEventMapper', () => {
  it('事件顺序与自研循环一致，多个内容块合并成一条消息', () => {
    const t = setup();
    t.feed(
      wire.start('a'),
      wire.text('先'),
      wire.text('看看'),
      wire.block('a', { type: 'text', text: '先看看' }),
      wire.block('a', wire.use('t1', 'Read', { file_path: 'x.ts' })),
      wire.end('tool_use'),
      wire.stop(),
      wire.result('t1', 'body'),
      wire.start('b'),
      wire.text('好了'),
      wire.block('b', { type: 'text', text: '好了' }),
      wire.end('end_turn'),
      wire.stop(),
      wire.done(),
    );
    t.m.finish(false);
    expect(t.types()).toEqual([
      'message_start', 'text_delta', 'text_delta', 'usage', 'end:assistant', 'tool_result', 'end:tool',
      'message_start', 'text_delta', 'usage', 'end:assistant',
    ]);
    expect(t.m.messages[0]).toMatchObject({
      content: [
        { type: 'text', text: '先看看' },
        { type: 'tool_call', id: 't1', name: 'read_file', input: { path: 'x.ts' } },
      ],
      meta: { stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 } },
    });
    expect(t.m.steps).toBe(2);
    expect(t.m.messages[2]?.meta?.stopReason).toBe('end');
  });

  it('乱序返回的结果按调用顺序写进同一条工具消息', () => {
    const t = setup();
    t.feed(
      wire.block('a', wire.use('t1', 'Read', { file_path: 'a' }), wire.use('t2', 'Bash', { command: 'ls', timeout: 5 })),
      wire.result('t2', 'two'),
      wire.result('t1', 'one', true),
    );
    const tool = t.m.messages[1];
    expect(tool?.content).toMatchObject([
      { callId: 't1', name: 'read_file', isError: true },
      { callId: 't2', name: 'shell', content: [{ type: 'text', text: 'two' }] },
    ]);
    expect(t.m.messages[0]?.content[1]).toMatchObject({ input: { command: 'ls', timeout_ms: 5 } });
  });

  it('回复还没收完时到达的工具结果，等回复落库后再处理', () => {
    const t = setup();
    t.feed(
      wire.start('a'),
      wire.block('a', wire.use('t1', 'Glob', { pattern: '*' })),
      wire.result('t1', 'r1'),
      wire.block('a', wire.use('t2', 'Glob', { pattern: 'x' })),
      wire.end('tool_use'),
      wire.stop(),
      wire.result('t2', 'r2'),
    );
    expect(t.m.messages).toHaveLength(2);
    expect(t.m.messages[0]?.content).toHaveLength(2);
    expect(t.m.messages[1]?.content).toHaveLength(2);
  });

  it('端点不支持流式时补发增量', () => {
    const t = setup();
    t.feed(wire.block('a', { type: 'thinking', thinking: '想', signature: 's' }, { type: 'text', text: '答' }), wire.done());
    expect(t.types()).toEqual(['message_start', 'thinking_delta', 'text_delta', 'end:assistant']);
    expect(t.m.messages[0]?.content[0]).toEqual({ type: 'thinking', text: '想', signature: 's' });
  });

  it('子代理内部消息不进入主对话，进度挂在 task 调用上', () => {
    const t = setup();
    t.feed(
      wire.block('a', wire.use('t1', 'Agent', { description: 'd', prompt: 'p' })),
      { ...wire.block('s', { type: 'text', text: '内部' }), parent_tool_use_id: 't1' },
      { type: 'system', subtype: 'task_progress', tool_use_id: 't1', description: 'Reading a.txt' },
      wire.result('t1', [{ type: 'text', text: '结论' }]),
    );
    expect(t.m.messages[0]?.content[0]).toMatchObject({ name: 'task' });
    expect(JSON.stringify(t.m.messages)).not.toContain('内部');
    expect(t.events).toContainEqual({ type: 'tool_progress', runId: 'r', callId: 't1', text: 'Reading a.txt' });
  });

  it('多个 result 以最后一个为准', () => {
    const t = setup();
    t.feed(wire.done({ result: '1' }), wire.block('b', { type: 'text', text: 'x' }), wire.done({ subtype: 'error_max_turns' }));
    expect(t.m.result?.subtype).toBe('error_max_turns');
  });

  it('CLI 自造的报错消息不当作模型回复', () => {
    const t = setup();
    t.feed({ type: 'assistant', message: { id: 'e', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529' }] } });
    t.m.finish(false);
    expect(t.m.messages).toEqual([]);
    expect(t.m.apiError).toBe('API Error: 529');
  });

  it('中断时保留半截正文，去掉只剩标记的末行', () => {
    const t = setup();
    t.feed(wire.start('a'), wire.text('第一点\n- '));
    t.m.finish(true);
    expect(t.m.messages[0]).toMatchObject({ content: [{ type: 'text', text: '第一点' }], meta: { stopReason: 'cancelled' } });
  });

  it('中断时只有半截思考则不留消息', () => {
    const t = setup();
    t.feed(wire.start('a'), wire.think('嗯'));
    t.m.finish(true);
    expect(t.m.messages).toEqual([]);
  });

  it('中断时为没有结果的调用补上错误结果', () => {
    const t = setup();
    t.feed(wire.block('a', wire.use('t1', 'Bash', { command: 'sleep 9' }), wire.use('t2', 'Bash', { command: 'ls' })), wire.result('t2', 'ok'));
    t.m.finish(true);
    expect(t.m.messages[1]?.content).toMatchObject([
      { callId: 't1', isError: true, content: [{ text: '用户中断了操作。' }] },
      { callId: 't2', content: [{ text: 'ok' }] },
    ]);
  });

  it('插话打断输出：保留已输出的部分并标记，新消息接在后面，之后继续接收', () => {
    const t = setup();
    t.feed(wire.start('a'), wire.text('第一点\n- '));
    t.m.interrupting = true;
    // 真实 CLI 被打断时会补齐内容块，但结束原因为 null
    t.feed(wire.block('a', { type: 'text', text: '第一点\n- ' }), { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: 1 } } }, wire.stop());
    t.m.steer([{ id: 'u2', role: 'user', content: [{ type: 'text', text: '换个方向' }], createdAt: 0 }]);
    t.feed(wire.block('b', { type: 'text', text: '好' }), wire.done());
    expect(t.m.messages).toMatchObject([
      { content: [{ text: '第一点' }], meta: { interrupted: true, stopReason: 'cancelled' } },
      { id: 'u2', role: 'user' },
      { content: [{ text: '好' }], meta: { stopReason: 'end' } },
    ]);
    expect(t.m.messages[2]?.meta).not.toHaveProperty('interrupted');
  });

  it('插话打断工具：已完成的结果原样保留，未完成的标为已中断', () => {
    const t = setup();
    t.feed(
      wire.start('a'),
      wire.block('a', wire.use('t1', 'Bash', { command: 'ls' }), wire.use('t2', 'Bash', { command: 'sleep 9' }), wire.use('t3', 'Bash', { command: 'x' })),
      wire.end('tool_use'),
      wire.stop(),
      wire.result('t1', 'ok'),
    );
    t.m.interrupting = true;
    t.feed(wire.result('t2', "The user doesn't want to proceed with this tool use. ...", true));
    t.m.steer([]);
    expect(t.m.messages[0]?.meta).toMatchObject({ stopReason: 'tool_use' });
    expect(t.m.messages[0]?.meta).not.toHaveProperty('interrupted');
    expect(t.m.messages[1]?.content).toMatchObject([
      { callId: 't1', content: [{ text: 'ok' }] },
      { callId: 't2', isError: true, content: [{ text: STEERED_RESULT }] },
      { callId: 't3', isError: true, content: [{ text: STEERED_RESULT }] },
    ]);
  });

  it('关闭思考时，模型仍给出的思考不显示也不保存', () => {
    const t = setup({ hideThinking: true });
    t.feed(wire.start('a'), wire.think('嗯'), wire.block('a', { type: 'thinking', thinking: '嗯', signature: 's' }), wire.block('a', { type: 'redacted_thinking', data: 'x' }), wire.block('a', { type: 'text', text: '答' }), wire.done());
    expect(t.types()).not.toContain('thinking_delta');
    expect(t.m.messages[0]?.content).toEqual([{ type: 'text', text: '答' }]);
  });

  it('用量按每次请求计，缓存单列；各步相加等于 CLI 的总计', () => {
    const t = setup();
    const total = { input_tokens: 30, output_tokens: 12, cache_read_input_tokens: 500, cache_creation_input_tokens: 40 };
    t.feed(
      // message_start 里的输出数只是占位，且同一条回复的多个内容块带着相同的用量，都不能累加
      wire.start('a', { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 40 }),
      wire.block('a', { type: 'text', text: 'x' }),
      wire.block('a', wire.use('t1', 'Read', { file_path: 'a' })),
      wire.end('tool_use', { output_tokens: 5 }),
      wire.stop(),
      wire.result('t1', 'r'),
      wire.start('b', { input_tokens: 20, output_tokens: 1, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 }),
      wire.block('b', { type: 'text', text: 'y' }),
      wire.end('end_turn', { output_tokens: 7 }),
      wire.stop(),
      wire.done({ usage: total }),
    );
    const emitted = t.events.flatMap((e) => (e.type === 'usage' ? [e.usage] : []));
    expect(emitted).toEqual([
      { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 40 },
      { inputTokens: 20, outputTokens: 7, cacheReadTokens: 500, cacheWriteTokens: 0 },
    ]);
    expect(t.m.messages.flatMap((m) => m.meta?.usage ?? [])).toEqual(emitted);
    const sum = (k: keyof (typeof emitted)[number]) => emitted.reduce((n, u) => n + (u[k] ?? 0), 0);
    expect([sum('inputTokens'), sum('outputTokens'), sum('cacheReadTokens'), sum('cacheWriteTokens')]).toEqual([30, 12, 500, 40]);
  });

  it('工具返回的图片转成内部格式', () => {
    const t = setup();
    t.feed(
      wire.block('a', wire.use('t1', 'Read', { file_path: 'a.png' })),
      wire.result('t1', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }]),
    );
    expect(t.m.messages[1]?.content[0]).toMatchObject({
      content: [{ type: 'image', mimeType: 'image/png', source: { kind: 'base64', data: 'AAA' } }],
    });
  });

  it('不认识的事件、坏行、字段类型不符都忽略', () => {
    for (const l of ['', 'warn: x', '{bad', '{"type":"future_event"}', '{"type":"assistant"}', 'null']) expect(parseCliLine(l)).toBeNull();
  });

  it('whenSeen 在消息发出后返回，超时也返回', async () => {
    const t = setup();
    const p = t.m.whenSeen('t1', 60_000);
    t.feed(wire.block('a', wire.use('t1', 'Read', { file_path: 'a' })), wire.done());
    await p;
    await t.m.whenSeen('t1', 60_000);
    await t.m.whenSeen('never', 5);
  });

  it('端点不支持流式：没有结束事件，等不到时先把这条回复发出去，之后的结果仍对得上', async () => {
    const t = setup();
    t.feed(wire.block('a', { type: 'text', text: '问一下' }), wire.block('a', wire.use('t1', 'mcp__huaye__ask_user', { questions: [] })));
    expect(t.types()).not.toContain('end:assistant');
    await t.m.whenSeen('t1', 5);
    expect(t.m.messages[0]).toMatchObject({ role: 'assistant', content: [{ type: 'text' }, { type: 'tool_call', id: 't1', name: 'ask_user' }] });
    t.feed(wire.result('t1', '答'), wire.done());
    t.m.finish(false);
    expect(t.m.messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
    expect(t.m.messages[1]?.content[0]).toMatchObject({ callId: 't1', content: [{ text: '答' }] });
  });

  it('还在逐字接收时不提前落库', async () => {
    const t = setup();
    t.feed(wire.start('a'), wire.block('a', wire.use('t1', 'Read', { file_path: 'a' })));
    await t.m.whenSeen('t1', 5);
    expect(t.m.messages).toEqual([]);
  });
});
