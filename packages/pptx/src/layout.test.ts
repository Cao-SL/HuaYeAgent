import { describe, expect, it } from 'vitest';
import { layoutDeck, layoutSlide, SLIDE_H, SLIDE_W, type LaidOutElement, type LaidOutSlide, type TextElement } from './layout';
import { SAMPLE_DECK } from './sample-deck';
import type { Slide } from './schema';
import { BUILTIN_THEMES, resolveTheme } from './themes';
import { countLines, textWidthIn } from './text-fit';

const EPS = 1e-3;

const content = (s: LaidOutSlide): LaidOutElement[] => s.elements.filter((e) => e.kind !== 'shape');

function overlaps(a: LaidOutElement, b: LaidOutElement): boolean {
  return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS;
}

function assertSane(s: LaidOutSlide): void {
  for (const el of content(s)) {
    expect(el.w, `${el.id} width`).toBeGreaterThan(0);
    expect(el.h, `${el.id} height`).toBeGreaterThan(0);
    expect(el.x, `${el.id} x`).toBeGreaterThanOrEqual(-EPS);
    expect(el.y, `${el.id} y`).toBeGreaterThanOrEqual(-EPS);
    expect(el.x + el.w, `${el.id} right`).toBeLessThanOrEqual(SLIDE_W + EPS);
    expect(el.y + el.h, `${el.id} bottom`).toBeLessThanOrEqual(SLIDE_H + EPS);
  }
  const els = content(s);
  for (let i = 0; i < els.length; i++) {
    for (let j = i + 1; j < els.length; j++) {
      const a = els[i]!;
      const b = els[j]!;
      expect(overlaps(a, b), `${a.id} 与 ${b.id} 重叠`).toBe(false);
    }
  }
}

const EXTRA_SLIDES: Slide[] = [
  {
    layout: 'two-column',
    title: '图文对比',
    left: { heading: '改版前', image: { placeholder: '旧界面截图' }, caption: '旧版' },
    right: { bullets: ['要点一', '要点二'] },
  },
  { layout: 'image-text', title: '左图右文', image: { url: 'https://example.com/a.png' }, imagePosition: 'left', bullets: ['a', 'b'] },
  { layout: 'chart', title: '柱状图', chart: { type: 'bar', categories: ['A', 'B', 'C'], series: [{ name: 'x', values: [1, -2, 3] }], showValues: true } },
  { layout: 'chart', title: '饼图', chart: { type: 'pie', categories: ['A', 'B'], series: [{ name: 'x', values: [1, 2] }] } },
  { layout: 'stats', title: '两个', stats: [{ value: '1', label: 'a' }, { value: '2', label: 'b' }] },
  {
    layout: 'stats',
    title: '四个',
    stats: [
      { value: '¥12.8 亿', label: '营收', description: '同比 +32%' },
      { value: '3,200 万', label: '用户' },
      { value: '99.99%', label: '可用性' },
      { value: '120ms', label: '延迟' },
    ],
  },
  { layout: 'section', title: '无序号章节' },
  { layout: 'closing', title: '再见' },
  { layout: 'quote', quote: '只有引言' },
];

describe('layoutSlide', () => {
  for (const themeId of Object.keys(BUILTIN_THEMES) as Array<keyof typeof BUILTIN_THEMES>) {
    it(`所有版式在主题 ${themeId} 下不重叠且在画布内`, () => {
      const theme = BUILTIN_THEMES[themeId];
      const slides = [...SAMPLE_DECK.slides, ...EXTRA_SLIDES];
      const layouts = new Set<string>();
      slides.forEach((slide, index) => {
        const ls = layoutSlide(slide, theme, { index, sectionNumber: 1 });
        layouts.add(ls.layout);
        expect(content(ls).length).toBeGreaterThan(0);
        assertSane(ls);
      });
      expect(layouts.size).toBe(10);
    });
  }

  it('示例 Deck 排版无 warnings，且内容页带页码、封面不带', () => {
    const laid = layoutDeck(SAMPLE_DECK);
    expect(laid.warnings).toEqual([]);
    const pageNo = (s: LaidOutSlide): TextElement | undefined =>
      s.elements.find((e): e is TextElement => e.kind === 'text' && e.role === 'pageNumber');
    expect(pageNo(laid.slides[0]!)).toBeUndefined();
    expect(pageNo(laid.slides[2]!)?.paragraphs[0]?.text).toBe('03');
  });

  it('章节页自动编号', () => {
    const laid = layoutDeck({
      ...SAMPLE_DECK,
      slides: [
        { layout: 'section', title: 'A' },
        { layout: 'section', title: 'B' },
      ],
    });
    const num = laid.slides[1]!.elements.find((e): e is TextElement => e.kind === 'text' && e.role === 'number');
    expect(num?.paragraphs[0]?.text).toBe('02');
  });

  it('章节页与结束页使用反色背景', () => {
    const t = resolveTheme('aurora');
    expect(layoutSlide({ layout: 'section', title: 'x' }, t).background).toBe(t.inverse.background);
    expect(layoutSlide({ layout: 'closing', title: 'x' }, t).background).toBe(t.inverse.background);
    expect(layoutSlide({ layout: 'bullets', title: 'x', bullets: ['a'] }, t).background).toBe(t.colors.background);
  });

  it('二级要点使用更小字号与二级符号', () => {
    const ls = layoutSlide(SAMPLE_DECK.slides[2]!, resolveTheme('paper'));
    const body = ls.elements.find((e): e is TextElement => e.kind === 'text' && e.role === 'body')!;
    const l0 = body.paragraphs.find((p) => p.level === 0)!;
    const l1 = body.paragraphs.find((p) => p.level === 1)!;
    expect(l1.fontSize).toBeLessThan(l0.fontSize);
    expect(l0.bullet?.char).toBe('•');
    expect(l1.bullet?.char).toBe('–');
  });
});

