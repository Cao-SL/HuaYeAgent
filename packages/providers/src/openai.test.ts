import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@huaye/shared';
import { createProvider } from './factory';
import { toChatMessages } from './openai';
import { brokenSse, collect, type SseEvent, config, FAST_RETRY, fakeFetch, json, msg, sse, textOf, toolCalls } from './testing/fake-fetch';

const signal = (): AbortSignal => new AbortController().signal;

function chunk(delta: Record<string, unknown>, finish: string | null = null): SseEvent {
  return { data: { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'gpt-4o', choices: [{ index: 0, delta, finish_reason: finish }] } };
}
const usageChunk: SseEvent = {
  data: {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o',
    choices: [],
    usage: { prompt_tokens: 120, completion_tokens: 9, total_tokens: 129, prompt_tokens_details: { cached_tokens: 100 } },
  },
};

function setup(...responses: Parameters<typeof fakeFetch>) {
  const ff = fakeFetch(...responses);
  const provider = createProvider(config('openai', { baseURL: 'https://proxy.example/v1', extraHeaders: { 'X-Team': 'huaye' } }), {
    fetch: ff.fetch,
    retry: FAST_RETRY,
  });
  return { ...ff, provider };
}

const basic: ChatRequest = { model: 'gpt-4o', system: '你是助手', messages: [msg('user', '你好')], maxTokens: 256, temperature: 0.3 };

