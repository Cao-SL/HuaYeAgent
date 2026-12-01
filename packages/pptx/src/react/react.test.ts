import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SAMPLE_DECK } from '../sample-deck';
import { DeckPreview, SlideView } from './index';

describe('React 预览（SSR 冒烟）', () => {
  it('SlideView 渲染每种版式，尺寸按宽度等比缩放', () => {
    for (const slide of SAMPLE_DECK.slides) {
      const html = renderToStaticMarkup(createElement(SlideView, { slide, theme: 'aurora', width: 640 }));
      expect(html).toContain('width:640px');
      expect(html).toContain('height:360');
    }
  });

  it('图表用 SVG、占位图显示描述、resolveImageUrl 生效', () => {
    const chart = SAMPLE_DECK.slides.find((s) => s.layout === 'chart')!;
    expect(renderToStaticMarkup(createElement(SlideView, { slide: chart, theme: 'midnight', width: 800 }))).toContain('<svg');

    const img = SAMPLE_DECK.slides.find((s) => s.layout === 'image-text')!;
    expect(renderToStaticMarkup(createElement(SlideView, { slide: img, theme: 'paper', width: 800 }))).toContain('图片占位');

    const withAsset = { layout: 'image-text' as const, title: 't', image: { assetId: 'abc' }, imagePosition: 'left' as const };
    const html = renderToStaticMarkup(
      createElement(SlideView, { slide: withAsset, theme: 'aurora', width: 800, resolveImageUrl: (r) => ('assetId' in r ? `huaye-asset://${r.assetId}` : undefined) }),
    );
    expect(html).toContain('src="huaye-asset://abc"');
  });

  it('DeckPreview 渲染缩略图、页码与备注', () => {
    const html = renderToStaticMarkup(createElement(DeckPreview, { deck: SAMPLE_DECK }));
    expect(html).toContain(`1 / ${SAMPLE_DECK.slides.length}`);
    expect((html.match(/hy-pptx-thumb"/g) ?? []).length).toBe(SAMPLE_DECK.slides.length);
    expect(html).toContain('开场：用一句话介绍产品定位。');
    expect(html).toContain('演示');
  });
});
