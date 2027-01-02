import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ComputerApp } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { useApp } = await import('../../stores/app');
const { useComputer } = await import('../../stores/computer');
const { ComputerAccessGroup } = await import('./ComputerAccessGroup');
const { ComputerCard } = await import('../panel/details/ComputerCard');

describe('设置里的「电脑操作」', () => {
  // 服务端渲染读的是 zustand 的初始状态，所以改它而不是 setState
  const html = (supported: boolean | null, computerUse = false): string => {
    Object.assign(useComputer.getInitialState(), { supported });
    Object.assign(useApp.getInitialState(), { settings: { ...DEFAULT_SETTINGS, computerUse } });
    return renderToStaticMarkup(<ComputerAccessGroup />);
  };

  it('用不了或还没问到时不出现', () => {
    expect(html(false)).toBe('');
    expect(html(null)).toBe('');
  });

  it('默认关，说明授权和画面的去向', () => {
    expect(html(true)).toContain('aria-checked="false"');
    expect(html(true, true)).toContain('aria-checked="true"');
    expect(html(true)).toContain('窗口画面会发给对话所用的模型');
  });
});

describe('会话详情里的授权', () => {
  const html = (grants?: ComputerApp[]): string => {
    Object.assign(useComputer.getInitialState(), { grants: { c: grants } });
    return renderToStaticMarkup(<ComputerCard conversationId="c" visible />);
  };

  it('没有授权时不出现', () => {
    expect(html()).toBe('');
    expect(html([])).toBe('');
  });

  it('列出程序，每个都能撤回', () => {
    const out = html([{ id: 'c:\\notepad.exe', name: '记事本', exe: 'notepad.exe', path: 'C:\\notepad.exe', access: 'view' }]);
    expect(out).toContain('notepad.exe');
    expect(out).toContain('aria-label="撤回对「记事本」的授权"');
    expect(out).toContain('>查看<');
    expect(html([{ id: 'x', name: 'Excel', exe: 'EXCEL.EXE', path: 'C:\\EXCEL.EXE', access: 'control' }])).toContain('>查看和操作<');
  });
});
