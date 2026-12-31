import { MergeView, unifiedMergeView } from '@codemirror/merge';
import CodeMirror, { EditorState, EditorView, getDefaultExtensions, type Extension } from '@uiw/react-codemirror';
import { memo, useEffect, useMemo, useRef } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings, type UiStrings } from '../lib/ui-strings';
import { useResolvedTheme } from '../lib/use-theme';
import { tokenTheme, useLanguageExtension } from './codemirror-shared';
import { diffComments, syncDiffComments, type DiffComment, type DiffCommentHandlers } from './diff-comments';

export type { DiffComment } from './diff-comments';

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
  /** 行内评论。内容由调用方保存，变化时只更新评论，不重建编辑器 */
  comments?: DiffComment[];
  /** 传了才显示行首的「+」和评论框 */
  onAddComment?(c: { side: 'original' | 'modified'; line: number; lineText: string; text: string }): void;
  onEditComment?(id: string, text: string): void;
  onDeleteComment?(id: string): void;
}

const COLLAPSE = { margin: 3, minSize: 6 };
const NO_COMMENTS: DiffComment[] = [];
// 放在组件外：每次渲染都传新对象的话，react-codemirror 会跟着重新配置一遍编辑器
const BASIC_SETUP = { foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false };

/** 只读代码对比视图（@codemirror/merge）。 */
export const DiffView = memo(function DiffView({
  original,
  modified,
  language,
  mode = 'unified',
  collapseUnchanged = true,
  height = '100%',
  className,
  comments,
  onAddComment,
  onEditComment,
  onDeleteComment,
}: DiffViewProps) {
  const theme = useResolvedTheme();
  const lang = useLanguageExtension(language);
  const strings = useUiStrings();
  const handlers = useRef<DiffCommentHandlers>({});
  handlers.current = { onAdd: onAddComment, onEdit: onEditComment, onDelete: onDeleteComment };
  const canAdd = !!onAddComment;
  const enabled = canAdd || !!comments;
  const commenting = useMemo(() => (enabled ? { canAdd, strings, handlers } : null), [enabled, canAdd, strings]);
  // CodeMirror 的折叠条文案是英文模板，「$」处填行数：换成当前语言的说法
  const phrases = useMemo(() => EditorState.phrases.of({ '$ unchanged lines': strings.diffUnchangedLines(NaN).replace('NaN', '$') }), [strings]);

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
        commenting={commenting}
        comments={comments ?? NO_COMMENTS}
        phrases={phrases}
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
      commenting={commenting}
      comments={comments ?? NO_COMMENTS}
      phrases={phrases}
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
  /** null：不带评论功能 */
  commenting: { canAdd: boolean; strings: UiStrings; handlers: { readonly current: DiffCommentHandlers } } | null;
  comments: DiffComment[];
  phrases: Extension;
}

function UnifiedDiff({ original, modified, lang, theme, collapseUnchanged, height, className, commenting, comments, phrases }: InnerProps) {
  const viewRef = useRef<EditorView | null>(null);
  const commentExtension = useMemo(() => (commenting ? diffComments({ layout: 'unified', ...commenting }) : null), [commenting]);
  const extensions = useMemo(
    () => [
      tokenTheme,
      phrases,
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
      ...(commentExtension ? [commentExtension] : []),
    ],
    [original, lang, collapseUnchanged, commentExtension, phrases],
  );

  // 换了内容或扩展后折叠区域会重新生成，所以不只在评论变化时同步，否则带评论的行又被折起来
  useEffect(() => {
    if (commentExtension && viewRef.current) syncDiffComments([viewRef.current], comments);
  }, [comments, commentExtension, extensions, modified]);

  return (
    <CodeMirror
      value={modified}
      theme={theme}
      editable={false}
      readOnly
      height={height}
      basicSetup={BASIC_SETUP}
      extensions={extensions}
      onCreateEditor={(view) => {
        viewRef.current = view;
        if (commentExtension) syncDiffComments([view], comments);
      }}
      className={cn('huaye-cm min-h-0 overflow-hidden', className)}
    />
  );
}

function SplitDiff({ original, modified, lang, theme, collapseUnchanged, height, className, commenting, comments, phrases }: InnerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<MergeView | null>(null);

  // MergeView 没有 React 封装，直接在宿主节点上创建；任一输入变化时整体重建（diff 视图只读，重建成本可接受）
  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    const extensions = [
      ...getDefaultExtensions({
        theme,
        editable: false,
        readOnly: true,
        basicSetup: BASIC_SETUP,
      }),
      tokenTheme,
      phrases,
      ...(lang ? [lang] : []),
    ];
    const view = new MergeView({
      a: { doc: original, extensions: commenting ? [extensions, diffComments({ layout: 'original', ...commenting })] : extensions },
      b: { doc: modified, extensions: commenting ? [extensions, diffComments({ layout: 'modified', ...commenting })] : extensions },
      parent,
      highlightChanges: true,
      gutter: true,
      ...(collapseUnchanged ? { collapseUnchanged: COLLAPSE } : {}),
    });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [original, modified, lang, theme, collapseUnchanged, commenting, phrases]);

  // 依赖里带上会触发重建的那些值：重建出来的编辑器里还没有评论
  useEffect(() => {
    const view = viewRef.current;
    if (view && commenting) syncDiffComments([view.a, view.b], comments);
  }, [comments, original, modified, lang, theme, collapseUnchanged, commenting]);

  return (
    <div
      ref={hostRef}
      className={cn('huaye-cm min-h-0 overflow-auto bg-surface [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-l [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-border', className)}
      style={{ height }}
    />
  );
}
