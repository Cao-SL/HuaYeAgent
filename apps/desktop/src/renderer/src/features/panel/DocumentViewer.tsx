import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ExternalLink, Info, RefreshCw } from 'lucide-react';
import { Button, EmptyState, IconButton, Markdown, ScrollArea, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, cn } from '@huaye/ui';
import { columnName, type CellValue, type DocumentPreview, type SheetData } from '@huaye/shared';
import { api, onEvent } from '../../lib/api';
import { useIsRemoteProject } from '../../stores/app';
import { useT } from '../../i18n';
import { useFileLink } from './FilePreview';
import { previewKind, samePath } from './preview-kind';
import { DetailHeader, FileIcon, attempt, errMsg } from './shared';
import { ROW_HEIGHT, columnWidths, formatCell, shownCols, shownPart, visibleRows } from './sheet-view';

export type DocumentState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; preview: DocumentPreview };

/** 文件面板里的 Word / Excel（只读预览）和老格式 Office 文件（只有说明） */
export function DocumentViewer({ projectId, path, onBack }: { projectId: string; path: string; onBack: () => void }): ReactElement {
  const legacy = previewKind(path) === 'legacy';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {legacy ? (
        <>
          <DetailHeader path={path} onBack={onBack} />
          <LegacyNotice projectId={projectId} path={path} />
        </>
      ) : (
        <LoadedDocument projectId={projectId} path={path} onBack={onBack} />
      )}
    </div>
  );
}

function LoadedDocument({ projectId, path, onBack }: { projectId: string; path: string; onBack: () => void }): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  const [state, setState] = useState<DocumentState>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  const [reading, setReading] = useState(true);

  useEffect(
    () =>
      onEvent('files:changed', (e) => {
        if (e.projectId === projectId && (e.paths.length === 0 || e.paths.some((p) => samePath(p, path)))) setVersion((v) => v + 1);
      }),
    [projectId, path],
  );

  useEffect(() => {
    let cancelled = false;
    setReading(true);
    // 文件变了重新读取时保留旧内容，直到新的就绪：AI 连续改同一个文件时不会反复闪成骨架屏
    api.files
      .previewDocument(projectId, path)
      .then((preview) => {
        // 几十万字的文档渲染要一会儿：放进过渡里分片做，期间界面不卡住
        if (!cancelled) startTransition(() => setState({ status: 'ready', preview }));
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ status: 'error', message: errMsg(e) });
      })
      .finally(() => {
        if (!cancelled) setReading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, path, version]);

  return (
    <>
      <DetailHeader path={path} onBack={onBack}>
        {/* 远程没有文件监听，别处改的要自己点 */}
        {remote && <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} loading={reading} onClick={() => setVersion((v) => v + 1)} />}
      </DetailHeader>
      <DocumentContent projectId={projectId} path={path} state={state} />
    </>
  );
}

interface FileRef {
  projectId: string;
  path: string;
}

/** 远程的文件不在这台电脑上，没有「用默认程序打开」 */
function OpenDefault({ projectId, path, size, variant }: FileRef & { size?: 'sm'; variant?: 'ghost' }): ReactElement | null {
  const t = useT();
  if (useIsRemoteProject(projectId)) return null;
  return (
    <Button size={size} variant={variant} icon={<ExternalLink />} onClick={() => void attempt(() => api.files.open(projectId, path))}>
      {t('preview.openDefault')}
    </Button>
  );
}

export function LegacyNotice({ projectId, path }: FileRef): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  return (
    <EmptyState
      className="flex-1"
      icon={<FileIcon name={path} />}
      title={t('documents.legacy')}
      // 演示文稿没有能在面板里看的新格式，不能劝人另存为 Word
      description={t(/\.ppt$/i.test(path) ? (remote ? 'remote.legacy.slides' : 'documents.legacy.slides') : 'documents.legacy.desc')}
      action={remote ? undefined : <OpenDefault projectId={projectId} path={path} />}
    />
  );
}

export function DocumentContent({ projectId, path, state }: FileRef & { state: DocumentState }): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  if (state.status === 'loading') {
    return (
      <div role="status" aria-label={t('common.loading')} className="flex flex-col gap-2 p-3">
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-3 w-3/4" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState
        role="alert"
        className="flex-1"
        icon={<FileIcon name={path} />}
        title={t('documents.loadFailed')}
        description={state.message}
        action={remote ? undefined : <OpenDefault projectId={projectId} path={path} />}
      />
    );
  }
  return state.preview.kind === 'docx' ? (
    <WordPreview projectId={projectId} path={path} markdown={state.preview.markdown} truncated={state.preview.truncated} />
  ) : (
    <ExcelPreview projectId={projectId} path={path} sheets={state.preview.sheets} />
  );
}

