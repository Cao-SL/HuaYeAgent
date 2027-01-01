import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, USAGE_KINDS, type UsageCost, type UsageReport, type UsageRequestRecord, type UsageTotals } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));

const { useApp } = await import('../../stores/app');
const { translate } = await import('../../i18n');
const { CostValue, costText } = await import('../../components/UsageCost');
const { SessionUsageSummary } = await import('../chat/ContextMeter');
const { ConversationRow, KindTable, ReportView, RequestTable } = await import('./UsagePane');

Object.assign(useApp.getInitialState(), { settings: { ...DEFAULT_SETTINGS, language: 'zh-CN' } });

const NONE = '模型没有价格，无法估算';
const PARTIAL = '部分请求的模型没有价格，未计入';
const NOTE = '费用按官方公开价估算';

const totals = (cost?: UsageCost, inputTokens = 1000): UsageTotals => ({
  inputTokens,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  requests: 2,
  ...(cost ? { cost } : {}),
});
const report = (patch: Partial<UsageReport> = {}): UsageReport => ({
  totals: totals({ usd: 1.5, partial: false }),
  byDay: [],
  byModel: [{ ...totals({ usd: 1.5, partial: false }), model: 'model-a' }],
  byConversation: [],
  byKind: [{ ...totals({ usd: 1.5, partial: false }), kind: 'chat' }],
  ...patch,
});
const request = (patch: Partial<UsageRequestRecord> = {}): UsageRequestRecord => ({
  id: 'm1',
  kind: 'chat',
  createdAt: 0,
  model: 'model-a',
  inputTokens: 10,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...patch,
});

describe('费用的三种状态', () => {
  const html = (cost?: UsageCost, focusable?: boolean) => renderToStaticMarkup(<CostValue cost={cost} focusable={focusable} />);

  it('没有价格是「—」，不是 $0', () => {
    expect(html()).toContain('—');
    expect(html()).toContain(NONE);
    expect(html()).not.toContain('$');
  });

  it('有价格只有金额；真的是 0 时写 $0.00', () => {
    expect(html({ usd: 1.5, partial: false })).toBe('<span>$1.50</span>');
    expect(html({ usd: 0, partial: false })).toContain('$0.00');
  });

  it('不完整时有图标和读屏文字；能聚焦，除非外层不允许', () => {
    const out = html({ usd: 1.5, partial: true });
    for (const text of ['<svg', '$1.50', '不完整', 'tabindex="0"']) expect(out).toContain(text);
    expect(html({ usd: 1.5, partial: true }, false)).not.toContain('tabindex');
  });

  it('纯文字的写法同样分得清', () => {
    const t = Object.assign((key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('zh-CN', key, params), {
      rich: () => null,
      text: (_: unknown, fallback: string) => fallback,
      lang: 'zh-CN' as const,
    });
    expect(costText(t, undefined)).toBe('—');
    expect(costText(t, { usd: 2, partial: false })).toBe('$2.00');
    expect(costText(t, { usd: 2, partial: true })).toBe(`$2.00（${PARTIAL}）`);
  });
});

describe('使用记录页', () => {
  const html = (r: UsageReport) => renderToStaticMarkup(<ReportView report={r} range="all" />);

  it('概览有估算费用和说明；只有对话时不显示「按用途」', () => {
    const out = html(report());
    for (const text of ['估算费用', '$1.50', NOTE, '删除会话后，它的用量也随之删除']) expect(out).toContain(text);
    expect(out).not.toContain('按用途');
  });

  it('有别的用途时显示「按用途」', () => {
    const out = html(report({ byKind: [{ ...totals(), kind: 'chat' }, { ...totals(), kind: 'title' }] }));
    expect(out).toContain('按用途');
    expect(out).toContain('生成标题');
  });

  it('没有用量时不提费用', () => {
    const out = html(report({ totals: { ...totals(), requests: 0 } }));
    expect(out).not.toContain(NOTE);
    expect(out).toContain('删除会话后，它的用量也随之删除');
  });

  it('每种用途都有名字、比例和各自的费用', () => {
    const rows = USAGE_KINDS.map((kind, i) => ({ ...totals(i === 0 ? { usd: 3, partial: true } : undefined, i === 0 ? 5000 : 1000), kind }));
    const out = renderToStaticMarkup(<KindTable rows={rows} />);
    for (const text of ['对话', '子代理', '生成标题', '自动审核', '压缩上下文', '建议与旁聊', '50%', '10%', '$3.00', NONE]) expect(out).toContain(text);
    expect(out).toContain('width:50%');
  });

  it('会话行是按钮，里面不再套可聚焦的元素', () => {
    const out = renderToStaticMarkup(<ConversationRow row={{ ...totals({ usd: 0.002, partial: true }), conversationId: 'c', title: '会话', lastAt: 0 }} />);
    expect(out).toContain('&lt;$0.01');
    expect(out).toContain('不完整');
    expect(out).not.toContain('tabindex');
  });

  it('逐次请求：对话不标用途，其他的标；费用各算各的', () => {
    const out = renderToStaticMarkup(<RequestTable rows={[request({ costUsd: 0.5 }), request({ id: 'x1', kind: 'subagent' })]} />);
    expect(out).toContain('子代理');
    expect(out).not.toContain('>对话<');
    expect(out).toContain('$0.50');
    expect(out.split(`>${NONE}<`)).toHaveLength(2);
  });

  it('逐次请求用 id 作 key：改名后漏改会让 React 报缺少 key', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderToStaticMarkup(<RequestTable rows={[request(), request({ id: 'm2' })]} />);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('会话用量浮层', () => {
  const html = (cost?: UsageCost) => renderToStaticMarkup(<SessionUsageSummary totals={totals(cost)} onViewAll={() => undefined} />);

  it('有估算费用一行；没有价格时是「—」', () => {
    expect(html({ usd: 1.5, partial: false })).toContain('$1.50');
    expect(html()).toContain(NONE);
  });

  it('不完整时把原因写出来，金额不抢浮层打开时的焦点', () => {
    const out = html({ usd: 1.5, partial: true });
    expect(out).toContain(PARTIAL);
    expect(out).not.toContain('tabindex');
  });
});
