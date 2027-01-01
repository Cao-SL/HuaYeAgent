import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { CliEventMapper, STEERED_RESULT, type MapperOptions, type CliExtraUsage } from './event-mapper';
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

  describe('没挂在助手消息上的用量（M7-18）', () => {
    const sub = (id: string, usage: object, model = 'm') => ({ type: 'assistant', parent_tool_use_id: 't1', message: { id, model, content: [{ type: 'text', text: '内部' }], usage } });
    const bill = (input: number, output: number, read: number, write: number) => ({ inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: write });
    const collect = () => {
      const extra: CliExtraUsage[] = [];
      return { extra, t: setup({ onExtraUsage: (u) => extra.push(u) }) };
    };
    /** 主对话的一步：数字取自真实 CLI 跑出来的一轮 */
    const mainTurn = [
      wire.start('a', { input_tokens: 2, output_tokens: 17, cache_read_input_tokens: 13840, cache_creation_input_tokens: 947 }),
      wire.block('a', wire.use('t1', 'Agent', { description: 'd', prompt: 'p' })),
      wire.end('tool_use', { output_tokens: 191 }),
      wire.stop(),
    ];
    const mainReply = [
      wire.start('b', { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 14787, cache_creation_input_tokens: 574 }),
      wire.block('b', { type: 'text', text: '结论' }),
      wire.end('end_turn', { output_tokens: 143 }),
      wire.stop(),
    ];
    const subagentSteps = [
      sub('s1', { input_tokens: 2, output_tokens: 16, cache_read_input_tokens: 8972, cache_creation_input_tokens: 729 }),
      // 同一条回复的几个内容块各发一次，带着同一份用量
      sub('s2', { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 9701, cache_creation_input_tokens: 700 }),
      sub('s2', { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 9701, cache_creation_input_tokens: 700 }),
    ];

    it('有 CLI 的账单时：账单减去已记在消息里的，剩下的记给子代理，输出数是准的', () => {
      const { extra, t } = collect();
      t.feed(...mainTurn, ...subagentSteps, wire.result('t1', '结论'), ...mainReply, wire.done({ model_usage_since_last_result: { m: bill(8, 462, 47300, 2950) } }));
      // 主对话两步记了 4 / 334 / 28627 / 1521
      expect(t.m.messages.filter((x) => x.role === 'assistant').map((x) => x.meta?.usage?.outputTokens)).toEqual([191, 143]);
      expect(extra).toEqual([
        // 名字用会话配置的模型名，和主对话的消息归到一起
        { model: 'claude-x', usage: { inputTokens: 4, outputTokens: 128, cacheReadTokens: 18673, cacheWriteTokens: 1429 }, requests: 2, subagent: true },
      ]);
    });

    it('没跑子代理、账单和消息对得上时什么都不报', () => {
      const { extra, t } = collect();
      t.feed(...mainReply, wire.done({ model_usage_since_last_result: { m: bill(2, 143, 14787, 574) } }));
      expect(extra).toEqual([]);
    });

    it('没跑子代理但账单多出来：CLI 自己的附带请求，算主对话的零头；别的模型单列', () => {
      const { extra, t } = collect();
      t.feed(...mainReply, wire.done({ model_usage_since_last_result: { m: bill(2, 143, 14787, 574), 'claude-haiku-5-5': bill(300, 20, 0, 0) } }));
      expect(extra).toEqual([{ model: 'claude-haiku-5-5', usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, requests: 1, subagent: false }]);
    });

    it('每个 result 结一次账，不重复算', () => {
      const { extra, t } = collect();
      // 后台子代理：第一个 result 先到，子代理的消息在它之后，下一轮的 result 才带上
      t.feed(...mainTurn, wire.done({ model_usage_since_last_result: { m: bill(2, 191, 13840, 947) } }));
      expect(extra).toEqual([]);
      t.feed(...subagentSteps, ...mainReply, wire.done({ model_usage_since_last_result: { m: bill(6, 271, 33460, 2003) } }));
      expect(extra).toEqual([{ model: 'claude-x', usage: { inputTokens: 4, outputTokens: 128, cacheReadTokens: 18673, cacheWriteTokens: 1429 }, requests: 2, subagent: true }]);
    });

    it('旧版 CLI 没有账单：按子代理回复里带的记，同一条回复只算一次', () => {
      const { extra, t } = collect();
      t.feed(...mainTurn, ...subagentSteps, wire.result('t1', '结论'), ...mainReply, wire.done());
      expect(extra).toEqual([{ model: 'm', usage: { inputTokens: 4, outputTokens: 19, cacheReadTokens: 18673, cacheWriteTokens: 1429 }, requests: 2, subagent: true }]);
    });

    it('一轮被停掉、等不到 result：子代理已经花掉的照样记', () => {
      const { extra, t } = collect();
      t.feed(...mainTurn, ...subagentSteps);
      t.m.finish(true);
      expect(extra.map((u) => [u.subagent, u.requests, u.usage.cacheReadTokens])).toEqual([[true, 2, 18673]]);
      // 已经结过账，再收尾一次不会重复
      t.m.finish(true);
      expect(extra).toHaveLength(1);
    });

    it('账单格式不认识时当作没有，result 本身照常处理', () => {
      const { extra, t } = collect();
      t.feed(...mainReply, wire.done({ model_usage_since_last_result: 'oops' }));
      expect(extra).toEqual([]);
      expect(t.m.messages).toHaveLength(1);
    });

    it('宿主不要这份用量时不受影响', () => {
      const t = setup();
      t.feed(...mainTurn, ...subagentSteps, wire.done({ model_usage_since_last_result: { m: bill(8, 462, 47300, 2950) } }));
      expect(JSON.stringify(t.m.messages)).not.toContain('内部');
    });
  });
});
