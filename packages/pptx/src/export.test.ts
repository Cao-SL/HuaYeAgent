import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { exportPptx } from './index';
import { readImageSize } from './image-size';
import { SAMPLE_DECK } from './sample-deck';
import type { Deck, ImageRef } from './schema';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('exportPptx', () => {
  it('生成包含幻灯片、原生图表、表格、图片与备注的 pptx', async () => {
    const deck: Deck = {
      ...SAMPLE_DECK,
      slides: [
        ...SAMPLE_DECK.slides,
        { layout: 'image-text', title: '真实图片', image: { assetId: 'a1' }, body: '图片来自 asset' },
        { layout: 'image-text', title: '解析失败', image: { url: 'https://example.com/missing.png' }, body: '退化为占位' },
        {
          layout: 'two-column',
          title: '同一图片复用',
          left: { image: { assetId: 'a1' } },
          right: { bullets: ['x'] },
        },
      ],
    };
    const resolveImage = vi.fn(async (ref: ImageRef) => ('assetId' in ref ? { data: PNG_1X1, mimeType: 'image/png' } : null));
    const bytes = await exportPptx(deck, { resolveImage, author: 'HuaYe' });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe('PK');
    // 同一 asset 只解析一次；placeholder 不调用
    expect(resolveImage).toHaveBeenCalledTimes(2);

    const zip = await JSZip.loadAsync(bytes);
    const files = Object.keys(zip.files);
    expect(files).toContain('ppt/slides/slide1.xml');
    expect(files).toContain(`ppt/slides/slide${deck.slides.length}.xml`);
    expect(files.filter((f) => /^ppt\/charts\/chart\d+\.xml$/.test(f)).length).toBe(2);
    expect(files.some((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f))).toBe(true);
    expect(files.some((f) => f.startsWith('ppt/media/') && f.endsWith('.png'))).toBe(true);

    const slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(slide1).toContain('HuaYe Agent：你的桌面 AI 工作台');
    expect(slide1).toContain('Microsoft YaHei');

    const tableSlide = await zip.file('ppt/slides/slide8.xml')!.async('string');
    expect(tableSlide).toContain('<a:tbl>');
    expect(tableSlide).toContain('版本规划');

    const charts = await Promise.all(
      files.filter((f) => /^ppt\/charts\/chart\d+\.xml$/.test(f)).map((f) => zip.file(f)!.async('string')),
    );
    expect(charts.some((x) => x.includes('<c:lineChart>'))).toBe(true);
    expect(charts.some((x) => x.includes('<c:doughnutChart>'))).toBe(true);

    const notes = await Promise.all(
      files.filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f)).map((f) => zip.file(f)!.async('string')),
    );
    expect(notes.some((x) => x.includes('开场：用一句话介绍产品定位。'))).toBe(true);

    const pres = await zip.file('ppt/presentation.xml')!.async('string');
    // 13.333in × 7.5in
    expect(pres).toMatch(/<p:sldSz cx="1219\d{4}" cy="6858000"/);
  });

  it('resolveImage 抛错时退化为占位而不是导出失败', async () => {
    const deck: Deck = {
      title: 't',
      theme: 'midnight',
      aspect: '16:9',
      slides: [{ layout: 'image-text', title: 'x', image: { assetId: 'bad' }, body: 'b' }],
    };
    const bytes = await exportPptx(deck, { resolveImage: () => Promise.reject(new Error('boom')) });
    const zip = await JSZip.loadAsync(bytes);
    const slide = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(slide).toContain('图片占位');
  });
});

describe('readImageSize', () => {
  it('PNG', () => {
    expect(readImageSize(PNG_1X1)).toEqual({ width: 1, height: 1 });
  });

  it('JPEG', () => {
    const bytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(readImageSize(bytes.toString('base64'))).toEqual({ width: 200, height: 100 });
  });

  it('GIF 与未知格式', () => {
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x20, 0x00, 0, 0]);
    expect(readImageSize(gif.toString('base64'))).toEqual({ width: 16, height: 32 });
    expect(readImageSize(Buffer.from('hello world').toString('base64'))).toBeNull();
  });
});
