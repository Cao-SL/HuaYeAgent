import CodeMirror, { EditorState, EditorView, type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { forwardRef, useMemo } from 'react';
import { cn } from '../lib/cn';
import { useResolvedTheme } from '../lib/use-theme';
import { tokenTheme, useLanguageExtension } from './codemirror-shared';

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  /** 语言名 / 别名 / 文件名 / 扩展名，如 'typescript'、'ts'、'main.py' */
  language?: string;
  readOnly?: boolean;
  placeholder?: string;
  /** 高度，默认填满父容器 */
  height?: string;
  minHeight?: string;
  maxHeight?: string;
  lineNumbers?: boolean;
  /** 自动换行 */
  lineWrapping?: boolean;
  autoFocus?: boolean;
  className?: string;
}

/** 基于 CodeMirror 6 的代码编辑器，语言按需懒加载，外观跟随设计 token 与明暗主题。 */
export const CodeEditor = forwardRef<ReactCodeMirrorRef, CodeEditorProps>(function CodeEditor(
  {
    value,
    onChange,
    language,
    readOnly = false,
    placeholder,
    height = '100%',
    minHeight,
    maxHeight,
    lineNumbers = true,
    lineWrapping = false,
    autoFocus,
    className,
  },
  ref,
) {
  const theme = useResolvedTheme();
  const lang = useLanguageExtension(language);
  const extensions = useMemo(
    () => [
      tokenTheme,
      ...(lang ? [lang] : []),
      ...(lineWrapping ? [EditorView.lineWrapping] : []),
      ...(readOnly ? [EditorState.readOnly.of(true)] : []),
    ],
    [lang, lineWrapping, readOnly],
  );

  return (
    <CodeMirror
      ref={ref}
      value={value}
      onChange={onChange}
      theme={theme}
      editable={!readOnly}
      readOnly={readOnly}
      placeholder={placeholder}
      height={height}
      minHeight={minHeight}
      maxHeight={maxHeight}
      autoFocus={autoFocus}
      basicSetup={{
        lineNumbers,
        foldGutter: lineNumbers,
        highlightActiveLine: !readOnly,
        highlightActiveLineGutter: !readOnly,
        tabSize: 2,
      }}
      extensions={extensions}
      className={cn(
        'huaye-cm min-h-0 overflow-hidden',
        // height 只作用在内部 .cm-editor 上；外层不跟着撑满时，编辑器会按全文高度展开并被父级裁掉，滚轮和翻页都失效
        height === '100%' && 'h-full',
        className,
      )}
    />
  );
});
