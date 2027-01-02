import { describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import {
  hookBlockText,
  hookFeedbackText,
  hookTurnEndMessage,
  hookTurnEndText,
  runAfterTool,
  runBeforeEnd,
  runBeforeTool,
  trailingAnswer,
  type HookCall,
  type ToolHooks,
} from './hooks';

const call: HookCall = { callId: 't1', action: { tool: 'shell', kind: 'execute', summary: '执行命令：ls', command: 'ls' } };
const live = () => new AbortController().signal;
const hooks = (o: Partial<ToolHooks>): ToolHooks => ({ beforeTool: async () => ({}), afterTool: async () => ({}), ...o });

describe('交给模型的文字', () => {
  it('都带上钩子的输出，并说明这是用户配置的钩子', () => {
    for (const text of [hookBlockText(' 不许动 \n'), hookFeedbackText(' 不许动 \n'), hookTurnEndText(' 不许动 \n')]) {
      expect(text).toContain('用户配置的');
      expect(text).toContain('不许动');
      expect(text).not.toContain(' 不许动');
    }
    expect(hookBlockText('x')).toContain('没有执行');
    expect(hookBlockText('x')).toContain('不要换一种写法绕过');
  });

  it('没有输出时写明，不留空白', () => {
    for (const text of [hookBlockText(''), hookFeedbackText('  '), hookTurnEndText('\n')]) expect(text).toContain('（钩子没有输出）');
  });

  it('一轮结束的反馈是带标记的用户角色消息', () => {
    const a = hookTurnEndMessage('npm test', '1 failed');
    expect(a).toMatchObject({ role: 'user', content: [{ type: 'text', text: hookTurnEndText('1 failed') }], meta: { hook: { command: 'npm test' } } });
    expect(hookTurnEndMessage('npm test', '1 failed').id).not.toBe(a.id);
  });
});

describe('引擎调用钩子的几步', () => {
  it('没有钩子时直接通过', async () => {
    expect(await runBeforeTool(undefined, call, live())).toEqual({ kind: 'pass' });
    expect(await runAfterTool(undefined, call, live())).toBeNull();
    expect(await runBeforeEnd(undefined, live(), { text: '' })).toBeNull();
  });

  it('输出是空串也算拦下、也算有反馈', async () => {
    const h = hooks({ beforeTool: async () => ({ block: '' }), afterTool: async () => ({ feedback: '' }) });
    expect(await runBeforeTool(h, call, live())).toEqual({ kind: 'block', text: hookBlockText('') });
    expect(await runAfterTool(h, call, live())).toBe(hookFeedbackText(''));
  });

  it('钩子抛错当作没有意见，同步抛的也一样', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    for (const h of [hooks({ beforeTool: async () => boom(), afterTool: async () => boom() }), hooks({ beforeTool: boom, afterTool: boom })]) {
      expect(await runBeforeTool(h, call, live())).toEqual({ kind: 'pass' });
      expect(await runAfterTool(h, call, live())).toBeNull();
    }
    expect(await runBeforeEnd(boom, live(), { text: '' })).toBeNull();
  });

  it('打断时不等钩子；已经打断的不再运行', async () => {
    const never = () => new Promise<never>(() => undefined);
    const ctrl = new AbortController();
    const waiting = [runBeforeTool(hooks({ beforeTool: never }), call, ctrl.signal), runAfterTool(hooks({ afterTool: never }), call, ctrl.signal), runBeforeEnd(never, ctrl.signal, { text: '' })];
    ctrl.abort();
    expect(await Promise.all(waiting)).toEqual([{ kind: 'interrupted' }, null, null]);
    const beforeTool = vi.fn(async () => ({}));
    expect(await runBeforeTool(hooks({ beforeTool }), call, ctrl.signal)).toEqual({ kind: 'interrupted' });
    expect(beforeTool).not.toHaveBeenCalled();
  });
});

describe('系统提示词里的说明', () => {
  it('只有这个会话有适用的钩子时才带「钩子」一节', async () => {
    const { buildSystemPrompt } = await import('./prompt');
    const base = { platform: 'linux' as const, projectRoot: '/w', projectName: 'w' };
    expect(buildSystemPrompt(base)).not.toContain('## 钩子');
    const withHooks = buildSystemPrompt({ ...base, hooks: true });
    expect(withHooks).toContain('## 钩子');
    // 三种出现方式的说法要和实际交给模型的文字对得上，模型才认得出来
    expect(withHooks).toContain(hookBlockText('x').slice(0, '用户配置的钩子拦下了这个操作'.length));
    expect(hookFeedbackText('x').startsWith('[钩子的反馈]')).toBe(true);
    expect(withHooks).toContain('[钩子的反馈]');
    expect(hookTurnEndText('x')).toContain('「一轮结束时」钩子没有通过');
  });
});

describe('trailingAnswer', () => {
  const msg = (role: 'user' | 'assistant' | 'tool', text: string, extra: CanonicalMessage['content'] = []): CanonicalMessage => ({
    id: text,
    role,
    createdAt: 0,
    content: [...(text ? [{ type: 'text' as const, text }] : []), ...extra],
  });
  const call = { type: 'tool_call' as const, id: 'c', name: 'web_fetch', input: {} };

  it('取最后一次工具调用之后助手说的全部文字，不只最后一条', () => {
    const turn = [msg('user', '问题'), msg('assistant', '我先查一下', [call]), msg('tool', '结果'), msg('assistant', '报告 [a](https://a.test)'), msg('assistant', '已经做完了')];
    expect(trailingAnswer(turn)).toBe('报告 [a](https://a.test)\n\n已经做完了');
  });

  it('被退回过的回答不算：只取检查消息之后的', () => {
    const check: CanonicalMessage = { ...msg('user', '[引用核对] …'), meta: { check: { kind: 'citations', urls: ['https://x.test'] } } };
    expect(trailingAnswer([msg('assistant', '旧的 https://x.test'), check, msg('assistant', '新的回答')])).toBe('新的回答');
  });

  it('用户中途说的话之后才算', () => {
    expect(trailingAnswer([msg('assistant', '前一段'), msg('user', '再补充一点'), msg('assistant', '后一段')])).toBe('后一段');
  });

  it('最后一条是工具调用或没有助手消息时是空的', () => {
    expect(trailingAnswer([msg('assistant', '我去查', [call])])).toBe('');
    expect(trailingAnswer([msg('user', '问题')])).toBe('');
    expect(trailingAnswer([])).toBe('');
  });
});
