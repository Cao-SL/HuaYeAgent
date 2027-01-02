import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopState } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

// 静态渲染时 zustand 给的是 store 的初始状态，setState 不生效，所以直接换掉
let loops: Record<string, LoopState> = {};
let runs: Record<string, object> = {};
vi.mock('../../stores/loops', () => ({ useLoops: <T,>(pick: (s: { loops: typeof loops }) => T): T => pick({ loops }) }));
vi.mock('../../stores/chat', () => ({ useChat: <T,>(pick: (s: { runs: typeof runs }) => T): T => pick({ runs }) }));

const { LoopBar } = await import('./LoopBar');

const loop = (patch: Partial<LoopState> = {}): LoopState => ({
  conversationId: 'c',
  prompt: '检查部署状态',
  intervalMs: 300_000,
  startedAt: 0,
  rounds: 3,
  running: false,
  nextAt: Date.now() + 150_500,
  ...patch,
});
const html = (): string => renderToStaticMarkup(<LoopBar conversationId="c" />);
const button = (out: string, name: string): string => new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`).exec(out)?.[0] ?? '';

describe('循环条', () => {
  beforeEach(() => {
    loops = { c: loop() };
    runs = {};
  });

  it('没有循环时不显示', () => {
    loops = { other: loop() };
    expect(html()).toBe('');
  });

  it('等下一轮：那句话、间隔、倒计时，两个按钮都能用', () => {
    const out = html();
    expect(out).toContain('title="检查部署状态"');
    expect(out).toContain('每 5 分钟');
    expect(out).toMatch(/下一轮 \d\d:\d\d · .*还有 2 分 3[01] 秒/);
    expect(button(out, '立即运行')).not.toContain('disabled=""');
    expect(button(out, '停止循环')).not.toContain('disabled=""');
  });

  it('运行中：显示第几轮，不能立即运行，仍然能停', () => {
    loops = { c: loop({ running: true }) };
    runs = { c: {} };
    const out = html();
    expect(out).toContain('第 3 轮运行中');
    expect(out).not.toContain('还有');
    expect(button(out, '立即运行')).toContain('disabled=""');
    expect(button(out, '停止循环')).not.toContain('disabled=""');
  });

  it('到点了但会话正忙：说明在等，不能立即运行', () => {
    loops = { c: loop({ nextAt: Date.now() - 1 }) };
    runs = { c: {} };
    const out = html();
    expect(out).toContain('等当前这一轮结束');
    expect(button(out, '立即运行')).toContain('disabled=""');
  });

  it('AI 决定间隔时显示它给的原因', () => {
    loops = { c: loop({ intervalMs: null, reason: 'CI 还要几分钟' }) };
    const out = html();
    expect(out).toContain('AI 决定间隔');
    expect(out).toContain('CI 还要几分钟');
  });
});