describe('OpenAI Chat Completions 适配器', () => {
  it('纯文本流 + usage（缓存命中不计入 inputTokens）', async () => {
    const { provider, requests } = setup(
      sse([chunk({ role: 'assistant', content: '' }), chunk({ content: '你' }), chunk({ content: '好！' }), chunk({}, 'stop'), usageChunk, '[DONE]']),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('你好！');
    expect(events.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 20, outputTokens: 9, cacheReadTokens: 100 } });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' });

    const req = requests[0]!;
    expect(req.url).toBe('https://proxy.example/v1/chat/completions');
    expect(req.headers.get('x-team')).toBe('huaye');
    expect(req.headers.get('authorization')).toBe('Bearer test-key');
    expect(req.body).toMatchObject({
      model: 'gpt-4o',
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 256,
      temperature: 0.3,
      messages: [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '你好' },
      ],
    });
    expect(req.body).not.toHaveProperty('max_completion_tokens');
  });

  it('工具调用流：按 index 聚合参数分片，并行调用各自 start/delta/end', async () => {
    const { provider } = setup(
      sse([
        chunk({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] }),
        chunk({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'ls', arguments: '{}' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.ts"}' } }] }),
        chunk({}, 'tool_calls'),
        '[DONE]',
      ]),
    );
    const events = await collect(provider.stream({ ...basic, tools: [{ name: 'read_file', description: 'r', inputSchema: { type: 'object' } }] }, signal()));
    expect(toolCalls(events)).toEqual([
      { id: 'call_a', name: 'read_file', args: '{"path":"a.ts"}', ended: true },
      { id: 'call_b', name: 'ls', args: '{}', ended: true },
    ]);
    expect(events.findIndex((e) => e.type === 'tool_call_end')).toBeGreaterThan(events.findIndex((e) => e.type === 'tool_call_delta'));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
  });

  it('流没有 finish_reason 就结束（网关提前关闭）→ done{incomplete}，不当作正常完成', async () => {
    const { provider } = setup(sse([chunk({ content: '我先看一下目录，然' }), '[DONE]']));
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('我先看一下目录，然');
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'incomplete' });
  });

  it('没有 finish_reason 但已有完整工具调用 → tool_use', async () => {
    const { provider } = setup(
      sse([chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{}' } }] }), '[DONE]']),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
  });

  it('DeepSeek reasoning_content 映射为 thinking_delta', async () => {
    const { provider } = setup(
      sse([chunk({ reasoning_content: '先想' }), chunk({ reasoning_content: '一下' }), chunk({ content: '答案' }), chunk({}, 'stop'), '[DONE]']),
    );
    const events = await collect(provider.stream({ ...basic, model: 'deepseek-reasoner' }, signal()));
    expect(textOf(events, 'thinking_delta')).toBe('先想一下');
    expect(textOf(events)).toBe('答案');
    expect(events.findIndex((e) => e.type === 'thinking_delta')).toBeLessThan(events.findIndex((e) => e.type === 'text_delta'));
  });

  it('推理模型使用 max_completion_tokens、不传 temperature、映射 reasoning_effort', async () => {
    const { provider, requests } = setup(sse([chunk({ content: 'ok' }), chunk({}, 'length'), '[DONE]']));
    const events = await collect(
      provider.stream({ ...basic, model: 'gpt-5-mini', thinking: { enabled: true, budgetTokens: 20_000 } }, signal()),
    );
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'max_tokens' });
    const body = requests[0]!.body as Record<string, unknown>;
    expect(body.max_completion_tokens).toBe(256);
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('temperature');
    expect(body.reasoning_effort).toBe('high');
  });

  it('请求转换：图片 data URL、PDF file、文本附件、assistant tool_calls、tool 结果与图片补充', async () => {
    const { provider, requests } = setup(sse([chunk({ content: 'ok' }), chunk({}, 'stop'), '[DONE]']));
    await collect(
      provider.stream(
        {
          model: 'gpt-4o',
          messages: [
            msg('user', [
              { type: 'text', text: '看图' },
              { type: 'image', source: { kind: 'base64', data: 'AAAA' }, mimeType: 'image/png' },
              { type: 'file', source: { kind: 'base64', data: 'JVBERg==' }, mimeType: 'application/pdf', name: 'a.pdf' },
              { type: 'file', source: { kind: 'base64', data: btoa('hello') }, mimeType: 'text/plain', name: 'a.txt' },
            ]),
            msg('assistant', [
              { type: 'thinking', text: '内部思考', signature: 'sig' },
              { type: 'text', text: '我来读' },
              { type: 'tool_call', id: 'call_1', name: 'shot', input: { q: 1 } },
            ]),
            msg('tool', [
              {
                type: 'tool_result',
                callId: 'call_1',
                name: 'shot',
                content: [
                  { type: 'text', text: '截图完成' },
                  { type: 'image', source: { kind: 'url', url: 'https://x/y.png' }, mimeType: 'image/png' },
                ],
              },
            ]),
          ],
        },
        signal(),
      ),
    );
    const messages = (requests[0]!.body as { messages: unknown[] }).messages;
    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERg==' } },
          { type: 'text', text: '<file name="a.txt" type="text/plain">\nhello\n</file>' },
        ],
      },
      { role: 'assistant', content: '我来读', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'shot', arguments: '{"q":1}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '截图完成' },
      { role: 'user', content: [{ type: 'text', text: '（以下是上面工具调用返回的图片）' }, { type: 'image_url', image_url: { url: 'https://x/y.png' } }] },
    ]);
  });

  it('asset 媒体来源产出明确的 invalid_request 错误', async () => {
    const { provider, requests } = setup(sse(['[DONE]']));
    const events = await collect(
      provider.stream({ model: 'gpt-4o', messages: [msg('user', [{ type: 'image', source: { kind: 'asset', assetId: 'as_1' }, mimeType: 'image/png' }])] }, signal()),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', error: { kind: 'invalid_request', retryable: false } });
    expect((events[0] as { error: { message: string } }).error.message).toContain('as_1');
    expect(requests).toHaveLength(0);
  });

  it('401 → auth 且不重试', async () => {
    const { provider, requests } = setup(json({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401));
    const events = await collect(provider.stream(basic, signal()));
    expect(events).toEqual([{ type: 'error', error: { kind: 'auth', message: 'Incorrect API key provided', status: 401, retryable: false } }]);
    expect(requests).toHaveLength(1);
  });

  it('429 在产出内容前按 retry-after 重试后成功', async () => {
    const { provider, requests } = setup(
      json({ error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' } }, 429, { 'retry-after-ms': '1' }),
      sse([chunk({ content: 'ok' }), chunk({}, 'stop'), '[DONE]']),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('ok');
    expect(requests).toHaveLength(2);
  });

  it('上下文超长 → context_length', async () => {
    const { provider } = setup(
      json({ error: { message: "This model's maximum context length is 128000 tokens.", type: 'invalid_request_error', code: 'context_length_exceeded' } }, 400),
    );
    const events = await collect(provider.stream(basic, signal()));
    expect(events[0]).toMatchObject({ type: 'error', error: { kind: 'context_length', status: 400 } });
  });

  it('已经流出内容后连接中断：不重试，产出 error', async () => {
    const err = Object.assign(new TypeError('terminated'), {});
    const { provider, requests } = setup(brokenSse([chunk({ content: '半句' })], err));
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('半句');
    expect(events.at(-1)?.type).toBe('error');
    expect(requests).toHaveLength(1);
  });

  it('取消 → error{cancelled}', async () => {
    const ac = new AbortController();
    ac.abort();
    const { provider } = setup(sse([chunk({ content: 'x' }), '[DONE]']));
    const events = await collect(provider.stream(basic, ac.signal));
    expect(events).toEqual([{ type: 'error', error: { kind: 'cancelled', message: '请求已取消', retryable: false } }]);
  });

  it('listModels 过滤非对话模型并合并注册表能力', async () => {
    const { provider, requests } = setup(
      json({ object: 'list', data: [{ id: 'gpt-4o', object: 'model', created: 1, owned_by: 'openai' }, { id: 'text-embedding-3-small', object: 'model', created: 1, owned_by: 'openai' }, { id: 'o3', object: 'model', created: 1, owned_by: 'openai' }] }),
    );
    const models = await provider.listModels();
    expect(requests[0]!.url).toBe('https://proxy.example/v1/models');
    expect(models.map((m) => m.id)).toEqual(['gpt-4o', 'o3']);
    expect(models[1]).toMatchObject({ providerId: 'openai-test', contextWindow: 200_000, capabilities: { thinking: true, vision: true } });
  });
});

describe('OpenAI 历史转换', () => {
  it('工具结果后紧跟用户插话（M6-14）：tool 消息之后接 user 消息', () => {
    const out = toChatMessages({ model: 'gpt-4o', messages: [
        msg('user', '读 a'),
        msg('assistant', [{ type: 'tool_call', id: 'c1', name: 'read', input: { path: 'a' } }]),
        msg('tool', [{ type: 'tool_result', callId: 'c1', name: 'read', content: [{ type: 'text', text: 'A' }] }]),
        msg('user', '顺便读 b'),
      ] });
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(out[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
  });
});

describe('OpenAI Responses 适配器', () => {
  function setupResponses(...responses: Parameters<typeof fakeFetch>) {
    const ff = fakeFetch(...responses);
    const provider = createProvider(config('openai', { openaiApi: 'responses' }), { fetch: ff.fetch, retry: FAST_RETRY });
    return { ...ff, provider };
  }

  it('文本 + 推理摘要 + 工具调用 + usage', async () => {
    const { provider, requests } = setupResponses(
      sse([
        { event: 'response.created', data: { type: 'response.created', sequence_number: 0, response: { id: 'r1' } } },
        { event: 'response.reasoning_summary_text.delta', data: { type: 'response.reasoning_summary_text.delta', item_id: 'rs1', output_index: 0, summary_index: 0, delta: '思考摘要', sequence_number: 1 } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', item_id: 'm1', output_index: 1, content_index: 0, delta: '先查一下', logprobs: [], sequence_number: 2 } },
        { event: 'response.output_item.added', data: { type: 'response.output_item.added', output_index: 2, sequence_number: 3, item: { type: 'function_call', id: 'fc_1', call_id: 'call_9', name: 'search', arguments: '' } } },
        { event: 'response.function_call_arguments.delta', data: { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 2, delta: '{"q":', sequence_number: 4 } },
        { event: 'response.function_call_arguments.delta', data: { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 2, delta: '"猫"}', sequence_number: 5 } },
        { event: 'response.output_item.done', data: { type: 'response.output_item.done', output_index: 2, sequence_number: 6, item: { type: 'function_call', id: 'fc_1', call_id: 'call_9', name: 'search', arguments: '{"q":"猫"}' } } },
        {
          event: 'response.completed',
          data: { type: 'response.completed', sequence_number: 7, response: { id: 'r1', usage: { input_tokens: 50, input_tokens_details: { cached_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 70 } } },
        },
      ]),
    );
    const events = await collect(
      provider.stream(
        {
          model: 'gpt-5',
          system: 'sys',
          thinking: { enabled: true },
          tools: [{ name: 'search', description: 's', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }],
          messages: [
            msg('user', '查猫'),
            msg('assistant', [{ type: 'tool_call', id: 'call_0', name: 'search', input: { q: '狗' } }]),
            msg('tool', [{ type: 'tool_result', callId: 'call_0', name: 'search', content: [{ type: 'text', text: '无结果' }] }]),
          ],
        },
        signal(),
      ),
    );
    expect(textOf(events, 'thinking_delta')).toBe('思考摘要');
    expect(textOf(events)).toBe('先查一下');
    expect(toolCalls(events)).toEqual([{ id: 'call_9', name: 'search', args: '{"q":"猫"}', ended: true }]);
    expect(events.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 40, outputTokens: 20, cacheReadTokens: 10 } });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });

    expect(requests[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(requests[0]!.body).toMatchObject({
      model: 'gpt-5',
      instructions: 'sys',
      store: false,
      stream: true,
      reasoning: { effort: 'medium', summary: 'auto' },
      tools: [{ type: 'function', name: 'search', strict: false }],
      input: [
        { role: 'user', content: [{ type: 'input_text', text: '查猫' }] },
        { type: 'function_call', call_id: 'call_0', name: 'search', arguments: '{"q":"狗"}' },
        { type: 'function_call_output', call_id: 'call_0', output: '无结果' },
      ],
    });
    expect(requests[0]!.body).not.toHaveProperty('temperature');
  });

  it('response.failed → error', async () => {
    const { provider } = setupResponses(
      sse([{ event: 'response.failed', data: { type: 'response.failed', sequence_number: 1, response: { id: 'r', error: { code: 'server_error', message: '炸了' } } } }]),
    );
    const events = await collect(provider.stream({ model: 'gpt-4.1', messages: [msg('user', 'hi')] }, signal()));
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { message: '炸了' } });
  });
});
