import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, HOOK_MAX_RULES, type HookRule, type ProjectRecord } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { useApp } = await import('../../stores/app');
const { HooksPane } = await import('./HooksPane');

const rule = (id: string, patch: Partial<HookRule> = {}): HookRule => ({ id, enabled: true, event: 'after_tool', match: 'write', command: `run ${id}`, ...patch });
/** 服务端渲染读的是 zustand 的初始状态，所以改它而不是 setState */
const html = (hooks?: HookRule[]): string => {
  Object.assign(useApp.getInitialState(), {
    settings: { ...DEFAULT_SETTINGS, ...(hooks ? { hooks } : {}) },
    projects: [{ id: 'p', name: '花叶', path: '/p' } as ProjectRecord],
  });
  return renderToStaticMarkup(<HooksPane />);
};

describe('设置里的钩子页', () => {
  it('没有钩子时给例子；说明默认收起，提醒一直看得到', () => {
    const out = html();
    for (const text of ['还没有钩子', '改完文件后格式化', '一轮结束时跑测试', '不让 AI 推送代码', '没有打开项目的会话不运行钩子']) expect(out).toContain(text);
    expect(out).not.toContain('HUAYE_FILE');
  });

  it('每行有时机、范围、命令和项目；一轮结束时没有范围；项目不在了会标出来', () => {
    const out = html([rule('a', { projectId: 'p' }), rule('b', { event: 'turn_end', match: 'any', enabled: false }), rule('c', { projectId: 'gone' })]);
    for (const text of ['工具调用后', '改文件', 'run a', '花叶', '一轮结束时', '全部项目', '项目已删除，不会运行']) expect(out).toContain(text);
    expect(out).not.toContain('全部工具');
    expect(out).toMatch(/role="switch" aria-checked="false"[^>]*aria-label="启用钩子「run b」"/);
    expect(out).toContain('aria-label="删除钩子「run a」"');
    expect(out).not.toContain('还没有钩子');
  });

  it('到上限时不能再加，并说明原因', () => {
    const out = html(Array.from({ length: HOOK_MAX_RULES }, (_, i) => rule(String(i))));
    expect(out).toContain('最多 50 条钩子');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>.*?新建钩子/s);
  });
});
