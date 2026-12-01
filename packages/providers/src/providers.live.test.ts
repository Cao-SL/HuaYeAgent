/**
 * 真实 API 冒烟测试：`pnpm test:live`。
 * 常规 `pnpm test` 通过 *.live.test.ts 排除规则不会跑到这里；未配置对应 key 时自动跳过，
 * 这样只配了一家的开发者也能跑。
 *
 * 环境变量：
 *   OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL（默认 gpt-4.1-mini）
 *   ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL / ANTHROPIC_MODEL（默认 claude-haiku-4-5）
 *   GEMINI_API_KEY / GEMINI_BASE_URL / GEMINI_MODEL（默认 gemini-2.5-flash）
 */
import { describe, expect, it } from 'vitest';
import type { ChatRequest, Protocol, StreamEvent } from '@huaye/shared';
import { createProvider, testConnection } from './index';

interface LiveTarget {
  protocol: Exclude<Protocol, 'mock'>;
  key: string | undefined;
  baseURL: string | undefined;
  model: string;
}

const env = process.env;
const targets: LiveTarget[] = [
  { protocol: 'openai', key: env['OPENAI_API_KEY'], baseURL: env['OPENAI_BASE_URL'], model: env['OPENAI_MODEL'] ?? 'gpt-4.1-mini' },
  { protocol: 'anthropic', key: env['ANTHROPIC_API_KEY'], baseURL: env['ANTHROPIC_BASE_URL'], model: env['ANTHROPIC_MODEL'] ?? 'claude-haiku-4-5' },
  { protocol: 'gemini', key: env['GEMINI_API_KEY'], baseURL: env['GEMINI_BASE_URL'], model: env['GEMINI_MODEL'] ?? 'gemini-2.5-flash' },
];

async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

const text = (events: StreamEvent[]): string => events.map((e) => (e.type === 'text_delta' ? e.text : '')).join('');

for (const t of targets) {
  describe.skipIf(!t.key)(`live: ${t.protocol} (${t.model})`, () => {
    const provider = createProvider({
      id: `live-${t.protocol}`,
      name: t.protocol,
      protocol: t.protocol,
      apiKey: t.key ?? '',
      ...(t.baseURL ? { baseURL: t.baseURL } : {}),
      enabled: true,
    });

    it('testConnection', async () => {
      const result = await testConnection(provider);
      expect(result.ok, JSON.stringify(result)).toBe(true);
    });

    it('流式文本', async () => {
      const req: ChatRequest = {
        model: t.model,
        maxTokens: 64,
        messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '只回复两个字：你好' }], createdAt: Date.now() }],
      };
      const events = await collect(provider.stream(req, new AbortController().signal));
      expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({ type: 'done' });
      expect(text(events).length).toBeGreaterThan(0);
      expect(events.some((e) => e.type === 'usage')).toBe(true);
    });

    it('工具调用', async () => {
      const req: ChatRequest = {
        model: t.model,
        maxTokens: 256,
        tools: [
          {
            name: 'get_weather',
            description: '查询城市天气',
            inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
          },
        ],
        messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '用工具查一下北京的天气' }], createdAt: Date.now() }],
      };
      const events = await collect(provider.stream(req, new AbortController().signal));
      expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'tool_use' });
      const start = events.find((e) => e.type === 'tool_call_start');
      expect(start).toMatchObject({ name: 'get_weather' });
    });
  });
}
