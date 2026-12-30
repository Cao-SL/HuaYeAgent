import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CliInfo } from '../../../../shared/api';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { CliStatusView } = await import('./CliStatusRow');

const make = (extra: Partial<CliInfo> = {}): CliInfo => ({
  state: 'ok',
  version: '2.1.50',
  minVersion: '2.1.0',
  path: 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.exe',
  installMethod: 'npm',
  latest: { state: 'ok', version: '2.1.50', checkedAt: Date.now() },
  update: { state: 'idle' },
  busy: false,
  manualCommand: 'MANUAL-COMMAND',
  ...extra,
});
const newer: Partial<CliInfo> = { latest: { state: 'ok', version: '2.1.60', checkedAt: Date.now() } };
const BUSY = '有会话正在由 Claude CLI 运行，结束后再更新';

type Props = Omit<React.ComponentProps<typeof CliStatusView>, 'info'>;
const html = (info: CliInfo, props: Props = {}): string => renderToStaticMarkup(<CliStatusView info={info} {...props} />);
/** 「更新」按钮的开始标签；没有这个按钮时是 undefined */
const updateButton = (out: string): string | undefined => /<button[^>]*>(?=(?:(?!<\/button>).)*更新<\/button>)/.exec(out)?.[0];

describe('Claude CLI 一行', () => {
  it('可用且没有新版本：只有一行，没有更新按钮、命令和说明', () => {
    const out = html(make());
    expect(out).toContain('2.1.50');
    expect(out).toContain('可用');
    expect(out).toContain('aria-label="检查更新"');
    expect(out).toContain('aria-expanded="false"');
    expect(updateButton(out)).toBeUndefined();
    for (const s of ['可更新', '已是最新', '<p ', 'MANUAL-COMMAND', '安装位置']) expect(out).not.toContain(s);
  });

  it('刚手动检查过才说已是最新', () => {
    expect(html(make(), { justChecked: true })).toContain('已是最新');
    expect(html(make(newer), { justChecked: true })).not.toContain('已是最新');
  });

  it('有新版本：徽标、最新版本号和可点的更新按钮', () => {
    const out = html(make(newer));
    expect(out).toContain('可更新');
    expect(out).toContain('最新 2.1.60');
    expect(updateButton(out)).toBeDefined();
    expect(updateButton(out)).not.toContain('disabled=""');
    expect(out).not.toContain('MANUAL-COMMAND');
  });

  it('版本过低：没查到最新版本也能更新', () => {
    const out = html(make({ state: 'too_old', latest: { state: 'unknown' } }));
    expect(out).toContain('版本过低，需要 2.1.0 以上');
    expect(out).toContain('更新前使用内置引擎');
    expect(updateButton(out)).not.toContain('disabled=""');
  });

  it('有会话在运行：按钮禁用，原因看得见，并且和按钮关联', () => {
    const out = html(make({ ...newer, busy: true }));
    const button = updateButton(out);
    expect(button).toContain('disabled=""');
    const id = /aria-describedby="([^"]+)"/.exec(button ?? '')?.[1];
    expect(out).toContain(`<p id="${id}" class="text-xs text-secondary">${BUSY}</p>`);
  });

  it('没有新版本时，有会话在运行也不多占一行', () => {
    expect(html(make({ busy: true }))).not.toContain(BUSY);
  });

  it.each([
    ['这个窗口发起的', make(newer), { updating: true }],
    ['别的窗口发起的', make({ ...newer, update: { state: 'running', startedAt: 1 } }), {}],
  ])('更新中（%s）：按钮显示加载并禁用', (_name, info, props) => {
    const out = html(info, props);
    expect(updateButton(out)).toContain('aria-busy="true"');
    expect(updateButton(out)).toContain('disabled=""');
    expect(out).toContain('正在更新，通常不到一分钟');
  });

  const failed: CliInfo['update'] = { state: 'failed', message: '没有权限', output: 'npm error EACCES\n', finishedAt: 1 };

  it('更新失败：原因、输出和手动命令都留在页面上，可以再试', () => {
    const out = html(make({ ...newer, update: failed }));
    expect(out).toContain('没有权限');
    expect(out).toContain('npm error EACCES');
    expect(out).toContain('MANUAL-COMMAND');
    expect(updateButton(out)).not.toContain('disabled=""');
  });

  it('失败后自己更新好了，不再显示旧的失败', () => {
    expect(html(make({ update: failed }))).not.toContain('没有权限');
  });

  it('更新把 CLI 弄坏了：失败原因和安装命令都在，命令只出现一次', () => {
    const out = html(make({ state: 'not_found', version: undefined, path: undefined, update: failed }));
    expect(out).toContain('没有权限');
    expect(out.split('MANUAL-COMMAND')).toHaveLength(2);
  });

  it.each([
    ['homebrew', '由 Homebrew 安装'],
    ['winget', '由 WinGet 安装'],
  ] as const)('%s：有新版本时只给命令，没有更新按钮', (installMethod, text) => {
    const out = html(make({ ...newer, installMethod }));
    expect(out).toContain('可更新');
    expect(out).toContain(text);
    expect(out).toContain('MANUAL-COMMAND');
    expect(updateButton(out)).toBeUndefined();
    expect(html(make({ installMethod }))).not.toContain('MANUAL-COMMAND');
  });

  it.each(['not_found', 'unusable'] as const)('%s：显示安装命令和重新检测', (state) => {
    const out = html(make({ state, version: undefined, path: undefined, installMethod: undefined, latest: { state: 'unknown' } }));
    expect(out).toContain('安装后，Claude 模型会由 Claude CLI 运行');
    expect(out).toContain('MANUAL-COMMAND');
    expect(out).toContain('重新检测');
    expect(out).not.toContain('aria-label="检查更新"');
    expect(updateButton(out)).toBeUndefined();
  });

  it('展开详情：安装位置、安装方式、最低版本、上次检查、更新说明', () => {
    const out = html(make(), { defaultExpanded: true });
    expect(out).toContain('aria-expanded="true"');
    for (const s of ['C:\\Users\\me\\AppData\\Roaming\\npm\\claude.exe', 'npm 全局安装', '2.1.0', '上次检查', '更新说明', 'aria-label="在资源管理器中显示"']) expect(out).toContain(s);
    const error = html(make({ latest: { state: 'error', message: 'x', checkedAt: Date.now() } }), { defaultExpanded: true });
    expect(error).toContain('没有查到最新版本');
  });
});
