import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VoiceState } from './voice-state';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { VoiceBar } = await import('./VoiceBar');

const noop = () => undefined;
const html = (state: Exclude<VoiceState, { phase: 'idle' }>): string =>
  renderToStaticMarkup(<VoiceBar state={state} level={() => 0} onFinish={noop} onCancel={noop} />);

describe('录音状态条', () => {
  it('录音中：有文字、时长、取消和完成；还早时不提剩余时间', () => {
    const out = html({ phase: 'recording', id: 'a', seconds: 7 });
    for (const s of ['aria-label="语音输入状态"', '正在录音', '0:07', '>取消<', '>完成<']) expect(out).toContain(s);
    expect(out).not.toContain('还剩');
  });

  it('快到上限时写明还剩多少', () => {
    expect(html({ phase: 'recording', id: 'a', seconds: 272 })).toContain('还剩 0:28');
  });

  it('等权限和转写中：只能取消', () => {
    const opening = html({ phase: 'starting', id: 'a' });
    const working = html({ phase: 'transcribing', id: 'a' });
    expect(opening).toContain('正在打开麦克风…');
    expect(working).toContain('正在转成文字…');
    for (const out of [opening, working]) {
      expect(out).toContain('>取消<');
      expect(out).not.toContain('完成');
    }
  });
});