describe('文本适配', () => {
  const theme = resolveTheme('aurora');
  const bodyOf = (s: LaidOutSlide): TextElement =>
    s.elements.find((e): e is TextElement => e.kind === 'text' && e.role === 'body')!;

  it('字数越多字号越小，且不低于下限', () => {
    const short = layoutSlide({ layout: 'bullets', title: 't', bullets: ['短句一', '短句二', '短句三', '短句四'] }, theme);
    const long = layoutSlide(
      { layout: 'bullets', title: 't', bullets: Array.from({ length: 8 }, () => '这是一条相当长的要点文字，用来测试自动缩小字号的效果是否生效') },
      theme,
    );
    const a = bodyOf(short).paragraphs[0]!.fontSize;
    const b = bodyOf(long).paragraphs[0]!.fontSize;
    expect(b).toBeLessThan(a);
    expect(b).toBeGreaterThanOrEqual(14);
    expect(long.warnings).toEqual([]);
  });

  it('到下限仍溢出时给出 warnings（含页码前缀）', () => {
    const huge = layoutSlide(
      { layout: 'bullets', title: 't', bullets: Array.from({ length: 30 }, () => '非常非常长的一段要点文字'.repeat(4)) },
      theme,
      { index: 4 },
    );
    expect(bodyOf(huge).paragraphs[0]!.fontSize).toBe(14);
    expect(huge.warnings.some((w) => w.startsWith('第 5 页：') && w.includes('正文'))).toBe(true);
    expect(huge.warnings.some((w) => w.includes('超过 8 条'))).toBe(true);
  });

  it('长标题缩小字号并保持在 2 行内', () => {
    const ls = layoutSlide({ layout: 'bullets', title: '一个非常非常长的标题，用来测试标题会自动缩小字号并且最多两行显示', bullets: ['a'] }, theme);
    const title = ls.elements.find((e): e is TextElement => e.kind === 'text' && e.role === 'title')!;
    expect(title.paragraphs[0]!.fontSize).toBeLessThan(30);
    expect(countLines(title.paragraphs[0]!.text, title.w, title.paragraphs[0]!.fontSize)).toBeLessThanOrEqual(2);
  });

  it('指标数字只占一行', () => {
    const ls = layoutSlide(EXTRA_SLIDES[5]!, theme);
    const values = ls.elements.filter((e): e is TextElement => e.kind === 'text' && e.role === 'statValue');
    expect(values).toHaveLength(4);
    for (const v of values) expect(countLines(v.paragraphs[0]!.text, v.w, v.paragraphs[0]!.fontSize)).toBe(1);
  });

  it('表格过多行时缩小字号并告警，行数不齐时补齐', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`第 ${i} 行`, '内容内容内容内容内容内容内容内容内容内容']);
    rows.push(['只有一格']);
    const ls = layoutSlide({ layout: 'table', title: 't', headers: ['列 1', '列 2'], rows }, theme);
    const table = ls.elements.find((e) => e.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind !== 'table') return;
    expect(table.fontSize).toBe(10);
    expect(table.rows.at(-1)).toEqual(['只有一格', '']);
    expect(table.colW.reduce((a, b) => a + b, 0)).toBeCloseTo(table.w, 2);
    expect(table.rowH.reduce((a, b) => a + b, 0)).toBeCloseTo(table.h, 2);
    expect(ls.warnings.some((w) => w.includes('不一致'))).toBe(true);
    expect(ls.warnings.some((w) => w.includes('表格内容过多'))).toBe(true);
    assertSane(ls);
  });

  it('饼图多系列给出提示', () => {
    const ls = layoutSlide(
      { layout: 'chart', title: 'p', chart: { type: 'pie', categories: ['a'], series: [{ name: '1', values: [1] }, { name: '2', values: [2] }] } },
      theme,
    );
    expect(ls.warnings.some((w) => w.includes('第一个数据系列'))).toBe(true);
  });

  it('countLines / textWidthIn 基本行为', () => {
    expect(textWidthIn('中文', 72)).toBeCloseTo(2, 5);
    expect(countLines('', 5, 20)).toBe(1);
    expect(countLines('a\nb', 5, 20)).toBe(2);
    expect(countLines('中'.repeat(100), 5, 18)).toBeGreaterThan(1);
    expect(countLines('hello world', 0, 20)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('主题', () => {
  it('覆盖配色与字体', () => {
    const t = resolveTheme({ base: 'paper', colors: { accent: '#e4572e' }, fonts: { heading: 'SimHei' } });
    expect(t.colors.accent).toBe('E4572E');
    expect(t.colors.background).toBe(BUILTIN_THEMES.paper.colors.background);
    expect(t.fonts.heading).toBe('SimHei');
    expect(t.fonts.headingCss.startsWith('"SimHei"')).toBe(true);
    expect(t.inverse.background).toBe('E4572E');
    const dark = resolveTheme({ base: 'midnight', colors: { accent: '#ff0000' } });
    expect(dark.inverse.background).toBe(BUILTIN_THEMES.midnight.inverse.background);
    expect(dark.inverse.accent).toBe('FF0000');
  });

  it('每套主题图表色板 6 色', () => {
    for (const t of Object.values(BUILTIN_THEMES)) expect(t.colors.chart).toHaveLength(6);
  });
});
