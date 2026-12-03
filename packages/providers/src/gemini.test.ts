import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@huaye/shared';
import { createProvider } from './factory';
import { toGeminiContents } from './gemini';
import { collect, config, FAST_RETRY, fakeFetch, json, msg, sse, textOf, toolCalls, type SseEvent } from './testing/fake-fetch';

const signal = (): AbortSignal => new AbortController().signal;

function chunk(parts: unknown[], extra: Record<string, unknown> = {}, finishReason?: string): SseEvent {
  return {
    data: {
      candidates: [{ content: { role: 'model', parts }, index: 0, ...(finishReason ? { finishReason } : {}) }],
      modelVersion: 'gemini-2.5-flash',
      ...extra,
    },
  };
}
const usage = { usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5, cachedContentTokenCount: 40, totalTokenCount: 125 } };

function setup(...responses: Parameters<typeof fakeFetch>) {
  const ff = fakeFetch(...responses);
  const provider = createProvider(config('gemini', { extraHeaders: { 'X-Env': 'test' } }), { fetch: ff.fetch, retry: FAST_RETRY });
  return { ...ff, provider };
}

const basic: ChatRequest = { model: 'gemini-2.5-flash', system: '系统', messages: [msg('user', '你好')], maxTokens: 512, temperature: 0.5 };

