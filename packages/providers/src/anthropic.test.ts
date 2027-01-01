import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@huaye/shared';
import { createProvider } from './factory';
import { toAnthropicMessages } from './anthropic';
import { collect, config, FAST_RETRY, fakeFetch, json, msg, sse, textOf, toolCalls, type SseEvent } from './testing/fake-fetch';

const signal = (): AbortSignal => new AbortController().signal;

function ev(type: string, data: Record<string, unknown>): SseEvent {
  return { event: type, data: { type, ...data } };
}
function start(usage: Record<string, unknown> = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }): SseEvent {
  return ev('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage },
  });
}
function end(stop: string, usage: Record<string, unknown> = { output_tokens: 12 }): SseEvent[] {
  return [ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage }), ev('message_stop', {})];
}

function setup(...responses: Parameters<typeof fakeFetch>) {
  const ff = fakeFetch(...responses);
  const provider = createProvider(config('anthropic', { extraHeaders: { 'X-Trace': '1' } }), { fetch: ff.fetch, retry: FAST_RETRY });
  return { ...ff, provider };
}

const basic: ChatRequest = { model: 'claude-opus-5-5', system: '系统提示', messages: [msg('user', '你好')], temperature: 0.7 };

describe('Anthropic 适配器', () => {
  it('纯文本流 + usage（含缓存读写）+ 请求体 cache_control / 无 temperature', async () => {
    const { provider, requests } = setup(
      sse([
        start({ input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 30 }),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '你好' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '呀' } }),
        ev('content_block_stop', { index: 0 }),
        ...end('end_turn', { output_tokens: 7 }),
      ]),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('你好呀');
    expect(events.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 900, cacheWriteTokens: 30 } });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' });

    const req = requests[0]!;
    expect(req.url).toBe('https://api.anthropic.com/v1/messages');
    expect(req.headers.get('authorization')).toBe('Bearer test-key');
    expect(req.headers.get('x-api-key')).toBeNull();
    expect(req.headers.get('x-trace')).toBe('1');
    expect(req.body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 32_000,
      stream: true,
      system: [{ type: 'text', text: '系统提示', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: '你好', cache_control: { type: 'ephemeral' } }] }],
    });
  });

  it('工具调用流：input_json_delta 分片拼接', async () => {
    const { provider, requests } = setup(
      sse([
        start(),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '我查一下。' } }),
        ev('content_block_stop', { index: 0 }),
        ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'grep', input: {} } }),
        ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '' } }),
        ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"pattern": "fo' } }),
        ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: 'o"}' } }),
        ev('content_block_stop', { index: 1 }),
        ev('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_2', name: 'now', input: {} } }),
        ev('content_block_stop', { index: 2 }),
        ...end('tool_use'),
      ]),
    );
    const events = await collect(
      provider.stream({ ...basic, tools: [{ name: 'grep', description: 'search', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } } } }] }, signal()),
    );
    expect(toolCalls(events)).toEqual([
      { id: 'toolu_1', name: 'grep', args: '{"pattern": "foo"}', ended: true },
      { id: 'toolu_2', name: 'now', args: '{}', ended: true },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
    expect((requests[0]!.body as { tools: unknown }).tools).toEqual([
      { name: 'grep', description: 'search', input_schema: { type: 'object', properties: { pattern: { type: 'string' } } } },
    ]);
  });

  it('思考流：thinking_delta / signature / redacted_thinking；adaptive 模型请求参数', async () => {
    const { provider, requests } = setup(
      sse([
        start(),
        ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '让我想想' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'SIG123' } }),
        ev('content_block_stop', { index: 0 }),
        ev('content_block_start', { index: 1, content_block: { type: 'redacted_thinking', data: 'ENCRYPTED' } }),
        ev('content_block_stop', { index: 1 }),
        ev('content_block_start', { index: 2, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 2, delta: { type: 'text_delta', text: '结论' } }),
        ev('content_block_stop', { index: 2 }),
        ...end('end_turn'),
      ]),
    );
    const events = await collect(provider.stream({ ...basic, thinking: { enabled: true, budgetTokens: 4000 } }, signal()));
    expect(events.slice(0, 4)).toEqual([
      { type: 'thinking_delta', text: '让我想想' },
      { type: 'thinking_signature', signature: 'SIG123' },
      { type: 'redacted_thinking', data: 'ENCRYPTED' },
      { type: 'text_delta', text: '结论' },
    ]);
    const body = requests[0]!.body as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
    expect(body).not.toHaveProperty('temperature');
  });

  describe('回传的思考块和当前对话对不上', () => {
    const ok = sse([
      start(),
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }),
      ev('content_block_stop', { index: 0 }),
      ...end('end_turn'),
    ]);
    const rejected = json(
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message:
            'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. The `system` prompt differs from the one this block was created with.',
        },
      },
      400,
    );
    const history = [
      msg('user', '第一问'),
      msg('assistant', [{ type: 'thinking', text: '推理', signature: 'S1' }, { type: 'text', text: '第一答' }], { model: 'claude-opus-5-5' }),
      msg('user', '第二问'),
    ];
    const thinkingBlocks = (body: unknown): number =>
      (body as { messages: Array<{ content: Array<{ type: string }> }> }).messages.flatMap((m) => m.content).filter((b) => b.type.includes('thinking')).length;

    it('官方端点：让接口丢掉失效的思考块，beta 头追加在用户自己配的后面', async () => {
      const ff = fakeFetch(ok);
      const provider = createProvider(config('anthropic', { extraHeaders: { 'Anthropic-Beta': 'context-1m-2025-08-07' } }), { fetch: ff.fetch, retry: FAST_RETRY });
      await collect(provider.stream({ ...basic, messages: history, thinking: { enabled: true } }, signal()));
      const req = ff.requests[0]!;
      expect((req.body as { thinking: unknown }).thinking).toMatchObject({ block_binding: { prefix_mismatch_behavior: 'drop_block' } });
      expect(req.headers.get('anthropic-beta')).toBe('context-1m-2025-08-07,thinking-binding-controls-2026-08-01');
      expect(thinkingBlocks(req.body)).toBe(1);
    });

    it('没开思考、或不是 Claude 模型：不带 block_binding，也不带 beta 头', async () => {
      const a = setup(ok);
      await collect(a.provider.stream({ ...basic, messages: history }, signal()));
      expect(a.requests[0]!.body).not.toHaveProperty('thinking');
      expect(a.requests[0]!.headers.get('anthropic-beta')).toBeNull();

      const b = setup(ok);
      await collect(b.provider.stream({ ...basic, model: 'glm-4.6', messages: history, thinking: { enabled: true } }, signal()));
      expect((b.requests[0]!.body as { thinking: unknown }).thinking).not.toHaveProperty('block_binding');
      expect(b.requests[0]!.headers.get('anthropic-beta')).toBeNull();
    });

    it('中转端点：不带 block_binding；被拒后去掉思考块重发一次', async () => {
      const ff = fakeFetch(rejected, ok);
      const provider = createProvider(config('anthropic', { baseURL: 'https://relay.example.com' }), { fetch: ff.fetch, retry: FAST_RETRY });
      const events = await collect(provider.stream({ ...basic, messages: history, thinking: { enabled: true } }, signal()));
      expect(textOf(events)).toBe('ok');
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(ff.requests).toHaveLength(2);
      expect((ff.requests[0]!.body as { thinking: unknown }).thinking).toEqual({ type: 'adaptive', display: 'summarized' });
      expect(ff.requests[0]!.headers.get('anthropic-beta')).toBeNull();
      expect(thinkingBlocks(ff.requests[0]!.body)).toBe(1);
      expect(thinkingBlocks(ff.requests[1]!.body)).toBe(0);
      // 去掉的只是思考块，正文还在
      expect(JSON.stringify(ff.requests[1]!.body)).toContain('第一答');
    });

    it('重发还是被拒：报错，不再重发', async () => {
      const ff = fakeFetch(rejected);
      const provider = createProvider(config('anthropic', { baseURL: 'https://relay.example.com' }), { fetch: ff.fetch, retry: FAST_RETRY });
      const events = await collect(provider.stream({ ...basic, messages: history, thinking: { enabled: true } }, signal()));
      expect(events[0]).toMatchObject({ type: 'error', error: { status: 400, retryable: false } });
      expect(ff.requests).toHaveLength(2);
    });

    it('历史里没有思考块：同样的报错不重发', async () => {
      const { provider, requests } = setup(rejected);
      const events = await collect(provider.stream(basic, signal()));
      expect(events[0]).toMatchObject({ type: 'error', error: { status: 400 } });
      expect(requests).toHaveLength(1);
    });

    it('别的 400 不重发', async () => {
      const ff = fakeFetch(json({ type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: must be greater than 0' } }, 400));
      const provider = createProvider(config('anthropic'), { fetch: ff.fetch, retry: FAST_RETRY });
      const events = await collect(provider.stream({ ...basic, messages: history }, signal()));
      expect(events[0]).toMatchObject({ type: 'error', error: { status: 400 } });
      expect(ff.requests).toHaveLength(1);
    });
  });

  it('budget 风格模型：budget_tokens 且 max_tokens 必须大于 budget', async () => {
    const { provider, requests } = setup(sse([start(), ...end('end_turn')]));
    await collect(provider.stream({ ...basic, model: 'claude-sonnet-4-5', maxTokens: 2000, thinking: { enabled: true, budgetTokens: 10_000 } }, signal()));
    const body = requests[0]!.body as { thinking: { type: string; budget_tokens: number }; max_tokens: number };
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 10_000 });
    expect(body.max_tokens).toBeGreaterThan(10_000);
    expect(body).not.toHaveProperty('temperature');
  });

  it('消息转换：tool → user/tool_result、同角色合并、签名原样回传、跨家签名丢弃、PDF document', () => {
    const out = toAnthropicMessages([
      msg('user', [
        { type: 'text', text: '读这个' },
        { type: 'file', source: { kind: 'base64', data: 'JVBERg==' }, mimeType: 'application/pdf', name: 'spec.pdf' },
      ]),
      msg('user', '再补充一句'),
      msg(
        'assistant',
        [
          { type: 'thinking', text: '推理', signature: 'S1' },
          { type: 'thinking', text: '', redacted: 'R1' },
          { type: 'thinking', text: '无签名思考' },
          { type: 'text', text: '好的' },
          { type: 'tool_call', id: 'toolu_a', name: 'read', input: { path: 'a' } },
          { type: 'tool_call', id: 'toolu_b', name: 'read', input: 'raw' },
        ],
        { model: 'claude-opus-5-5' },
      ),
      msg('tool', [
        { type: 'tool_result', callId: 'toolu_a', name: 'read', content: [{ type: 'text', text: 'A 内容' }] },
        { type: 'tool_result', callId: 'toolu_b', name: 'read', content: [{ type: 'image', source: { kind: 'base64', data: 'IMG' }, mimeType: 'image/jpeg' }], isError: true },
      ]),
      msg('user', '继续'),
      msg('assistant', [{ type: 'thinking', text: 'gemini 的思考', signature: 'GSIG' }, { type: 'text', text: '来自 gemini' }], { model: 'gemini-2.5-pro' }),
      msg('user', '最后'),
    ]);
    expect(out).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '读这个' },
          { type: 'document', title: 'spec.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' } },
          { type: 'text', text: '再补充一句' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '推理', signature: 'S1' },
          { type: 'redacted_thinking', data: 'R1' },
          { type: 'text', text: '好的' },
          { type: 'tool_use', id: 'toolu_a', name: 'read', input: { path: 'a' } },
          { type: 'tool_use', id: 'toolu_b', name: 'read', input: { value: 'raw' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_a', content: [{ type: 'text', text: 'A 内容' }] },
          { type: 'tool_result', tool_use_id: 'toolu_b', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'IMG' } }], is_error: true },
          { type: 'text', text: '继续' },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: '来自 gemini' }] },
      { role: 'user', content: [{ type: 'text', text: '最后', cache_control: { type: 'ephemeral' } }] },
    ]);
  });

  it('自定义 baseURL（第三方中转）额外发送 x-api-key', async () => {
    const ff = fakeFetch(sse([start(), ...end('end_turn')]));
    const provider = createProvider(config('anthropic', { baseURL: 'https://relay.example' }), { fetch: ff.fetch });
    await collect(provider.stream(basic, signal()));
    expect(ff.requests[0]!.url).toBe('https://relay.example/v1/messages');
    expect(ff.requests[0]!.headers.get('x-api-key')).toBe('test-key');
  });

  it('工具结果后紧跟用户插话（M6-14）：并入同一条 user，tool_result 在前', () => {
    const out = toAnthropicMessages([
      msg('user', '读 a'),
      msg('assistant', [{ type: 'tool_call', id: 'c1', name: 'read', input: { path: 'a' } }]),
      msg('tool', [{ type: 'tool_result', callId: 'c1', name: 'read', content: [{ type: 'text', text: 'A' }] }]),
      msg('user', '顺便读 b'),
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect((out[2]!.content as Array<{ type: string }>).map((b) => b.type)).toEqual(['tool_result', 'text']);
  });

  it('首条为 assistant 时补 user 占位', () => {
    const out = toAnthropicMessages([msg('assistant', '欢迎'), msg('user', 'hi')]);
    expect(out[0]).toEqual({ role: 'user', content: [{ type: 'text', text: '(开始对话)' }] });
  });

  it('529 overloaded 重试后成功', async () => {
    const { provider, requests } = setup(
      json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529),
      sse([start(), ev('content_block_start', { index: 0, content_block: { type: 'text', text: 'ok' } }), ev('content_block_stop', { index: 0 }), ...end('end_turn')]),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('ok');
    expect(requests).toHaveLength(2);
  });

  it('prompt 过长 → context_length；401 → auth', async () => {
    const a = setup(json({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1200000 tokens > 1000000 maximum' } }, 400));
    expect((await collect(a.provider.stream(basic, signal())))[0]).toMatchObject({ type: 'error', error: { kind: 'context_length', status: 400, retryable: false } });
    const b = setup(json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401));
    expect((await collect(b.provider.stream(basic, signal())))[0]).toEqual({
      type: 'error',
      error: { kind: 'auth', message: 'invalid x-api-key', status: 401, retryable: false },
    });
  });

  it('流内 error 事件（已产出内容）→ error，不重试', async () => {
    const { provider, requests } = setup(
      sse([
        start(),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '一半' } }),
        { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } },
      ]),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('一半');
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'server', retryable: true } });
    expect(requests).toHaveLength(1);
  });

  it('listModels 使用服务端 max_input_tokens / max_tokens', async () => {
    const { provider } = setup(
      json({
        data: [{ type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', created_at: '2026-01-01T00:00:00Z', max_input_tokens: 1_000_000, max_tokens: 128_000 }],
        has_more: false,
        first_id: 'claude-sonnet-5-5',
        last_id: 'claude-sonnet-5-5',
      }),
    );
    const models = await provider.listModels();
    expect(models).toEqual([
      {
        id: 'claude-sonnet-5-5',
        providerId: 'anthropic-test',
        displayName: 'Claude Sonnet 5.5',
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
        limitsSource: 'provider',
        capabilities: { vision: true, tools: true, thinking: true },
        pricing: { input: 2, output: 10, cacheRead: 0.1 },
      },
    ]);
  });
});