/** 内容上方的一行说明。窄面板里换行而不是截断：被截掉的正好是要紧的后半句 */
function NoteBar({ projectId, path, icon, children }: FileRef & { icon?: ReactNode; children: ReactNode }): ReactElement {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-xs text-tertiary">
      {icon}
      <p role="note" className="min-w-0 flex-1 tabular-nums">
        {children}
      </p>
      <OpenDefault projectId={projectId} path={path} size="sm" variant="ghost" />
    </div>
  );
}

const noImage = (): undefined => undefined;

function WordPreview({ projectId, path, markdown, truncated }: FileRef & { markdown: string; truncated: boolean }): ReactElement {
  const t = useT();
  const onLinkClick = useFileLink(path);
  return (
    <>
      <NoteBar projectId={projectId} path={path} icon={<Info className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />}>
        {t('documents.word.note')}
        {truncated ? <span className="text-secondary"> {t('documents.word.truncated')}</span> : null}
      </NoteBar>
      {markdown.trim() ? (
        <ScrollArea
          role="region"
          aria-label={t('documents.word.label')}
          tabIndex={0}
          className="selectable flex-1 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
        >
          <div className="mx-auto max-w-3xl px-5 py-4">
            {/* 文件来源不明：正文里写着图片地址也不去加载，否则打开文档就会被对方知道 */}
            <Markdown content={markdown} resolveImage={noImage} onLinkClick={onLinkClick} />
          </div>
        </ScrollArea>
      ) : (
        <EmptyState className="flex-1" icon={<FileIcon name={path} />} title={t('documents.word.empty')} description={t('documents.word.empty.desc')} />
      )}
    </>
  );
}

