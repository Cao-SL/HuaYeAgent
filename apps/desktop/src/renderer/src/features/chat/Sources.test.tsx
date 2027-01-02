import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage, ResearchSource, ResearchSummary } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
// 静态渲染点不了，用它代替「点开过」
const opened = new Set<string>();
vi.mock('./expanded', () => ({ useExpanded: (key: string, fallback = false) => [opened.has(key) || fallback, () => undefined] }));

const { CheckMessage, LiveSources, Sources } = await import('./Sources');
const { AssistantMessage, UserMessage } = await import('./Messages');
const { sourceLabel } = await import('./source-groups');

const source = (name: string, status: ResearchSource['status'], cited: boolean, title?: string): ResearchSource => ({ url: `https://www.${name}.com/p`, status, cited, ...(title ? { title } : {}) });
const html = (sources: ResearchSource[], checks = 0): string => renderToStaticMarkup(<Sources id="m" summary={{ sources, checks }} />);
const clean = [source('a', 'read', true, '甲'), source('b', 'snippet', true, '乙'), source('c', 'read', false, '丙')];

afterEach(() => opened.clear());

describe('来源', () => {
  it('没有警示时收起，标题行写明引用和读取了几个', () => {
    const out = html(clean);
    expect(out).toContain('<section aria-label="来源"');
    expect(out).toMatch(/aria-expanded="false".*来源 · 引用 2 个 · 读取 2 个/s);
    expect(out).not.toContain('没有读取过');
    expect(out).not.toContain('<a ');
  });

  it('展开后每个来源是一个链接；三种状态都有文字；读过没引用的在后面一组，默认收起', () => {
    opened.add('sources:m');
    const out = html([...clean, source('d', 'unseen', true)]);
    expect(out.match(/<a [^>]*href="https:/g)).toHaveLength(3);
    expect(out).toContain('aria-label="读过原文"');
    expect(out).toContain('只看过摘要');
    expect(out).toContain('没有读取过</span>');
    expect(out).toMatch(/aria-expanded="false"[^>]*>(?:(?!<\/button>).)*读过但没有引用 · 1 个/s);
    expect(out).not.toContain('丙');

    opened.add('sources:m:uncited');
    expect(html(clean)).toMatch(/<ol aria-label="引用的来源".*甲.*乙.*<ol aria-label="读过但没有引用".*丙/s);
  });

  it('有没读取过的链接时默认展开，标题行和列表上方都有说明', () => {
    const out = html([source('a', 'read', true), source('d', 'unseen', true)], 2);
    expect(out).toContain('aria-expanded="true"');
    expect(out).toContain('1 个链接没有读取过');
    expect(out).toContain('地址和内容都可能不准确');
    expect(out).toContain('有 2 次因为引用有问题（引用了没读过的链接，或者没有标出来源），退回给 AI 重新处理。');
  });

  it('没有退回过就不提', () => {
    opened.add('sources:m');
    expect(html(clean)).not.toContain('退回给 AI');
  });

  it('什么都没读也没引用时直接说明', () => {
    const out = html([]);
    expect(out).toContain('这一轮没有读取网页，回答里也没有引用链接');
    expect(out).not.toContain('<button');
  });
});

describe('回答下面的来源', () => {
  const reply = (reason: 'done' | 'cancelled', sources: ResearchSource[]): string => {
    const message: CanonicalMessage = { id: 'm', role: 'assistant', content: [{ type: 'text', text: '报告' }], createdAt: 0, meta: { runEnd: { reason, steps: 2 }, sources: { sources, checks: 0 } } };
    const layout = { items: [], thinking: '', unresolved: false, blank: false, continuation: false };
    return renderToStaticMarkup(<AssistantMessage message={message} conversationId="c" layout={layout} tools={{ results: new Map(), durations: {} }} showActions={false} />);
  };

  it('在「已完成」上面', () => {
    expect(reply('done', clean)).toMatch(/来源 · 引用 2 个.*已完成 · 2 步/s);
  });

  it('停止时有来源照样显示；什么都没读就不说', () => {
    expect(reply('cancelled', clean)).toContain('来源 · 引用 2 个');
    expect(reply('cancelled', [])).not.toContain('没有读取网页');
    expect(reply('done', [])).toContain('没有读取网页');
  });
});

describe('研究进行中', () => {
  const summary: ResearchSummary = { sources: [source('a', 'read', false, '甲'), source('b', 'snippet', false, '乙'), source('c', 'read', false, '丙')], checks: 0 };

  it('显示读过几个，展开只列读过的', () => {
    const closed = renderToStaticMarkup(<LiveSources runId="r" summary={summary} />);
    expect(closed).toMatch(/aria-expanded="false".*animate-spin.*已读取 2 个来源/s);
    opened.add('sources:live:r');
    const out = renderToStaticMarkup(<LiveSources runId="r" summary={summary} />);
    expect(out.match(/<a /g)).toHaveLength(2);
    expect(out).not.toContain('乙');
  });
});

describe('对话里的研究消息', () => {
  const message = (meta: CanonicalMessage['meta']): CanonicalMessage => ({ id: 'c', role: 'user', content: [{ type: 'text', text: '给模型看的话' }], createdAt: 0, meta });

  it('核对引用是一行说明，展开看是哪几个链接，不显示写给模型的话', () => {
    const check = message({ check: { kind: 'citations', urls: ['https://a.com/x', 'https://b.com/y'] } });
    const closed = renderToStaticMarkup(<CheckMessage message={check} />);
    expect(closed).toMatch(/aria-expanded="false".*核对引用：2 个链接这一轮里没有读取过，已退回给 AI 处理/s);
    expect(closed.match(/<button/g)).toHaveLength(1);
    opened.add('check:c');
    const out = renderToStaticMarkup(<CheckMessage message={check} />);
    expect(out).toContain('a.com/x');
    expect(out).toContain('href="https://b.com/y"');
    expect(out).not.toContain('给模型看的话');
  });
});

describe('来源的标题', () => {
  it('没有标题时用域名加路径，不重复写域名；百分号编码还原，不完整的原样显示', () => {
    expect(sourceLabel({ url: 'https://www.a.com/x?q=1', title: ' 甲\n 乙 ' })).toEqual({ title: '甲 乙', domain: 'a.com' });
    expect(sourceLabel({ url: 'https://www.a.com/' })).toEqual({ title: 'a.com' });
    expect(sourceLabel({ url: 'https://a.com/%E7%94%B5%E6%B1%A0' })).toEqual({ title: 'a.com/电池' });
    expect(sourceLabel({ url: 'https://a.com/%E7' })).toEqual({ title: 'a.com/%E7' });
    expect(sourceLabel({ url: '不是链接' })).toEqual({ title: '不是链接' });
  });
});

describe('用户消息上的标记', () => {
  const user = (meta: CanonicalMessage['meta']): string => {
    const message: CanonicalMessage = { id: 'u', role: 'user', content: [{ type: 'text', text: '固态电池进展' }], createdAt: 0, ...(meta ? { meta } : {}) };
    return renderToStaticMarkup(<UserMessage message={message} conversationId="c" editable editing={false} onEdit={() => undefined} />);
  };

  it('研究的带「深度研究」，普通的没有', () => {
    expect(user({ research: true })).toMatch(/固态电池进展<\/div>.*深度研究<\/span>/s);
    expect(user(undefined)).not.toContain('深度研究');
  });
});
