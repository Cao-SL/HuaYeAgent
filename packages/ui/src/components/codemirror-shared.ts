import { languages } from '@codemirror/language-data';
import { EditorView, Prec, type Extension } from '@uiw/react-codemirror';
import { useEffect, useState } from 'react';

type LanguageDescription = (typeof languages)[number];

/**
 * 按语言名、别名、文件名或扩展名查找 CodeMirror 语言描述。
 * 例：'typescript'、'ts'、'src/app.tsx'、'Dockerfile'。
 */
export function findLanguage(nameOrPath: string): LanguageDescription | undefined {
  const q = nameOrPath.trim().toLowerCase();
  if (!q) return undefined;
  const base = q.split(/[\\/]/).pop() ?? q;
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : base;
  return (
    languages.find((l) => l.name.toLowerCase() === q || l.alias.includes(q)) ??
    languages.find((l) => l.filename?.test(base)) ??
    languages.find((l) => l.extensions.includes(ext))
  );
}

/** 懒加载语言支持；语言包按需分块下载，未识别时返回 null（纯文本）。 */
export function useLanguageExtension(language: string | undefined): Extension | null {
  const [loaded, setLoaded] = useState<{ key: string; ext: Extension } | null>(null);
  const key = language ?? '';
  useEffect(() => {
    if (!language) return;
    const desc = findLanguage(language);
    if (!desc) return;
    if (desc.support) {
      setLoaded({ key: language, ext: desc.support });
      return;
    }
    let cancelled = false;
    desc.load().then(
      (support) => {
        if (!cancelled) setLoaded({ key: language, ext: support });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [language]);
  return loaded && loaded.key === key ? loaded.ext : null;
}

/**
 * 编辑器外观跟随设计 token。语法色由 @uiw 的 light / dark 主题提供，
 * 这里以最高优先级覆盖背景、行号、选区、光标等「界面」部分，使其与应用其他表面一致。
 */
export const tokenTheme: Extension = Prec.highest(
  EditorView.theme({
    '&': {
      backgroundColor: 'var(--bg-surface)',
      color: 'var(--text-primary)',
      height: '100%',
    },
    '.cm-content': { caretColor: 'var(--accent)', padding: '8px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
      { backgroundColor: 'var(--selection) !important' },
    '.cm-gutters': {
      backgroundColor: 'var(--bg-surface)',
      color: 'var(--text-tertiary)',
      border: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 16px' },
    '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 70%, transparent)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-secondary)' },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--bg-subtle)',
      border: '1px solid var(--border)',
      color: 'var(--text-secondary)',
      borderRadius: 'var(--radius-control)',
      padding: '0 6px',
    },
    '.cm-matchingBracket': { backgroundColor: 'var(--accent-soft) !important', outline: 'none' },
    '.cm-searchMatch': { backgroundColor: 'var(--warning-soft)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--warning) 30%, transparent)' },
    '.cm-tooltip': {
      backgroundColor: 'var(--bg-surface)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-button)',
      boxShadow: 'var(--shadow-popover)',
      color: 'var(--text-primary)',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--bg-subtle)',
      color: 'var(--text-primary)',
    },
    '.cm-panels': {
      backgroundColor: 'var(--bg-app)',
      color: 'var(--text-primary)',
      borderColor: 'var(--border)',
    },
    '.cm-panels input, .cm-panels button': { fontFamily: 'var(--font-ui)' },
    // —— Diff（@codemirror/merge）——
    '.cm-insertedLine, &.cm-merge-b .cm-changedLine': { backgroundColor: 'var(--success-soft) !important' },
    '.cm-deletedChunk, &.cm-merge-a .cm-changedLine': { backgroundColor: 'var(--danger-soft) !important' },
    '&.cm-merge-b .cm-changedText, .cm-insertedLine .cm-changedText': {
      background: 'color-mix(in srgb, var(--success) 26%, transparent) !important',
      borderRadius: '2px',
    },
    '&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText': {
      background: 'color-mix(in srgb, var(--danger) 26%, transparent) !important',
      borderRadius: '2px',
    },
    '.cm-changeGutter': { width: '3px', paddingLeft: '0' },
    '&.cm-merge-b .cm-changedLineGutter, .cm-insertedLineGutter': { background: 'var(--success)' },
    '&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': { background: 'var(--danger)' },
    '.cm-collapsedLines': {
      backgroundColor: 'var(--bg-subtle)',
      color: 'var(--text-tertiary)',
      fontFamily: 'var(--font-ui)',
      fontSize: '12px',
      padding: '4px 16px',
    },
  }),
);
