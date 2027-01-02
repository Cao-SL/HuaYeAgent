import { describe, expect, it, vi } from 'vitest';
import type { ModelProvider, StreamEvent, Usage } from '@huaye/shared';
import { meterProvider } from './meter';

const provider = (events: StreamEvent[]): ModelProvider => ({
  config: { id: 'p', name: 'p', protocol: 'mock', apiKey: '' } as ModelProvider['config'],
  listModels: async () => [],
  async *stream() {
    for (const e of events) yield e;
  },
});
const req = { model: 'm1', messages: [] };
const drain = async (it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};

describe('meterProvider', () => {
  it('事件原样透传；请求结束时报一次合计和模型名', async () => {
    const events: StreamEvent[] = [
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 0, cacheReadTokens: 4 } },
      { type: 'text_delta', text: 'hi' },
      { type: 'usage', usage: { inputTokens: 0, outputTokens: 7 } },
      { type: 'done', stopReason: 'end' },
    ];
    const onUsage = vi.fn<(u: Usage, model: string) => void>();
    expect(await drain(meterProvider(provider(events), onUsage).stream(req, new AbortController().signal))).toEqual(events);
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 10, outputTokens: 7, cacheReadTokens: 4, cacheWriteTokens: 0 }, 'm1');
  });

  it('没有报用量的请求不记', async () => {
    const onUsage = vi.fn();
    await drain(meterProvider(provider([{ type: 'text_delta', text: 'x' }, { type: 'done', stopReason: 'end' }]), onUsage).stream(req, new AbortController().signal));
    expect(onUsage).not.toHaveBeenCalled();
  });

  it('调用方提前不读了：已经收到的用量照样记', async () => {
    const onUsage = vi.fn();
    const it = meterProvider(
      provider([{ type: 'usage', usage: { inputTokens: 5, outputTokens: 1 } }, { type: 'text_delta', text: 'x' }, { type: 'usage', usage: { inputTokens: 0, outputTokens: 99 } }]),
      onUsage,
    ).stream(req, new AbortController().signal);
    for await (const e of it) if (e.type === 'text_delta') break;
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, 'm1');
  });

  it('记账的回调出错不影响请求', async () => {
    const events: StreamEvent[] = [{ type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }, { type: 'done', stopReason: 'end' }];
    const metered = meterProvider(provider(events), () => {
      throw new Error('disk full');
    });
    expect(await drain(metered.stream(req, new AbortController().signal))).toEqual(events);
  });

  it('其余的原样转给原来的服务商', async () => {
    const inner = provider([]);
    const metered = meterProvider(inner, () => undefined);
    expect(metered.config).toBe(inner.config);
    expect(await metered.listModels()).toEqual([]);
  });
});
