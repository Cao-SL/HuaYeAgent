/** Markdown → 打印用的 HTML（再由宿主打印成 PDF） */
import type { HtmlOptions } from './index';
import { imageText, parseMarkdown, type Align, type Block, type Inline } from './markdown';
import { safeUrl } from './text';
import { escapeXml } from './xml';

// 全部内嵌：打印的窗口不联网，页面也不该引用外部的东西
const STYLE = `
@page { size: A4; margin: 20mm 18mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #1f2328; background: #fff; font: 11pt/1.7 "Segoe UI", "Helvetica Neue", Arial, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif; overflow-wrap: break-word; }
h1, h2, h3, h4, h5, h6 { margin: 1.4em 0 0.6em; line-height: 1.35; font-weight: 600; page-break-after: avoid; break-after: avoid; }
h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13.5pt; } h4 { font-size: 12pt; } h5, h6 { font-size: 11pt; }
h6 { color: #59636e; }
body > :first-child { margin-top: 0; }
p { margin: 0 0 0.8em; orphans: 2; widows: 2; }
ul, ol { margin: 0 0 0.8em; padding-left: 2em; }
li { margin: 0.2em 0; }
li > ul, li > ol { margin: 0.2em 0; }
table { width: 100%; margin: 0 0 1em; border-collapse: collapse; font-size: 10pt; line-height: 1.5; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; break-inside: avoid; }
th, td { padding: 5pt 7pt; border: 0.75pt solid #c9d1d9; text-align: left; vertical-align: top; }
th { background: #f3f5f7; font-weight: 600; }
.center { text-align: center; } .right { text-align: right; }
code, pre { font-family: Consolas, "Cascadia Mono", Menlo, "Courier New", "Microsoft YaHei", "PingFang SC", monospace; }
code { padding: 0.1em 0.3em; font-size: 0.9em; background: #f3f5f7; border-radius: 3pt; }
pre { margin: 0 0 1em; padding: 8pt 10pt; font-size: 9pt; line-height: 1.5; background: #f3f5f7; border-radius: 4pt; white-space: pre-wrap; overflow-wrap: anywhere; page-break-inside: avoid; break-inside: avoid; }
pre code { padding: 0; font-size: inherit; background: none; }
blockquote { margin: 0 0 1em; padding: 0.1em 0 0.1em 12pt; border-left: 3pt solid #c9d1d9; color: #59636e; }
blockquote > :last-child { margin-bottom: 0; }
hr { margin: 1.4em 0; border: 0; border-top: 0.75pt solid #c9d1d9; }
a { color: #0b57d0; text-decoration: underline; }
`;

const TAGS = { strong: 'strong', em: 'em', del: 'del' } as const;

function inline(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
          return escapeXml(n.text);
        case 'code':
          return `<code>${escapeXml(n.text)}</code>`;
        case 'break':
          return '<br>';
        case 'image':
          return escapeXml(imageText(n.alt));
        case 'link': {
          const url = safeUrl(n.href);
          return url ? `<a href="${escapeXml(url)}">${inline(n.children)}</a>` : inline(n.children);
        }
        default:
          return `<${TAGS[n.type]}>${inline(n.children)}</${TAGS[n.type]}>`;
      }
    })
    .join('');
}

function cells(tag: 'th' | 'td', row: readonly Inline[][], align: readonly Align[]): string {
  return `<tr>${row
    .map((c, i) => {
      const a = align[i];
      return `<${tag}${a === 'center' || a === 'right' ? ` class="${a}"` : ''}>${inline(c)}</${tag}>`;
    })
    .join('')}</tr>`;
}

/** 列表项里只有一段文字时不套 <p>，否则每一项之间都会空一行 */
function item(content: readonly Block[]): string {
  const [first, ...rest] = content;
  if (first?.type === 'paragraph' && rest.every((b) => b.type === 'list')) return `<li>${inline(first.children)}${blocks(rest)}</li>`;
  return `<li>${blocks(content)}</li>`;
}

function blocks(content: readonly Block[]): string {
  return content
    .map((b) => {
      switch (b.type) {
        case 'heading':
          return `<h${b.level}>${inline(b.children)}</h${b.level}>`;
        case 'paragraph':
          return `<p>${inline(b.children)}</p>`;
        case 'code':
          return `<pre><code>${escapeXml(b.text)}</code></pre>`;
        case 'quote':
          return `<blockquote>${blocks(b.children)}</blockquote>`;
        case 'rule':
          return '<hr>';
        case 'list': {
          const items = b.items.map(item).join('\n');
          return b.ordered ? `<ol${b.start === 1 ? '' : ` start="${b.start}"`}>${items}</ol>` : `<ul>${items}</ul>`;
        }
        case 'table': {
          const body = b.rows.map((r) => cells('td', r, b.align)).join('\n');
          return `<table><thead>${cells('th', b.header, b.align)}</thead><tbody>${body}</tbody></table>`;
        }
      }
    })
    .join('\n');
}

export function markdownToHtml(markdown: string, opts: HtmlOptions = {}): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeXml(opts.title ?? '')}</title>
<style>${STYLE}</style>
</head>
<body>
${blocks(parseMarkdown(markdown))}
</body>
</html>
`;
}
