import { beforeEach, describe, expect, it, vi } from 'vitest';

const list = vi.fn(async () => [{ id: 'p' }]);
const models = vi.fn(async () => [{ id: 'm', providerId: 'p' }]);
vi.mock('../lib/api', () => ({ api: { settings: { setKv: async () => undefined }, providers: { list: () => list(), models: () => models() } } }));

const { useApp } = await import('./app');
const panel = () => useApp.getState().panel;

describe('打开文件并跳到行', () => {
  beforeEach(() => useApp.setState((s) => ({ panel: { ...s.panel, panes: [], minimized: [], filePath: undefined, fileTarget: undefined } })));

  it('带行号打开：文件面板出现，记下目标；再点一次是新的目标', () => {
    useApp.getState().openPanel('files', { filePath: 'src/a.ts', line: 12 });
    expect(panel()).toMatchObject({ panes: ['files'], filePath: 'src/a.ts', fileTarget: { path: 'src/a.ts', line: 12 } });
    expect(panel()).not.toHaveProperty('line');
    const first = panel().fileTarget;
    useApp.getState().openPanel('files', { filePath: 'src/a.ts', line: 12 });
    expect(panel().fileTarget).toEqual(first);
    expect(panel().fileTarget).not.toBe(first);
  });

  it('从别的入口打开文件、返回列表时清掉目标；开关别的面板不影响', () => {
    const { openPanel } = useApp.getState();
    openPanel('files', { filePath: 'src/a.ts', line: 12 });
    openPanel('terminal');
    expect(panel().fileTarget?.line).toBe(12);
    openPanel('files', { filePath: 'src/a.ts' });
    expect(panel().fileTarget).toBeUndefined();
    openPanel('files', { filePath: 'src/a.ts', line: 3 });
    openPanel('files', { filePath: undefined });
    expect(panel()).toMatchObject({ filePath: undefined, fileTarget: undefined });
  });

  it('没有行号的问题只打开文件', () => {
    useApp.getState().openPanel('files', { filePath: 'src/a.ts', line: undefined });
    expect(panel()).toMatchObject({ filePath: 'src/a.ts', fileTarget: undefined });
  });
});

it('refreshProviders 同时更新服务商和模型', async () => {
  useApp.setState({ providers: [], models: [] });
  await useApp.getState().refreshProviders();
  expect(useApp.getState().providers.map((p) => p.id)).toEqual(['p']);
  expect(useApp.getState().models.map((m) => m.id)).toEqual(['m']);
});
