import { describe, expect, it, vi } from 'vitest';
import type { ProviderRecord } from '@huaye/shared';
import { priceLookup } from './usage-pricing';

const providers: Record<string, Pick<ProviderRecord, 'protocol'>> = { ant: { protocol: 'anthropic' }, gw: { protocol: 'openai' }, demo: { protocol: 'mock' } };
const setup = () => {
  const getProvider = vi.fn((id: string) => providers[id] as ProviderRecord | undefined);
  return { getProvider, price: priceLookup({ getProvider }) };
};

describe('priceLookup', () => {
  it('按服务商的协议查价，缓存价已经补全', () => {
    const { price } = setup();
    expect(price('ant', 'claude-fable-5-2')).toEqual({ input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 });
    expect(price('gw', 'gpt-4o')).toMatchObject({ input: 2.5, output: 10, cacheRead: 1.25 });
  });

  it('网关用别的协议转发、服务商已删、记录里没有服务商：按模型名找', () => {
    const { price } = setup();
    const official = price('ant', 'claude-sonnet-5');
    expect(price('gw', 'claude-sonnet-5')).toEqual(official);
    expect(price('deleted', 'claude-sonnet-5')).toEqual(official);
    expect(price(undefined, 'claude-sonnet-5')).toEqual(official);
  });

  it('没有收录价格的模型没有价格', () => {
    const { price } = setup();
    expect(price('demo', 'mock-fast')).toBeUndefined();
    expect(price('gw', 'deepseek-chat')).toBeUndefined();
    expect(price(undefined, 'unknown')).toBeUndefined();
  });

  it('同一次查询里每个服务商只查一次库，没有价格的结果也记住', () => {
    const { price, getProvider } = setup();
    for (let i = 0; i < 5; i++) {
      price('ant', 'claude-opus-5-5');
      price('ant', 'claude-haiku-5-5');
      price('gw', 'deepseek-chat');
    }
    expect(getProvider.mock.calls.map(([id]) => id)).toEqual(['ant', 'gw']);
  });
});
