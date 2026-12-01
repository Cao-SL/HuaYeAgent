import { Check, ChevronsDownUp, ChevronsUpDown, Code, Copy, Eye, TriangleExclamationPoint } from 'lucide-react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { copyText } from '../lib/clipboard';
import { useResolvedTheme } from '../lib/use-theme';
import { useUiStrings } from '../lib/ui-strings';
import { highlightCode } from './highlighter';
import { HtmlPreview } from './html-preview';
import { renderMermaid } from './mermaid-renderer';

export interface CodeBlockProps {
  code: string;
  /** 语言标识（围栏 info string 的第一个词） */
  lang?: string;
  /** 仍在流式输出：只显示纯文本，结束后再高亮/渲染，避免反复重绘闪烁 */
  streaming?: boolean;
  /** 超过多少行时可折叠（默认 24） */
  collapseAfter?: number;
  /** 关闭折叠能力 */
  collapsible?: boolean;
  className?: string;
}

type PreviewKind = 'mermaid' | 'html' | 'svg' | null;

const LANG_LABELS: Record<string, string> = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Bash',
  shell: 'Shell',
  powershell: 'PowerShell',
  ps1: 'PowerShell',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  svg: 'SVG',
  sql: 'SQL',
  md: 'Markdown',
  markdown: 'Markdown',
  yaml: 'YAML',
  yml: 'YAML',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  csharp: 'C#',
  mermaid: 'Mermaid',
  diff: 'Diff',
};

function previewKindOf(lang: string): PreviewKind {
  if (lang === 'mermaid') return 'mermaid';
  if (lang === 'html' || lang === 'htm') return 'html';
  if (lang === 'svg') return 'svg';
  return null;
}

function countLines(code: string): number {
  let n = 1;
  for (let i = 0; i < code.length; i++) if (code.charCodeAt(i) === 10) n++;
  return n;
}

/** 异步高亮；结果与当前代码对应时才使用，否则显示纯文本（布局一致，不会跳动）。 */
function useHighlight(code: string, lang: string, enabled: boolean): string | null {
  const [result, setResult] = useState<{ key: string; html: string | null } | null>(null);
  const key = `${lang}\u0000${code}`;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void highlightCode(code, lang).then((html) => {
      if (!cancelled) setResult({ key: `${lang}\u0000${code}`, html });
    });
    return () => {
      cancelled = true;
    };
  }, [code, lang, enabled]);
  return enabled && result?.key === key ? result.html : null;
}

function HeaderButton({
  onClick,
  children,
  label,
  active,
}: {
  onClick: () => void;
  children: ReactNode;
  label: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-tertiary transition-colors',
        'hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-accent',
        'aria-pressed:bg-surface aria-pressed:text-primary',
        '[&_svg]:size-3.5 [&_svg]:[stroke-width:1.75]',
      )}
    >
      {children}
    </button>
  );
}

function CopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const strings = useUiStrings();
  return (
    <HeaderButton
      label={copied ? strings.copied : strings.copyCode}
      onClick={() => {
        void copyText(code).then((ok) => {
          if (!ok) return;
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
      <span className={cn(copied && 'text-success')}>{copied ? strings.copied : strings.copy}</span>
    </HeaderButton>
  );
}

function MermaidPreview({ code, onError }: { code: string; onError: (message: string) => void }) {
  const theme = useResolvedTheme();
  const [svg, setSvg] = useState<{ key: string; svg: string } | null>(null);
  const key = `${theme}\u0000${code}`;
  const strings = useUiStrings();

  useEffect(() => {
    let cancelled = false;
    renderMermaid(code, theme).then(
      (out) => {
        if (!cancelled) setSvg({ key: `${theme}\u0000${code}`, svg: out });
      },
      (err: unknown) => {
        if (!cancelled) onError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, theme, onError]);

  // 主题切换时保留旧图直到新图就绪，避免高度塌陷
  if (!svg) {
    return (
      <div className="flex h-40 items-center justify-center text-sm text-tertiary">
        <span className="animate-shimmer">{strings.renderingDiagram}</span>
      </div>
    );
  }
  return (
    <div
      className={cn('huaye-mermaid overflow-x-auto bg-surface p-4', svg.key !== key && 'opacity-60')}
      dangerouslySetInnerHTML={{ __html: svg.svg }}
    />
  );
}

/**
 * Markdown 代码块：语言标签 + 复制；Shiki 双主题高亮；长代码折叠；
 * mermaid 渲染为图表，html/svg 可切换到 iframe 预览。
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  lang: langProp,
  streaming = false,
  collapseAfter = 24,
  collapsible = true,
  className,
}: CodeBlockProps) {
  const lang = (langProp ?? '').trim().toLowerCase();
  const kind = previewKindOf(lang);
  const lines = countLines(code);
  const canCollapse = collapsible && !streaming && lines > collapseAfter + 4;

  // 折叠默认值只在挂载时决定：流式中挂载的代码块结束后不自动收起，避免内容突然消失
  const [collapsed, setCollapsed] = useState(() => !streaming && collapsible && lines > collapseAfter + 4);
  const [view, setView] = useState<'preview' | 'code'>(kind === 'mermaid' ? 'preview' : 'code');
  const [mermaidError, setMermaidError] = useState<string | null>(null);

  useEffect(() => setMermaidError(null), [code]);

  const showPreview = !streaming && kind !== null && view === 'preview' && !(kind === 'mermaid' && mermaidError);
  const highlighted = useHighlight(code, lang, !streaming && !showPreview);
  const strings = useUiStrings();
  const label = LANG_LABELS[lang] ?? (lang || strings.code);

  return (
    <div
      className={cn(
        'huaye-code group/code my-4 overflow-hidden rounded-lg border border-border bg-subtle text-primary',
        className,
      )}
    >
      <div className="flex h-9 items-center gap-1 border-b border-border pr-1.5 pl-3.5">
        <span className="min-w-0 truncate text-xs font-medium text-secondary">{label}</span>
        {mermaidError ? (
          <span
            className="ml-2 inline-flex min-w-0 items-center gap-1 truncate text-xs text-warning [&_svg]:size-3.5"
            title={mermaidError}
          >
            <TriangleExclamationPoint strokeWidth={1.75} />
            {strings.diagramFailed}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {kind && !streaming && !(kind === 'mermaid' && mermaidError) ? (
            <div className="mr-1 flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5">
              <HeaderButton label={strings.preview} active={view === 'preview'} onClick={() => setView('preview')}>
                <Eye />
                {strings.preview}
              </HeaderButton>
              <HeaderButton label={strings.code} active={view === 'code'} onClick={() => setView('code')}>
                <Code />
                {strings.code}
              </HeaderButton>
            </div>
          ) : null}
          {canCollapse && !showPreview ? (
            <HeaderButton label={collapsed ? strings.expandCode : strings.collapseCode} onClick={() => setCollapsed((c) => !c)}>
              {collapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
              {collapsed ? strings.expand : strings.collapse}
            </HeaderButton>
          ) : null}
          <CopyButton code={code} />
        </div>
      </div>

      {showPreview && kind === 'mermaid' ? (
        <MermaidPreview code={code} onError={setMermaidError} />
      ) : showPreview && (kind === 'html' || kind === 'svg') ? (
        <HtmlPreview code={code} kind={kind} />
      ) : (
        <div className="relative">
          <div
            className={cn('overflow-x-auto px-4 py-3 text-sm', collapsed && canCollapse && 'overflow-y-hidden')}
            style={collapsed && canCollapse ? { maxHeight: `calc(${collapseAfter} * 1.65em + 24px)` } : undefined}
          >
            {highlighted ? (
              <div dangerouslySetInnerHTML={{ __html: highlighted }} />
            ) : (
              <pre>
                <code>{code}</code>
              </pre>
            )}
          </div>
          {collapsed && canCollapse ? (
            <div className="absolute inset-x-0 bottom-0 flex h-20 items-end justify-center bg-linear-to-t from-subtle via-subtle/85 to-transparent pb-3">
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-xs font-medium text-secondary',
                  'transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-accent',
                )}
              >
                <ChevronsUpDown className="size-3.5" strokeWidth={1.75} />
                {strings.expandAllLines(lines)}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
