import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { CliEventMapper } from './event-mapper';
import { parseCliLine } from './protocol';
import { wire } from './testing/wire';

function setup() {
  const events: AgentEvent[] = [];
  const m = new CliEventMapper({ runId: 'r', providerId: 'p', model: 'claude-x', emit: (e) => events.push(e) });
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
});
