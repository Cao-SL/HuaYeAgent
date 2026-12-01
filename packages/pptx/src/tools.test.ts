import { describe, expect, it } from 'vitest';
import { SAMPLE_DECK } from './sample-deck';
import type { Deck } from './schema';
import { applyDeckPatch, DECK_TOOL_SCHEMA, SLIDE_PATCH_SCHEMA, validateDeck, validateSlide, DECK_AUTHORING_GUIDE } from './tools';

describe('validateDeck', () => {
  it('合法 Deck 通过且保留内容', () => {
    const r = validateDeck(SAMPLE_DECK);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.deck.slides).toHaveLength(SAMPLE_DECK.slides.length);
  });

  it('缺省字段给默认值', () => {
    const r = validateDeck({ slides: [{ layout: 'closing' }, { layout: 'image-text', title: 'x', image: { placeholder: 'p' } }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.deck.title).toBe('未命名演示');
    expect(r.deck.theme).toBe('aurora');
    expect(r.deck.aspect).toBe('16:9');
    expect(r.deck.slides[0]).toMatchObject({ layout: 'closing', title: '谢谢' });
    expect(r.deck.slides[1]).toMatchObject({ layout: 'image-text', image: { placeholder: 'p' } });
  });

  it('宽容解析：别名、字符串 JSON、类型转换、版式推断', () => {
    const input = JSON.stringify({
      title: '  ',
      theme: 'Midnight',
      slides: [
        { layout: 'cover', title: '封面', subTitle: '副标题' },
        { layout: 'list', title: '要点', points: ['a', 2, { text: 'b', sub: [{ text: 'b1' }, 'b2'] }], speakerNotes: ['n1', 'n2'] },
        { title: '图表', chart: { type: 'column', labels: ['A', 'B'], values: ['1,200', '30%'] }, insight: '结论' },
        { layout: 'image_text', title: '图', image: '一张夜景图' },
        { layout: 'kpi', title: '指标', metrics: [{ number: 98, name: '满意度' }, 1, 2, 3, 4] },
        { layout: 'table', title: '表', columns: ['a', 'b'], rows: [[1, null], { x: 'p', y: 'q' }] },
        { layout: 'two-column', title: '对比', left: ['x', 'y'], right: { title: '右', image: 'https://e.com/a.png' } },
        { layout: 'quote', text: '名言', by: '某人' },
        { layout: 'section', title: '章', number: '2' },
      ],
    });
    const r = validateDeck(input);
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
    if (!r.ok) return;
    const [cover, bullets, chart, img, stats, table, two, quote, section] = r.deck.slides;
    expect(r.deck.title).toBe('未命名演示');
    expect(r.deck.theme).toBe('midnight');
    expect(cover).toMatchObject({ layout: 'title', subtitle: '副标题' });
    expect(bullets).toMatchObject({ layout: 'bullets', bullets: ['a', '2', { text: 'b', children: ['b1', 'b2'] }], notes: 'n1\nn2' });
    expect(chart).toMatchObject({ layout: 'chart', takeaway: '结论', chart: { type: 'bar', categories: ['A', 'B'], series: [{ values: [1200, 30] }] } });
    expect(img).toMatchObject({ layout: 'image-text', image: { placeholder: '一张夜景图' } });
    expect(stats).toMatchObject({ layout: 'stats' });
    if (stats?.layout === 'stats') {
      expect(stats.stats).toHaveLength(4);
      expect(stats.stats[0]).toEqual({ value: '98', label: '满意度' });
    }
    expect(table).toMatchObject({ layout: 'table', headers: ['a', 'b'], rows: [['1', ''], ['p', 'q']] });
    expect(two).toMatchObject({ left: { bullets: ['x', 'y'] }, right: { heading: '右', image: { url: 'https://e.com/a.png' } } });
    expect(quote).toMatchObject({ quote: '名言', author: '某人' });
    expect(section).toMatchObject({ number: 2 });
  });

  it('非法输入返回带路径的错误', () => {
    const r = validateDeck({
      slides: [
        { layout: 'chart', title: 'c', chart: { type: 'bar', categories: ['a', 'b'], series: [{ name: 's', values: [1] }] } },
        { layout: 'stats', title: 's', stats: [] },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.startsWith('slides[0].chart.series[0].values') && e.includes('不一致'))).toBe(true);
    expect(r.errors.some((e) => e.startsWith('slides[1].stats'))).toBe(true);
  });

  it('未知版式、空 slides、非对象', () => {
    const r1 = validateDeck({ slides: [{ layout: 'hologram', title: 'x' }] });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.errors[0]).toContain('未知版式');
    const r2 = validateDeck({ title: 'x', slides: [] });
    expect(r2.ok).toBe(false);
    expect(validateDeck(42).ok).toBe(false);
    expect(validateDeck('not json').ok).toBe(false);
  });

  it('validateSlide', () => {
    expect(validateSlide({ layout: 'bullets', title: 't', bullets: ['a'] }).ok).toBe(true);
    const bad = validateSlide({ layout: 'bullets', title: 't', bullets: [] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]).toMatch(/^slide\.bullets/);
  });
});

describe('applyDeckPatch', () => {
  const deck: Deck = {
    title: 'd',
    theme: 'aurora',
    aspect: '16:9',
    slides: [
      { layout: 'title', title: '1' },
      { layout: 'bullets', title: '2', bullets: ['a'] },
      { layout: 'closing', title: '3' },
    ],
  };

  it('replace / insert / delete 且不修改原对象', () => {
    const r1 = applyDeckPatch(deck, { op: 'replace', index: 2, slide: { layout: 'quote', quote: 'q' } });
    expect(r1.ok && r1.deck.slides[1]).toMatchObject({ layout: 'quote', quote: 'q' });
    expect(deck.slides[1]).toMatchObject({ layout: 'bullets' });

    const r2 = applyDeckPatch(deck, { op: 'insert', index: 4, slide: { layout: 'section', title: 's' } });
    expect(r2.ok && r2.deck.slides.map((s) => s.layout)).toEqual(['title', 'bullets', 'closing', 'section']);

    const r3 = applyDeckPatch(deck, { op: 'insert', index: 1, slide: { layout: 'section', title: 's' } });
    expect(r3.ok && r3.deck.slides[0]?.layout).toBe('section');

    const r4 = applyDeckPatch(deck, { op: 'DELETE', index: '1' });
    expect(r4.ok && r4.deck.slides.map((s) => s.layout)).toEqual(['bullets', 'closing']);
  });

  it('宽容解析补丁中的页面', () => {
    const r = applyDeckPatch(deck, { op: 'replace', index: 2, slide: { layout: 'list', title: 'x', items: ['p'] } });
    expect(r.ok && r.deck.slides[1]).toMatchObject({ layout: 'bullets', bullets: ['p'] });
  });

  it('越界与非法补丁', () => {
    expect(applyDeckPatch(deck, { op: 'replace', index: 4, slide: { layout: 'title', title: 'x' } }).ok).toBe(false);
    expect(applyDeckPatch(deck, { op: 'insert', index: 5, slide: { layout: 'title', title: 'x' } }).ok).toBe(false);
    expect(applyDeckPatch(deck, { op: 'delete', index: 0 }).ok).toBe(false);
    expect(applyDeckPatch(deck, { op: 'replace', index: 1 }).ok).toBe(false);
    expect(applyDeckPatch(deck, { op: 'move', index: 1 }).ok).toBe(false);
    expect(applyDeckPatch(deck, null).ok).toBe(false);
    const unknown = applyDeckPatch(deck, { op: 'replace', index: 1, slide: { layout: 'nope' } });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors[0]).toContain('未知版式');
    const single: Deck = { ...deck, slides: [deck.slides[0]!] };
    const last = applyDeckPatch(single, { op: 'delete', index: 1 });
    expect(last.ok).toBe(false);
  });
});

