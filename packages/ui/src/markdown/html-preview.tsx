import { memo, useMemo } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface HtmlPreviewProps {
  /** HTML 文档 / 片段，或 SVG 源码 */
  code: string;
  kind?: 'html' | 'svg';
  /** 初始高度（px），用户可拖拽右下角调整；`fill` 时忽略 */
  height?: number;
  /** 填满父容器高度（文件面板预览），不显示拖拽手柄 */
  fill?: boolean;
  /**
   * 是否允许页面脚本，默认允许（对话里的 Artifacts 是用户让模型生成的）。
   * 来源不明的 HTML（项目文件）应关掉：iframe 不给 allow-scripts，并注入严格 CSP 禁止联网加载脚本。
   */
  allowScripts?: boolean;
  /** 相对路径资源的基准地址（如项目文件所在目录），只在禁用脚本时生效 */
  baseHref?: string;
  className?: string;
  title?: string;
}

function wrapSvg(svg: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}svg{max-width:100%;max-height:100%;height:auto}</style></head><body>${svg}</body></html>`;
}

/** 静态预览的 CSP：只放行图片、样式、字体，脚本 / 连接 / 表单一律禁止 */
const STATIC_CSP =
  "default-src 'none'; img-src data: blob: huaye-file: https: http:; media-src data: huaye-file: https: http:; style-src 'unsafe-inline' https: http:; font-src data: https: http:; form-action 'none'";

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * 把 CSP 与 base 插进 <head> 开头：插在 doctype 之前会让页面进入怪异模式，
 * 插在页面自己的 meta / base 之后又会被它们抢先生效。
 */
export function injectStaticHead(html: string, baseHref?: string): string {
  // target=_blank 配合 sandbox 不给 allow-popups：页面里的链接点了不会在预览框里跳走
  // 页面没写背景时 iframe 是透明的，暗色主题下黑字落在深色底上看不清；按浏览器默认给白纸黑字。
  // :where() 优先级为 0，页面自己的任何 html / body 背景都能覆盖
  const head =
    `<meta http-equiv="Content-Security-Policy" content="${STATIC_CSP}">` +
    `<base${baseHref ? ` href="${escapeAttr(baseHref)}"` : ''} target="_blank">` +
    '<style>:where(html){color-scheme:light;background:Canvas;color:CanvasText}</style>';
  const headTag = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headTag) return html.slice(0, headTag.index + headTag[0].length) + head + html.slice(headTag.index + headTag[0].length);
  const htmlTag = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlTag) return html.slice(0, htmlTag.index + htmlTag[0].length) + `<head>${head}</head>` + html.slice(htmlTag.index + htmlTag[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + head + html.slice(doctype[0].length);
  return head + html;
}

/**
 * Artifacts 轻量实现（PRD F2.9）：在 sandbox iframe 中渲染。
 * 不给 allow-same-origin：脚本即使能运行，也拿不到宿主的 DOM、存储与 preload 暴露的 API。
 */
export const HtmlPreview = memo(function HtmlPreview({
  code,
  kind = 'html',
  height = 360,
  fill = false,
  allowScripts = true,
  baseHref,
  className,
  title,
}: HtmlPreviewProps) {
  const srcDoc = useMemo(() => {
    const doc = kind === 'svg' ? wrapSvg(code) : code;
    return allowScripts ? doc : injectStaticHead(doc, baseHref);
  }, [code, kind, allowScripts, baseHref]);
  const strings = useUiStrings();
  return (
    <div className={cn('overflow-hidden bg-surface', fill ? 'size-full' : 'resize-y', className)} style={fill ? undefined : { height }}>
      <iframe
        title={title ?? (kind === 'svg' ? strings.svgPreview : strings.htmlPreview)}
        sandbox={allowScripts ? 'allow-scripts' : ''}
        srcDoc={srcDoc}
        referrerPolicy="no-referrer"
        className="block size-full border-0"
      />
    </div>
  );
});
