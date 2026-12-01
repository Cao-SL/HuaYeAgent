import { describe, expect, it } from 'vitest';
import { thinkingLevelMeta, thinkingLevelOf, thinkingLevelPatch } from './thinking';

describe('思考档位', () => {
  it('开关 + 强度合成一个档位；旧设置缺少强度按中档', () => {
    expect(thinkingLevelOf({ thinkingEnabled: false, thinkingEffort: 'high' })).toBe('off');
    expect(thinkingLevelOf({ thinkingEnabled: true, thinkingEffort: 'low' })).toBe('low');
    expect(thinkingLevelOf({ thinkingEnabled: true } as Parameters<typeof thinkingLevelOf>[0])).toBe('medium');
  });

  it('选「关」不清掉强度，再打开时回到上次档位', () => {
    expect(thinkingLevelPatch('off')).toEqual({ thinkingEnabled: false });
    expect(thinkingLevelPatch('high')).toEqual({ thinkingEnabled: true, thinkingEffort: 'high' });
    expect(thinkingLevelMeta('low').label).toBe('thinking.low');
  });
});