describe('工具 schema', () => {
  const walk = (node: unknown, visit: (o: Record<string, unknown>) => void): void => {
    if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
    else if (node && typeof node === 'object') {
      visit(node as Record<string, unknown>);
      Object.values(node).forEach((n) => walk(n, visit));
    }
  };

  for (const spec of [DECK_TOOL_SCHEMA, SLIDE_PATCH_SCHEMA]) {
    it(`${spec.name} 兼容 Gemini（无 $ref/const/oneOf/$schema/default/additionalProperties）`, () => {
      expect(spec.inputSchema.type).toBe('object');
      const banned = ['$ref', '$defs', 'const', 'oneOf', '$schema', 'default', 'additionalProperties', 'pattern'];
      walk(spec.inputSchema, (o) => {
        for (const k of banned) {
          // properties 下的字段名不算关键字
          if (k in o && !('type' in o && o.type === 'object' && o.properties && k in (o.properties as object))) {
            throw new Error(`${spec.name} 包含 ${k}`);
          }
        }
      });
    });
  }

  it('create_deck 包含全部版式名', () => {
    const json = JSON.stringify(DECK_TOOL_SCHEMA.inputSchema);
    for (const l of ['title', 'section', 'bullets', 'two-column', 'image-text', 'chart', 'table', 'quote', 'stats', 'closing']) {
      expect(json).toContain(`"enum":["${l}"]`);
    }
    expect(DECK_TOOL_SCHEMA.inputSchema.required).toEqual(['slides']);
  });

  it('update_slide 的必填项', () => {
    expect(SLIDE_PATCH_SCHEMA.inputSchema.required).toEqual(['op', 'index']);
  });

  it('写作指南覆盖版式与占位图', () => {
    expect(DECK_AUTHORING_GUIDE).toContain('placeholder');
    expect(DECK_AUTHORING_GUIDE).toContain('stats');
  });
});
