import { modelPricing } from '@huaye/providers';
import type { ModelPricing, PriceLookup, Protocol } from '@huaye/shared';
import type { Store } from '@huaye/storage';

/**
 * 估算费用用的价格查找，给一次用量查询用。
 * 同一次查询里同一个（服务商、模型）会问很多遍（每天、每个会话各一遍），记住结果，不反复查库和匹配模型名。
 */
export function priceLookup(store: Pick<Store, 'getProvider'>): PriceLookup {
  const protocols = new Map<string, Protocol | undefined>();
  const prices = new Map<string, Required<ModelPricing> | undefined>();
  return (providerId, model) => {
    const key = `${providerId ?? ''}\n${model}`;
    if (prices.has(key)) return prices.get(key);
    let protocol: Protocol | undefined;
    if (providerId) {
      if (!protocols.has(providerId)) protocols.set(providerId, store.getProvider(providerId)?.protocol);
      protocol = protocols.get(providerId);
    }
    const pricing = modelPricing(model, protocol);
    prices.set(key, pricing);
    return pricing;
  };
}