describe('Gemini 适配器', () => {
  it('纯文本流 + usage + 请求体（systemInstruction / generationConfig）', async () => {
    const { provider, requests } = setup(sse([chunk([{ text: '你' }]), chunk([{ text: '好' }], usage, 'STOP')]));
    const events = await collect(provider.stream(basic, signal()));
    expect(textOf(events)).toBe('你好');
    expect(events.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 60, outputTokens: 25, cacheReadTokens: 40 } });
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' });

    const req = requests[0]!;
    expect(req.url).toContain('/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
    expect(req.headers.get('x-goog-api-key')).toBe('test-key');
    expect(req.headers.get('x-env')).toBe('test');
    expect(req.body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: '你好' }] }],
      systemInstruction: { parts: [{ text: '系统' }] },
      generationConfig: { maxOutputTokens: 512, temperature: 0.5 },
    });
  });

  it('functionCall：自动生成 id、带 thoughtSignature、stopReason=tool_use；schema 已清理', async () => {
    const { provider, requests } = setup(
      sse([chunk([{ functionCall: { name: 'get_weather', args: { city: '北京', days: 3 } }, thoughtSignature: 'TS1' }], usage, 'STOP')]),
    );
    const events = await collect(
      provider.stream(
        {
          ...basic,
          tools: [
            {
              name: 'get_weather',
              description: '查天气',
              inputSchema: {
                $schema: 'https://json-schema.org/draft/2020-12/schema',
                type: 'object',
                additionalProperties: false,
                properties: { city: { type: 'string' }, days: { type: ['integer', 'null'], exclusiveMinimum: 0 } },
                required: ['city'],
              },
            },
            { name: 'now', description: '当前时间', inputSchema: { type: 'object', properties: {} } },
          ],
        },
        signal(),
      ),
    );
    const calls = toolCalls(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: 'get_weather', args: '{"city":"北京","days":3}', ended: true, signature: 'TS1' });
    expect(calls[0]!.id).toMatch(/^call_/);
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });

    const tools = (requests[0]!.body as { tools: Array<{ functionDeclarations: unknown[] }> }).tools;
    expect(tools[0]!.functionDeclarations).toEqual([
      {
        name: 'get_weather',
        description: '查天气',
        parameters: { type: 'OBJECT', properties: { city: { type: 'STRING' }, days: { type: 'INTEGER', nullable: true } }, required: ['city'] },
      },
      { name: 'now', description: '当前时间' },
    ]);
  });

  it('思考流：thought part → thinking_delta；thinkingConfig 参数', async () => {
    const { provider, requests } = setup(
      sse([chunk([{ text: '分析问题', thought: true }]), chunk([{ text: '答案', thoughtSignature: 'TS_TEXT' }], usage, 'STOP')]),
    );
    const events = await collect(provider.stream({ ...basic, thinking: { enabled: true, budgetTokens: 2048 } }, signal()));
    expect(events.slice(0, 3)).toEqual([
      { type: 'thinking_delta', text: '分析问题' },
      { type: 'thinking_signature', signature: 'TS_TEXT' },
      { type: 'text_delta', text: '答案' },
    ]);
    expect((requests[0]!.body as { generationConfig: unknown }).generationConfig).toMatchObject({
      thinkingConfig: { includeThoughts: true, thinkingBudget: 2048 },
    });
  });

  it('图片输出 inlineData → image_output；图片模型请求 responseModalities；未请求思考时不带 thinkingConfig', async () => {
    const { provider, requests } = setup(
      sse([chunk([{ text: '这是图片：' }, { inlineData: { mimeType: 'image/png', data: 'PNGDATA' } }], usage, 'STOP')]),
    );
    const events = await collect(provider.stream({ ...basic, model: 'gemini-2.5-flash-image' }, signal()));
    expect(events).toContainEqual({ type: 'image_output', mimeType: 'image/png', data: 'PNGDATA' });
    const gen = (requests[0]!.body as { generationConfig: Record<string, unknown> }).generationConfig;
    expect(gen.responseModalities).toEqual(['TEXT', 'IMAGE']);
    expect(gen).not.toHaveProperty('thinkingConfig');
  });

  it('消息转换：model 角色、functionCall+签名、functionResponse 带工具名、inlineData 图片、合并', () => {
    const contents = toGeminiContents({
      model: 'gemini-2.5-pro',
      messages: [
        msg('user', [
          { type: 'text', text: '看图' },
          { type: 'image', source: { kind: 'base64', data: 'IMG' }, mimeType: 'image/jpeg' },
          { type: 'file', source: { kind: 'base64', data: 'PDF' }, mimeType: 'application/pdf', name: 'a.pdf' },
        ]),
        msg(
          'assistant',
          [
            { type: 'thinking', text: '想', signature: 'T0' },
            { type: 'text', text: '调用工具' },
            { type: 'tool_call', id: 'call_x', name: 'read', input: { p: 1 }, signature: 'T1' },
          ],
          { model: 'gemini-2.5-pro' },
        ),
        msg('tool', [
          { type: 'tool_result', callId: 'call_x', name: 'read', content: [{ type: 'text', text: '内容' }, { type: 'image', source: { kind: 'base64', data: 'SHOT' }, mimeType: 'image/png' }] },
        ]),
        msg('user', '继续'),
        msg('assistant', [{ type: 'thinking', text: 'claude 思考', signature: 'CLAUDE_SIG' }, { type: 'text', text: '旧回复' }], { model: 'claude-opus-5-5' }),
      ],
    });
    expect(contents).toEqual([
      {
        role: 'user',
        parts: [{ text: '看图' }, { inlineData: { mimeType: 'image/jpeg', data: 'IMG' } }, { inlineData: { mimeType: 'application/pdf', data: 'PDF' } }],
      },
      { role: 'model', parts: [{ text: '调用工具', thoughtSignature: 'T0' }, { functionCall: { name: 'read', args: { p: 1 } }, thoughtSignature: 'T1' }] },
      {
        role: 'user',
        parts: [{ functionResponse: { name: 'read', response: { output: '内容' } } }, { inlineData: { mimeType: 'image/png', data: 'SHOT' } }, { text: '继续' }],
      },
      { role: 'model', parts: [{ text: '旧回复' }] },
    ]);
  });

  it('工具结果后紧跟用户插话（M6-14）：合并为一个 user 轮，functionResponse 在前', () => {
    const contents = toGeminiContents({ model: 'gemini-2.5-flash', messages: [
        msg('user', '读 a'),
        msg('assistant', [{ type: 'tool_call', id: 'c1', name: 'read', input: { path: 'a' } }]),
        msg('tool', [{ type: 'tool_result', callId: 'c1', name: 'read', content: [{ type: 'text', text: 'A' }] }]),
        msg('user', '顺便读 b'),
      ] });
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2]!.parts!.map((p) => (p.functionResponse ? 'functionResponse' : p.text))).toEqual(['functionResponse', '顺便读 b']);
  });

  it('gemini-3：缺签名的 functionCall 补跳过校验占位', () => {
    const contents = toGeminiContents({
      model: 'gemini-3-pro-preview',
      messages: [msg('user', 'q'), msg('assistant', [{ type: 'tool_call', id: 'c', name: 't', input: {} }], { model: 'gpt-5' })],
    });
    expect(contents[1]!.parts).toEqual([{ functionCall: { name: 't', args: {} }, thoughtSignature: 'skip_thought_signature_validator' }]);
  });

  it('429 RESOURCE_EXHAUSTED 重试；无效 key（400）→ auth', async () => {
    const a = setup(
      json({ error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0s' }] } }, 429),
      sse([chunk([{ text: 'ok' }], usage, 'STOP')]),
    );
    expect(textOf(await collect(a.provider.stream(basic, signal())))).toBe('ok');
    expect(a.requests).toHaveLength(2);

    const b = setup(json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 400));
    const events = await collect(b.provider.stream(basic, signal()));
    expect(events).toEqual([{ type: 'error', error: { kind: 'auth', message: 'API key not valid. Please pass a valid API key.', status: 400, retryable: false } }]);
    expect(b.requests).toHaveLength(1);
  });

  it('安全拦截 → refusal；MAX_TOKENS → max_tokens', async () => {
    const a = setup(sse([chunk([], {}, 'SAFETY')]));
    expect((await collect(a.provider.stream(basic, signal()))).at(-1)).toEqual({ type: 'done', stopReason: 'refusal' });
    const b = setup(sse([chunk([{ text: '截断' }], usage, 'MAX_TOKENS')]));
    expect((await collect(b.provider.stream(basic, signal()))).at(-1)).toEqual({ type: 'done', stopReason: 'max_tokens' });
  });

  it('listModels：过滤非 generateContent 模型，采用服务端 token 上限', async () => {
    const { provider } = setup(
      json({
        models: [
          { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent', 'countTokens'], thinking: true },
          { name: 'models/text-embedding-004', displayName: 'Embedding', inputTokenLimit: 2048, outputTokenLimit: 1, supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    );
    const models = await provider.listModels();
    expect(models.map((m) => m.id)).toEqual(['gemini-2.5-pro']);
    expect(models[0]).toMatchObject({ displayName: 'Gemini 2.5 Pro', contextWindow: 1048576, maxOutputTokens: 65536, capabilities: { thinking: true, vision: true } });
  });
});
