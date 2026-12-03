import { describe, expect, it } from 'vitest';
import type { UrlTransform } from 'react-markdown';
import { markdownUrlTransform } from './url-transform';

const node = { type: 'element', tagName: 'a', properties: {}, children: [] } as Parameters<UrlTransform>[2];
const href = (u: string): string | null | undefined => markdownUrlTransform(u, 'href', node);

describe('markdownUrlTransform', () => {
  it('keeps local file links for the host to open', () => {
    expect(href('C:%5CUsers%5Ca%5C%E6%B1%87.pptx')).toBe('C:%5CUsers%5Ca%5C%E6%B1%87.pptx');
    expect(href('C:/Users/x.txt')).toBe('C:/Users/x.txt');
    expect(href('file:///C:/x%20y.txt')).toBe('file:///C:/x%20y.txt');
    expect(href('out/x.txt')).toBe('out/x.txt');
    expect(href('https://example.com')).toBe('https://example.com');
  });

  it('still blanks dangerous schemes and local image sources', () => {
    expect(href('javascript:alert(1)')).toBe('');
    expect(href('vbscript:x')).toBe('');
    expect(markdownUrlTransform('file:///C:/secret.png', 'src', node)).toBe('');
    expect(markdownUrlTransform('C:/x.png', 'src', node)).toBe('');
  });
});
