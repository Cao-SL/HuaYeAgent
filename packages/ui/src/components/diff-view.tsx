import { MergeView, unifiedMergeView } from '@codemirror/merge';
import CodeMirror, { EditorState, EditorView, getDefaultExtensions } from '@uiw/react-codemirror';
import { memo, useEffect, useMemo, useRef } from 'react';
import { cn } from '../lib/cn';
import { useResolvedTheme } from '../lib/use-theme';
import { tokenTheme, useLanguageExtension } from './codemirror-shared';

export interface DiffViewProps {
  original: string;
  modified: string;
  /** 语言名 / 文件名 / 扩展名 */
  language?: string;
  /** unified：单栏（默认，适合对话内与窄面板）；split：左右并排 */
  mode?: 'unified' | 'split';
  /** 折叠未改动的大段内容 */
  collapseUnchanged?: boolean;
  height?: string;
  className?: string;
}

const COLLAPSE = { margin: 3, minSize: 6 };

/** 只读代码对比视图（@codemirror/merge）。 */
export const DiffView = memo(function DiffView({
  original,
  modified,
  language,
  mode = 'unified',
  collapseUnchanged = true,
  height = '100%',
  className,
}: DiffViewProps) {
  const theme = useResolvedTheme();
  const lang = useLanguageExtension(language);

  if (mode === 'split') {
    return (
      <SplitDiff
        original={original}
        modified={modified}
        lang={lang}
        theme={theme}
        collapseUnchanged={collapseUnchanged}
        height={height}
        className={className}
      />
    );
  }
  return (
    <UnifiedDiff
      original={original}
      modified={modified}
      lang={lang}
      theme={theme}
      collapseUnchanged={collapseUnchanged}
      height={height}
      className={className}
    />
  );
});

interface InnerProps {
  original: string;
  modified: string;
  lang: ReturnType<typeof useLanguageExtension>;
  theme: 'light' | 'dark';
  collapseUnchanged: boolean;
  height: string;
  className?: string;
}

function UnifiedDiff({ original, modified, lang, theme, collapseUnchanged, height, className }: InnerProps) {
  const extensions = useMemo(
    () => [
      tokenTheme,
      EditorView.editable.of(false),
      EditorState.readOnly.of(true),
      unifiedMergeView({
        original,
        mergeControls: false,
        highlightChanges: true,
        gutter: true,
        syntaxHighlightDeletions: true,
        ...(collapseUnchanged ? { collapseUnchanged: COLLAPSE } : {}),
      }),
      ...(lang ? [lang] : []),
    ],
    [original, lang, collapseUnchanged],
  );
  return (
    <CodeMirror
      value={modified}
      theme={theme}
      editable={false}
      readOnly
      height={height}
      basicSetup={{ foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false }}
      extensions={extensions}
      className={cn('huaye-cm min-h-0 overflow-hidden', className)}
    />
  );
}

function SplitDiff({ original, modified, lang, theme, collapseUnchanged, height, className }: InnerProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  // MergeView 没有 React 封装，直接在宿主节点上创建；任一输入变化时整体重建（diff 视图只读，重建成本可接受）
  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    const extensions = [
      ...getDefaultExtensions({
        theme,
        editable: false,
        readOnly: true,
        basicSetup: { foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false },
      }),
      tokenTheme,
      ...(lang ? [lang] : []),
    ];
    const view = new MergeView({
      a: { doc: original, extensions },
      b: { doc: modified, extensions },
      parent,
      highlightChanges: true,
      gutter: true,
      ...(collapseUnchanged ? { collapseUnchanged: COLLAPSE } : {}),
    });
    return () => view.destroy();
  }, [original, modified, lang, theme, collapseUnchanged]);

  return (
    <div
      ref={hostRef}
      className={cn('huaye-cm min-h-0 overflow-auto bg-surface [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-l [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-border', className)}
      style={{ height }}
    />
  );
}
