import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResearchAvailability } from '@huaye/shared';

const availability = vi.fn<(providerId: string, model: string) => Promise<ResearchAvailability>>();
const warning = vi.fn<(title: string, options: { action?: { label: string; onClick(): void } }) => void>();
const openSettings = vi.fn<(tab: string) => void>();
vi.mock('@huaye/ui', () => ({ toast: { warning } }));
vi.mock('../../lib/api', () => ({ api: { research: { availability } } }));
vi.mock('../../stores/app', () => ({ useApp: { getState: () => ({ openSettings }) } }));

const { ensureResearchable } = await import('./research-availability');
const model = { providerId: 'p', model: 'm' };

describe('发送前查能不能做研究', () => {
  beforeEach(() => void [availability, warning, openSettings].forEach((f) => f.mockReset()));

  it('能做就不打扰，查的是当前选中的模型', async () => {
    availability.mockResolvedValue('ok');
    expect(await ensureResearchable(model)).toBe(true);
    expect(availability).toHaveBeenCalledWith('p', 'm');
    expect(warning).not.toHaveBeenCalled();
  });

  it('没有搜索服务：不发送，「去设置」打开配置搜索服务的通用页', async () => {
    availability.mockResolvedValue('no-search');
    expect(await ensureResearchable(model)).toBe(false);
    const [title, options] = warning.mock.calls[0]!;
    expect(title).toBe('深度研究需要搜索服务');
    expect(options.action?.label).toBe('去设置');
    options.action?.onClick();
    expect(openSettings).toHaveBeenCalledWith('general');
  });

  it('模型不能用工具：不发送，没有去设置', async () => {
    availability.mockResolvedValue('no-tools');
    expect(await ensureResearchable(model)).toBe(false);
    expect(warning.mock.calls[0]![0]).toContain('不能用工具');
    expect(warning.mock.calls[0]![1].action).toBeUndefined();
  });
});