function ExcelPreview({ projectId, path, sheets }: FileRef & { sheets: SheetData[] }): ReactElement {
  const t = useT();
  // 记名字不记序号：AI 重新生成文件后，前面多了一个工作表也还停在原来那个上
  const [picked, setPicked] = useState<string | null>(null);
  const index = Math.max(
    0,
    sheets.findIndex((s) => s.name === picked),
  );
  const sheet = sheets[index];

  if (!sheet) {
    return (
      <EmptyState className="flex-1" icon={<FileIcon name={path} />} title={t('documents.sheet.none')} action={<OpenDefault projectId={projectId} path={path} />} />
    );
  }
  const note = (
    <NoteBar projectId={projectId} path={path}>
      <SheetSize sheet={sheet} />
    </NoteBar>
  );
  if (sheets.length === 1) {
    return (
      <>
        {note}
        <SheetBody sheet={sheet} path={path} />
      </>
    );
  }
  return (
    // 值用序号：它会拼进元素 id，而工作表名里可以有空格，带空格的 id 没法被 aria-labelledby 引用
    <Tabs value={String(index)} onValueChange={(v) => setPicked(sheets[Number(v)]?.name ?? null)} className="flex min-h-0 flex-1 flex-col">
      {note}
      {/* 里面的表格自己可以聚焦，这一层不再占一个 Tab 位 */}
      <TabsContent key={index} value={String(index)} tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
        <SheetBody sheet={sheet} path={path} />
      </TabsContent>
      <ScrollArea orientation="horizontal" className="flex h-10 shrink-0 items-center border-t border-border px-2">
        <TabsList size="sm" aria-label={t('documents.sheets')} className="shrink-0">
          {sheets.map((s, i) => (
            <TabsTrigger key={i} value={String(i)} title={s.name} className="shrink-0">
              <span className="max-w-40 truncate">{s.name}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </ScrollArea>
    </Tabs>
  );
}

function SheetSize({ sheet }: { sheet: SheetData }): ReactElement | null {
  const t = useT();
  if (isEmpty(sheet)) return null;
  const { rows, cols } = shownPart(sheet);
  let part: string | undefined;
  if (rows !== null && cols !== null) part = t('documents.sheet.firstBoth', { rows, cols });
  else if (rows !== null) part = t('documents.sheet.firstRows', { rows });
  else if (cols !== null) part = t('documents.sheet.firstCols', { cols });
  return (
    <>
      {t('documents.sheet.size', {
        rows: t('documents.sheet.rows', { count: sheet.rowCount }),
        cols: t('documents.sheet.cols', { count: sheet.colCount }),
      })}
      {part ? <span className="text-secondary"> · {part}</span> : null}
    </>
  );
}

const isEmpty = (sheet: SheetData): boolean => sheet.rows.length === 0 || shownCols(sheet) === 0;

function SheetBody({ sheet, path }: { sheet: SheetData; path: string }): ReactElement {
  const t = useT();
  if (isEmpty(sheet)) return <EmptyState className="flex-1" icon={<FileIcon name={path} />} title={t('documents.sheet.empty')} />;
  return <SheetTable sheet={sheet} />;
}

/** 首次渲染还量不到容器多高，先按常见的面板高度给，挂载后立刻按实际高度改 */
const INITIAL_HEIGHT = 800;

const headCell = 'border-r border-b border-border bg-subtle px-2 font-medium text-tertiary tabular-nums';

/**
 * 只渲染看得见的行。500 行 × 50 列全部渲染时，单是浏览器排版就要约 0.5 秒，
 * 切换工作表、AI 每改一次文件都会卡一下；列最多 50，不再按列裁剪。
 *
 * 仍然用原生 table：行列标题（th scope）读屏都认得；没渲染的行用 aria-rowcount / aria-rowindex 告诉它。
 */
function SheetTable({ sheet }: { sheet: SheetData }): ReactElement {
  const t = useT();
  const { rows, startRow } = sheet;
  const cols = shownCols(sheet);
  const scroller = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState(() => visibleRows(0, INITIAL_HEIGHT, rows.length));

  const update = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const next = visibleRows(el.scrollTop, el.clientHeight, rows.length);
    setRange((cur) => (cur.from === next.from && cur.to === next.to ? cur : next));
  }, [rows.length]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [update]);

  const widths = useMemo(() => columnWidths(rows, cols), [rows, cols]);
  const numberWidth = Math.max(3, String(startRow + rows.length - 1).length);
  // ch 是一个数字的宽度；后面加的是单元格左右的内边距（px-2）和边线
  const css = (ch: number, columns = 1): string => `calc(${ch}ch + ${columns} * (var(--spacing) * 4 + 1px))`;
  // 文件变短后，在下一次滚动事件到来之前 range 可能还指着已经没有的行
  const to = Math.min(range.to, rows.length);
  const from = Math.min(range.from, to);

  return (
    <div
      ref={scroller}
      role="region"
      aria-label={t('documents.sheet.label', { name: sheet.name })}
      tabIndex={0}
      onScroll={update}
      className="selectable min-h-0 flex-1 overflow-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
    >
      <table
        aria-label={sheet.name}
        aria-rowcount={rows.length + 1}
        className="table-fixed border-separate border-spacing-0 text-sm"
        style={{ width: css(widths.reduce((a, b) => a + b, numberWidth), cols + 1) }}
      >
        <colgroup>
          <col style={{ width: css(numberWidth) }} />
          {widths.map((w, i) => (
            <col key={i} style={{ width: css(w) }} />
          ))}
        </colgroup>
        <thead>
          <tr aria-rowindex={1} style={{ height: ROW_HEIGHT }}>
            <td className={cn(headCell, 'sticky top-0 left-0 z-20')} />
            {widths.map((_, i) => (
              <th key={i} scope="col" className={cn(headCell, 'sticky top-0 z-10 text-center')}>
                {columnName(i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <Spacer rows={from} cols={cols} />
          {rows.slice(from, to).map((cells, i) => (
            <SheetRow key={from + i} cells={cells} index={from + i} number={startRow + from + i} cols={cols} />
          ))}
          <Spacer rows={rows.length - to} cols={cols} />
        </tbody>
      </table>
    </div>
  );
}

/** 撑出没有渲染的那些行的高度，滚动条才是对的 */
function Spacer({ rows, cols }: { rows: number; cols: number }): ReactElement | null {
  if (rows <= 0) return null;
  return (
    <tr aria-hidden>
      <td colSpan={cols + 1} className="p-0" style={{ height: rows * ROW_HEIGHT }} />
    </tr>
  );
}

/** memo：滚动时只有新进入视口的行要渲染 */
const SheetRow = memo(function SheetRow({ cells, index, number, cols }: { cells: CellValue[]; index: number; number: number; cols: number }): ReactElement {
  return (
    <tr aria-rowindex={index + 2} style={{ height: ROW_HEIGHT }}>
      <th scope="row" className={cn(headCell, 'sticky left-0 z-10 text-right')}>
        {number}
      </th>
      {Array.from({ length: cols }, (_, c) => {
        const value = cells[c] ?? null;
        const text = formatCell(value);
        return (
          <td
            key={c}
            title={text || undefined}
            className={cn(
              'truncate border-r border-b border-border px-2 text-primary',
              typeof value === 'number' && 'text-right tabular-nums',
              typeof value === 'boolean' && 'text-center',
            )}
          >
            {text}
          </td>
        );
      })}
    </tr>
  );
});
