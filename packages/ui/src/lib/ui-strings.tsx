import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';

/**
 * 组件库内置的界面文案。packages/ui 不依赖应用的 i18n（包边界禁止反向依赖 apps/*），
 * 由应用在根部用 UiStringsProvider 注入当前语言的文案；未注入时使用中文默认值。
 */
export interface UiStrings {
  /** 未传 title / aria-label 的对话框给读屏用的隐藏标题 */
  dialog: string;
  close: string;
  undo: string;
  imagePreview: string;
  progress: string;
  loading: string;
  selectPlaceholder: string;
  copy: string;
  copied: string;
  copyCode: string;
  code: string;
  preview: string;
  expand: string;
  collapse: string;
  expandCode: string;
  collapseCode: string;
  expandAllLines: (lines: number) => string;
  renderingDiagram: string;
  diagramFailed: string;
  htmlPreview: string;
  svgPreview: string;
  commandPalette: string;
  commandPlaceholder: string;
  commandEmpty: string;
  commandSelect: string;
  commandRun: string;
  diffAddComment: string;
  diffCommentPlaceholder: string;
  diffCommentSave: string;
  diffCommentCancel: string;
  diffCommentEdit: string;
  diffCommentDelete: string;
  /** 评论块的名称：评论的是新内容的第几行 */
  diffCommentOnLine: (line: number) => string;
  /** 同上，旧文件里的行（被删除或修改前） */
  diffCommentOnOriginal: (line: number) => string;
  /** 差异里折叠起来的未改动部分 */
  diffUnchangedLines: (lines: number) => string;
}

export const DEFAULT_UI_STRINGS: UiStrings = {
  dialog: '对话框',
  close: '关闭',
  undo: '撤销',
  imagePreview: '图片预览',
  progress: '进度',
  loading: '加载中',
  selectPlaceholder: '请选择',
  copy: '复制',
  copied: '已复制',
  copyCode: '复制代码',
  code: '代码',
  preview: '预览',
  expand: '展开',
  collapse: '收起',
  expandCode: '展开代码',
  collapseCode: '收起代码',
  expandAllLines: (lines) => `展开全部 ${lines} 行`,
  renderingDiagram: '正在渲染图表…',
  diagramFailed: '图表渲染失败，已显示源码',
  htmlPreview: 'HTML 预览',
  svgPreview: 'SVG 预览',
  commandPalette: '命令面板',
  commandPlaceholder: '搜索命令、会话或设置…',
  commandEmpty: '没有找到匹配的结果',
  commandSelect: '选择',
  commandRun: '执行',
  diffAddComment: '添加评论',
  diffCommentPlaceholder: '写评论，Enter 添加，Shift+Enter 换行',
  diffCommentSave: '保存',
  diffCommentCancel: '取消',
  diffCommentEdit: '编辑',
  diffCommentDelete: '删除',
  diffCommentOnLine: (line) => `第 ${line} 行的评论`,
  diffCommentOnOriginal: (line) => `原第 ${line} 行的评论`,
  diffUnchangedLines: (lines) => `${lines} 行没有改动`,
};

const UiStringsContext = createContext<UiStrings>(DEFAULT_UI_STRINGS);

// toastUndo 这类命令式 API 不在组件树里，读不到 context，只能读这份模块级副本
let current: UiStrings = DEFAULT_UI_STRINGS;

export function getUiStrings(): UiStrings {
  return current;
}

export function UiStringsProvider({
  strings,
  children,
}: {
  strings: Partial<UiStrings>;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ ...DEFAULT_UI_STRINGS, ...strings }), [strings]);
  useEffect(() => {
    current = value;
  }, [value]);
  return <UiStringsContext.Provider value={value}>{children}</UiStringsContext.Provider>;
}

export function useUiStrings(): UiStrings {
  return useContext(UiStringsContext);
}
