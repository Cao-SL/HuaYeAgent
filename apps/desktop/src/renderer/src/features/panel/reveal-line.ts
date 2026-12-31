import type { ComponentRef } from 'react';
import type { CodeEditor } from '@huaye/ui';

export type CodeEditorView = NonNullable<ComponentRef<typeof CodeEditor>['view']>;

/** 选中第 line 行（从 1 数起）并滚动到视图中间。超出文件长度时落到最后一行 */
export function revealLine(view: CodeEditorView, line: number): void {
  const { doc } = view.state;
  const { from, to } = doc.line(Math.min(Math.max(1, Math.trunc(line)), doc.lines));
  // 选中整行当作高亮：没有焦点时也看得见，点一下别处就消失。光标停在行首，长行不会横向滚走
  view.dispatch({ selection: { anchor: to, head: from }, scrollIntoView: true });
  // scrollIntoView 只保证看得见，常常贴着边；等编辑器量过行高再挪到中间，好看到上下文
  view.requestMeasure({
    read: (v) => v.lineBlockAt(from).top - v.scrollDOM.clientHeight / 2,
    write: (top, v) => {
      v.scrollDOM.scrollTop = top;
    },
  });
}
