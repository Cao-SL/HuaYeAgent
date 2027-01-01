import { describe, expect, it } from 'vitest';
import { extractLinks, normalizeSourceUrl, researchUnseen } from './research';

describe('normalizeSourceUrl', () => {
  it('去掉片段、末尾的斜杠、跟踪参数和 www，主机名小写', () => {
    expect(normalizeSourceUrl('https://WWW.Example.com/a/b/?utm_source=x&id=3#top')).toBe('https://example.com/a/b?id=3');
    expect(normalizeSourceUrl('https://example.com/')).toBe('https://example.com');
    expect(normalizeSourceUrl(' http://example.com:8080/x ')).toBe('http://example.com:8080/x');
  });

  it('路径的大小写和其余参数保留：它们可能指向不同的网页', () => {
    expect(normalizeSourceUrl('https://example.com/Page?q=A')).toBe('https://example.com/Page?q=A');
  });

  it('不是 http(s) 链接时返回 null', () => {
    expect(normalizeSourceUrl('mailto:a@b.c')).toBeNull();
    expect(normalizeSourceUrl('file:///c:/x')).toBeNull();
    expect(normalizeSourceUrl('不是链接')).toBeNull();
  });
});

describe('extractLinks', () => {
  it('取出 Markdown 链接和裸链接，按出现顺序', () => {
    const md = '见 https://b.example/two 和[第一篇](https://a.example/one)，还有 <https://c.example/three>。';
    expect(extractLinks(md)).toEqual(['https://b.example/two', 'https://a.example/one', 'https://c.example/three']);
  });

  it('同一个网页只算一次', () => {
    expect(extractLinks('[a](https://a.example/x/) 和 https://a.example/x#part')).toEqual(['https://a.example/x/']);
  });

  it('句子的标点不算进链接', () => {
    expect(extractLinks('来源：https://a.example/x。另见（https://b.example/y），以及 https://c.example/z.')).toEqual([
      'https://a.example/x',
      'https://b.example/y',
      'https://c.example/z',
    ]);
  });

  it('省略号不算进链接', () => {
    expect(extractLinks('见 https://a.example/x… 以及 https://b.example/y...')).toEqual(['https://a.example/x', 'https://b.example/y']);
  });

  it('地址里成对的括号保留', () => {
    expect(extractLinks('[维基](https://en.wikipedia.org/wiki/Rust_(programming_language))')).toEqual([
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
    ]);
    expect(extractLinks('（见 https://en.wikipedia.org/wiki/Rust_(programming_language)）')).toEqual([
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
    ]);
  });

  it('带标题的 Markdown 链接只取地址', () => {
    expect(extractLinks('[a](https://a.example/x "标题")')).toEqual(['https://a.example/x']);
  });

  it('代码块和行内代码里的不算', () => {
    const md = '用 `curl https://api.example/v1` 调用：\n```sh\ncurl https://api.example/v2\n```\n文档在 https://docs.example/api';
    expect(extractLinks(md)).toEqual(['https://docs.example/api']);
  });

  it('没有链接时返回空', () => {
    expect(extractLinks('没有链接，只有 ftp://x.example 和 example.com')).toEqual([]);
  });
});

describe('researchUnseen', () => {
  it('只算回答里引用了、这一轮又没见过的', () => {
    const sources = [
      { url: 'https://a.example', status: 'read' as const, cited: true },
      { url: 'https://b.example', status: 'unseen' as const, cited: true },
      { url: 'https://c.example', status: 'snippet' as const, cited: true },
    ];
    expect(researchUnseen({ sources, checks: 0 }).map((s) => s.url)).toEqual(['https://b.example']);
  });
});
