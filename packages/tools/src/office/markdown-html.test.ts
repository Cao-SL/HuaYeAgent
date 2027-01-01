import { describe, expect, it } from 'vitest';
import { markdownToHtml } from './markdown-html';

const body = (md: string): string => /<body>\n([\s\S]*)\n<\/body>/.exec(markdownToHtml(md))![1]!;

describe('markdownToHtml', () => {
  it('完整的文档，标题转义', () => {
    const html = markdownToHtml('正文', { title: '<a> & "b"' });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<title>&lt;a&gt; &amp; &quot;b&quot;</title>');
    expect(html).toContain('size: A4');
  });

  it('各种块和行内元素', () => {
    expect(body('## 标题\n\n**粗***斜*~~删~~`x<y`')).toBe('<h2>标题</h2>\n<p><strong>粗</strong><em>斜</em><del>删</del><code>x&lt;y</code></p>');
    expect(body('2. a\n   - b\n3. c')).toBe('<ol start="2"><li>a<ul><li>b</li></ul></li>\n<li>c</li></ol>');
    expect(body('| a | b |\n|---|--:|\n| 1 | 2 |')).toBe(
      '<table><thead><tr><th>a</th><th class="right">b</th></tr></thead><tbody><tr><td>1</td><td class="right">2</td></tr></tbody></table>',
    );
    expect(body('> 引用\n\n---\n\n```html\n<script>\n```')).toBe(
      '<blockquote><p>引用</p></blockquote>\n<hr>\n<pre><code>&lt;script&gt;</code></pre>',
    );
  });

  it('所有文字都转义，没有活的标签', () => {
    const out = body('<script>alert(1)</script> <img src=x onerror=1>\n\n| <b> |\n|---|\n| <i> |\n\n![<svg>](http://a.com/x.png)');
    expect(out).not.toMatch(/<(script|img|b|i|svg)\b/);
    expect(out).toContain('[图片：&lt;svg&gt;]');
  });

  it('链接只允许 http / https / mailto，属性逃不出引号', () => {
    expect(body('[a](https://x.com/?q=1&r=2)')).toBe('<p><a href="https://x.com/?q=1&amp;r=2">a</a></p>');
    expect(body('[a](mailto:a@b.com)')).toContain('href="mailto:a@b.com"');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'file:///c:/x', '/local', 'vbscript:x', '<java\tscript:alert(1)>']) {
      expect(body(`[点我](${bad})`)).not.toContain('<a');
    }
    expect(body('[a](https://x.com/"onclick="alert(1))')).not.toMatch(/"onclick/);
  });

  it('不引用任何外部资源', () => {
    const html = markdownToHtml('![图](https://a.com/x.png)\n\n正文');
    expect(html).not.toMatch(/<(link|script|img|iframe|object)\b|url\(|@import|\ssrc=/i);
    expect(html).not.toContain('https://');
  });
});
