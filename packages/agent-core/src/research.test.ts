import { describe, expect, it } from 'vitest';
import { messageText, RESEARCH_MAX_CHECKS, RESEARCH_MAX_SOURCES, RESEARCH_TITLE_MAX } from '@huaye/shared';
import { ANTHROPIC_STYLE } from './profile';
import { buildSystemPrompt } from './prompt';
import { citationCheckMessage, ResearchLedger, researchSection } from './research';

describe('来源账本', () => {
  it('引用的在前（按出现顺序，三种状态），读过没引用的在后；只见过摘要又没引用的不列', () => {
    const l = new ResearchLedger();
    l.read('https://a.test/1', undefined, '甲');
    l.read('https://a.test/2');
    l.snippet('https://a.test/3', '丙');
    l.snippet('https://a.test/4');
    expect(l.summary('见 [x](https://made.up/x)、[丙](https://a.test/3) 和 [甲](https://a.test/1)').sources).toEqual([
      { url: 'https://made.up/x', status: 'unseen', cited: true },
      { url: 'https://a.test/3', title: '丙', status: 'snippet', cited: true },
      { url: 'https://a.test/1', title: '甲', status: 'read', cited: true },
      { url: 'https://a.test/2', status: 'read', cited: false },
    ]);
  });

  it('写法不同的同一个地址算同一个；摘要里见过、后来读了的升级为读过，标题换成网页自己的', () => {
    const l = new ResearchLedger();
    expect(l.snippet('https://www.a.test/p/?utm_source=x', '搜索里的标题')).toBe(true);
    expect(l.read('https://a.test/p#top', undefined, '网页  标题\n')).toBe(true);
    // 再读、再搜到都没有变化，也不会降级
    expect(l.read('https://a.test/p')).toBe(false);
    expect(l.snippet('https://a.test/p', '别的')).toBe(false);
    expect(l.summary('').sources).toEqual([{ url: 'https://www.a.test/p/?utm_source=x', title: '网页 标题', status: 'read', cited: false }]);
  });

  it('跳转前后的地址都算读过，只列一次；之前各记过一份的并成一份', () => {
    const l = new ResearchLedger();
    l.read('https://s.test/short', 'https://a.test/long');
    expect(l.summary('').sources.map((s) => s.url)).toEqual(['https://a.test/long']);
    expect(l.summary('https://s.test/short').sources).toMatchObject([{ status: 'read', cited: true }]);
    const two = new ResearchLedger();
    two.read('https://a.test/long');
    two.snippet('https://s.test/short');
    two.read('https://s.test/short', 'https://a.test/long');
    expect(two.summary('https://s.test/short https://a.test/long').sources).toHaveLength(1);
  });

  it('不是网址的忽略；标题有长度上限', () => {
    const l = new ResearchLedger();
    expect(l.snippet('')).toBe(false);
    expect(l.read('file:///etc/passwd')).toBe(false);
    l.read('https://a.test', undefined, '长'.repeat(RESEARCH_TITLE_MAX + 50));
    expect(l.summary('').sources[0]?.title).toHaveLength(RESEARCH_TITLE_MAX);
  });

  it('记满后：新的摘要不记，读过的顶掉最早的摘要', () => {
    const l = new ResearchLedger();
    for (let i = 0; i < RESEARCH_MAX_SOURCES; i++) l.snippet(`https://a.test/${i}`);
    expect(l.snippet('https://b.test/late')).toBe(false);
    expect(l.read('https://b.test/read')).toBe(true);
    expect(l.summary('https://a.test/0 https://a.test/1 https://b.test/read').sources.map((s) => s.status)).toEqual(['unseen', 'snippet', 'read']);
    const full = new ResearchLedger();
    for (let i = 0; i < RESEARCH_MAX_SOURCES; i++) full.read(`https://a.test/${i}`);
    expect(full.read('https://b.test/read')).toBe(false);
    expect(full.summary('').sources).toHaveLength(RESEARCH_MAX_SOURCES);
  });
});

describe('引用核对', () => {
  it('引用了没见过的：退回，最多两次；次数记在来源里', () => {
    const l = new ResearchLedger();
    l.read('https://a.test');
    const text = '[甲](https://a.test) [乙](https://made.up/1)';
    for (let i = 0; i < RESEARCH_MAX_CHECKS; i++) expect(l.check(text)?.meta).toEqual({ check: { kind: 'citations', urls: ['https://made.up/1'] } });
    expect(l.check(text)).toBeNull();
    expect(l.summary(text)).toMatchObject({ checks: RESEARCH_MAX_CHECKS, sources: [{ status: 'read' }, { status: 'unseen' }] });
  });

  it('都见过、只见过摘要时不退回', () => {
    const l = new ResearchLedger();
    l.read('https://a.test');
    l.snippet('https://b.test');
    expect(l.check('[甲](https://a.test) [乙](https://b.test)')).toBeNull();
    expect(l.check('只引用了摘要 https://b.test')).toBeNull();
    expect(l.summary('').checks).toBe(0);
  });
});

describe('规程', () => {
  it('只在研究的轮里带，工具用模型看到的名字', () => {
    const base = { platform: 'linux' as const, profile: ANTHROPIC_STYLE };
    expect(buildSystemPrompt(base)).not.toContain('## 深度研究');
    const s = buildSystemPrompt({ ...base, research: 'orchestrate' });
    expect(s).toContain('调用一次 orchestrate');
    expect(s).toContain('WebSearch');
    expect(s).toContain('{{上一阶段}}');
  });

  it('没有编排工具时自己查，不提子代理', () => {
    const s = researchSection('direct', (id) => `mcp__huaye__${id}`);
    expect(s).toContain('mcp__huaye__web_search');
    expect(s).toContain('mcp__huaye__web_fetch');
    expect(s).not.toMatch(/orchestrate|子代理/);
  });

  it('规程里说的开头和退回的消息对得上，模型才认得出来', () => {
    const m = citationCheckMessage(['https://made.up/1']);
    expect(messageText(m)).toMatch(/^\[引用核对\][\s\S]*- https:\/\/made\.up\/1\n/);
    for (const style of ['orchestrate', 'direct'] as const) expect(researchSection(style, (id) => id)).toContain('以「[引用核对]」开头');
  });
});

describe('没有标出来源', () => {
  it('读了网页、回答里一个链接都没有：退回，列出读过的网页', () => {
    const l = new ResearchLedger();
    l.read('https://a.test/x', undefined, '甲');
    const m = l.check('结论是这样的，没有链接。');
    expect(m?.meta?.check).toEqual({ kind: 'citations', urls: [] });
    expect(messageText(m!)).toContain('回答里没有标出来源');
    expect(messageText(m!)).toContain('甲 https://a.test/x');
    expect(l.summary('').checks).toBe(1);
  });

  it('引用了读过的网页就不退回', () => {
    const l = new ResearchLedger();
    l.read('https://a.test/x');
    expect(l.check('见 [甲](https://a.test/x)')).toBeNull();
  });

  it('没读过任何网页、或者还没有回答时不退回', () => {
    expect(new ResearchLedger().check('没有链接')).toBeNull();
    const l = new ResearchLedger();
    l.read('https://a.test/x');
    expect(l.check('  ')).toBeNull();
  });

  it('和「引用了没见过的链接」共用退回次数的上限', () => {
    const l = new ResearchLedger();
    l.read('https://a.test/x');
    for (let i = 0; i < RESEARCH_MAX_CHECKS; i++) expect(l.check('没有链接')).not.toBeNull();
    expect(l.check('没有链接')).toBeNull();
  });
});
