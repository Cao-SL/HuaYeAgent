import { memo, useMemo } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface HtmlPreviewProps {
  /** HTML 文档 / 片段，或 SVG 源码 */
  code: string;
  kind?: 'html' | 'svg';
  /** 初始高度（px），用户可拖拽右下角调整 */
  height?: number;
  className?: string;
  title?: string;
}

function wrapSvg(svg: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}svg{max-width:100%;max-height:100%;height:auto}</style></head><body>${svg}</body></html>`;
}

/**
 * Artifacts 轻量实现（PRD F2.9）：在 sandbox="allow-scripts" 的 iframe 中渲染。
 * 不给 allow-same-origin：脚本可以运行，但拿不到宿主的 DOM、存储与 preload 暴露的 API。
 */
export const HtmlPreview = memo(function HtmlPreview({ code, kind = 'html', height = 360, className, title }: HtmlPreviewProps) {
  const srcDoc = useMemo(() => (kind === 'svg' ? wrapSvg(code) : code), [code, kind]);
  const strings = useUiStrings();
  return (
    <div className={cn('resize-y overflow-hidden bg-surface', className)} style={{ height }}>
      <iframe
        title={title ?? (kind === 'svg' ? strings.svgPreview : strings.htmlPreview)}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        referrerPolicy="no-referrer"
        className="block size-full border-0"
      />
    </div>
  );
});
