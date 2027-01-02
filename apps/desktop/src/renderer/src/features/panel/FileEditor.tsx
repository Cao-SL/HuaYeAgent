import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentRef, type ReactElement } from 'react';
import { ExternalLink, RefreshCw, Save } from 'lucide-react';
import { Button, CodeEditor, EmptyState, IconButton, SegmentedControl, Skeleton, Tooltip } from '@huaye/ui';
import { api, isMac, onEvent } from '../../lib/api';
import { useApp, useIsRemoteProject } from '../../stores/app';
import { DetailHeader, FileIcon, attempt, baseName, errMsg, formatSize } from './shared';
import { DocumentViewer } from './DocumentViewer';
import { HtmlFilePreview, ImagePreview, MarkdownPreview } from './FilePreview';
import { hasSourceView, isOfficeKind, previewKind, samePath } from './preview-kind';
import { revealLine } from './reveal-line';
import { t as translate } from '../../i18n/core';
import { useT } from '../../i18n';

// pdf.js 约 1 MB（另有 worker），只在打开 PDF 时加载
const PdfViewer = lazy(() => import('./PdfViewer'));

/**
 * 未保存的编辑内容。放在模块级而不是组件 state：返回文件树、切换页签甚至关闭面板后草稿都还在，
 * 这样“返回”不需要弹确认框（DESIGN：可撤销优于确认）。
 */
const drafts = new Map<string, string>();
const draftKey = (projectId: string, path: string): string => `${projectId}\n${path}`;

export function hasDraft(projectId: string, path: string): boolean {
  return drafts.has(draftKey(projectId, path));
}

export function moveDraft(projectId: string, from: string, to: string): void {
  for (const [k, v] of [...drafts]) {
    const prefix = `${projectId}\n`;
    if (!k.startsWith(prefix)) continue;
    const p = k.slice(prefix.length);
    if (p === from || p.startsWith(`${from}/`)) {
      drafts.delete(k);
      drafts.set(draftKey(projectId, to + p.slice(from.length)), v);
    }
  }
}

export function dropDraft(projectId: string, path: string): void {
  for (const k of [...drafts.keys()]) {
    const p = k.slice(projectId.length + 1);
    if (k.startsWith(`${projectId}\n`) && (p === path || p.startsWith(`${path}/`))) drafts.delete(k);
  }
}

/**
 * 每个文件上次选的是预览还是源码。与草稿同理放在模块级：返回文件树再点进来不会被重置回默认。
 */
const views = new Map<string, 'preview' | 'source'>();

/** 与主进程 MAX_PDF_BYTES 一致：超过就不读进内存 */
const MAX_PDF = 100 * 1024 * 1024;

/** 超过这个大小 CodeMirror 明显卡顿，面板只是快速查看/小改，不值得硬开 */
const MAX_EDITABLE = 4 * 1024 * 1024;

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; binary: boolean; size: number };

interface FileEditorProps {
  projectId: string;
  path: string;
  onBack: () => void;
  /** 草稿增删时通知文件树刷新“未保存”圆点 */
  onDraftChange: () => void;
}

export function FileEditor(props: FileEditorProps): ReactElement {
  if (isOfficeKind(previewKind(props.path))) return <DocumentViewer projectId={props.projectId} path={props.path} onBack={props.onBack} />;
  return <TextOrMediaFile {...props} />;
}

function TextOrMediaFile({ projectId, path, onBack, onDraftChange }: FileEditorProps): ReactElement {
  const key = draftKey(projectId, path);
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  /** 磁盘内容在本地有未保存修改时被外部改动（常见于 Agent 同时在写） */
  const [diskConflict, setDiskConflict] = useState<string | null>(null);
  const kind = previewKind(path);
  const sourceable = hasSourceView(kind);
  const [view, setViewState] = useState<'preview' | 'source'>(() => views.get(key) ?? 'preview');
  const setView = useCallback(
    (v: 'preview' | 'source') => {
      views.set(key, v);
      setViewState(v);
    },
    [key],
  );
  /** 图片、PDF 或 Markdown 引用的图片在磁盘上变了：换个 URL / 重新读取，绕开缓存 */
  const [version, setVersion] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 冲突条上的按钮点完就消失，焦点会掉到 document.body 上，紧接着的 Ctrl+S 就收不到了：交回给编辑区
  const focusBody = (): void => (bodyRef.current?.querySelector<HTMLElement>('.cm-content') ?? bodyRef.current)?.focus();
  /** 用 state 存 ref：编辑器的 view 在挂载之后才创建，创建好时要能触发下面的跳转 */
  const [editor, setEditor] = useState<ComponentRef<typeof CodeEditor> | null>(null);
  const target = useApp((s) => s.panel.fileTarget);
  const revealed = useRef<typeof target>(undefined);

  const dirty = load.status === 'ready' && !load.binary && content !== saved;
  const latest = useRef({ content, saved, dirty, load });
  latest.current = { content, saved, dirty, load };
  /** 读得慢的时候几次读取会交错，只认最后发出的那次；保存之后，保存之前发出的读取也不算数 */
  const readSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: 'loading' });
    setDiskConflict(null);
    api.files
      .read(projectId, path)
      .then((r) => {
        if (cancelled) return;
        setSaved(r.content);
        setContent(drafts.get(key) ?? r.content);
        setLoad({ status: 'ready', binary: r.binary, size: r.size });
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoad({ status: 'error', message: errMsg(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, path, key]);

  // 指定了行号时跳过去。每个目标只跳一次，之后用户滚走、切换视图都不再干预
  const editorView = editor?.view;
  useEffect(() => {
    if (!target || target.path !== path || revealed.current === target || load.status !== 'ready') return;
    if (sourceable && view === 'preview') {
      // 预览里没有行号。只切这一次，不记成用户对这个文件的选择
      setViewState('source');
      return;
    }
    if (!editorView) return;
    revealed.current = target;
    revealLine(editorView, target.line);
  }, [target, path, load.status, sourceable, view, editorView]);

  /**
   * 重新读磁盘：没改过就静默重载；改过就提示冲突，绝不悄悄覆盖用户的编辑。
   *
   * sure 为 false 表示不知道这个文件变没变（远程项目里 AI 每执行完一条命令都会来一次）。这时只有看出内容或大小不同
   * 才重画图片和 PDF：否则正在看的 PDF 会一次次整个重新下载、跳回第一页。
   */
  const reread = useCallback(
    async (sure: boolean) => {
      if (sure) setVersion((v) => v + 1);
      const mine = ++readSeq.current;
      const r = await api.files.read(projectId, path);
      if (mine !== readSeq.current) return;
      const cur = latest.current;
      const next: LoadState = { status: 'ready', binary: r.binary, size: r.size };
      if (cur.load.status !== 'ready') {
        // 之前没打开成功（文件还不存在、连接断了），现在读到了
        setSaved(r.content);
        setContent(drafts.get(key) ?? r.content);
        setLoad(next);
        return;
      }
      if (kind === 'image' || kind === 'pdf') {
        if (!sure && r.size !== cur.load.size) setVersion((v) => v + 1);
        setLoad(next);
        return;
      }
      if (r.binary || r.content === cur.saved) return;
      if (!sure) setVersion((v) => v + 1);
      if (cur.dirty) {
        setDiskConflict(r.content);
      } else {
        setSaved(r.content);
        setContent(r.content);
      }
    },
    [projectId, path, key, kind],
  );

  useEffect(
    () =>
      onEvent('files:changed', (e) => {
        if (e.projectId !== projectId) return;
        // 空清单：不知道哪些变了
        const sure = e.paths.length > 0;
        if (!sure || e.paths.some((p) => samePath(p, path))) {
          // 文件被删除时由文件树负责关闭编辑器
          void reread(sure).catch(() => undefined);
        } else if (kind === 'markdown' && e.paths.some((p) => previewKind(p) === 'image')) {
          setVersion((v) => v + 1);
        }
      }),
    [projectId, path, kind, reread],
  );

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    await attempt(() => reread(true), translate('common.refreshFailed'));
    setRefreshing(false);
  };

  const onChange = useCallback(
    (v: string) => {
      setContent(v);
      const had = drafts.has(key);
      if (v !== latest.current.saved) drafts.set(key, v);
      else drafts.delete(key);
      if (had !== drafts.has(key)) onDraftChange();
    },
    [key, onDraftChange],
  );

  const save = useCallback(async () => {
    const { content: text, dirty: isDirty } = latest.current;
    if (!isDirty) return;
    setSaving(true);
    const ok = await attempt(async () => {
      await api.files.write(projectId, path, text);
      return true;
    }, translate('common.saveFailed'));
    setSaving(false);
    if (!ok) return;
    readSeq.current++;
    setSaved(text);
    setDiskConflict(null);
    // 远程保存要等一会儿，这期间可能又打了字：那些还没保存，草稿要留着
    if (latest.current.content === text) drafts.delete(key);
    onDraftChange();
  }, [projectId, path, key, onDraftChange]);

  const reveal = (): void => void attempt(() => api.files.reveal(projectId, path));

  const header = (
    <DetailHeader path={path} onBack={onBack}>
      {dirty ? (
        <Tooltip content={t('editor.unsavedChanges')}>
          <span className="mx-1 size-2 shrink-0 rounded-full bg-accent" aria-label={t('editor.unsaved')} />
        </Tooltip>
      ) : null}
      {sourceable ? (
        <SegmentedControl
          size="sm"
          className="mx-1 shrink-0"
          aria-label={t('editor.view')}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'preview', label: t('editor.preview') },
            { value: 'source', label: t('editor.source') },
          ]}
        />
      ) : null}
      {/* 远程没有文件监听，别处改的要自己点 */}
      {remote && <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} loading={refreshing || load.status === 'loading'} onClick={() => void refresh()} />}
      {kind === 'image' || kind === 'pdf' ? (
        remote ? null : (
          <IconButton label={t('preview.openDefault')} size="sm" icon={<ExternalLink />} onClick={() => void attempt(() => api.files.open(projectId, path))} />
        )
      ) : (
        <IconButton
          label={t('common.save')}
          shortcut="Ctrl+S"
          size="sm"
          icon={<Save />}
          disabled={!dirty}
          loading={saving}
          onClick={() => void save()}
        />
      )}
    </DetailHeader>
  );

  if (load.status === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      </div>
    );
  }

  if (load.status === 'error') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <EmptyState
          className="flex-1"
          icon={<FileIcon name={path} />}
          title={t('editor.openFailed')}
          description={load.message}
          action={<Button onClick={onBack}>{t('editor.backToFiles')}</Button>}
        />
      </div>
    );
  }

  if (kind === 'image') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <ImagePreview key={version} projectId={projectId} path={path} size={load.size} version={version} />
      </div>
    );
  }

  if (kind === 'pdf' && load.size <= MAX_PDF) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <Suspense fallback={<div className="min-h-0 flex-1 bg-subtle" />}>
          <PdfViewer projectId={projectId} path={path} version={version} />
        </Suspense>
      </div>
    );
  }

  if (load.binary || load.size > MAX_EDITABLE) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <EmptyState
          className="flex-1"
          icon={<FileIcon name={path} />}
          title={load.binary && kind !== 'pdf' ? t('editor.binary') : t('editor.tooLarge')}
          description={
            kind === 'pdf'
              ? t('pdf.tooLarge', { name: baseName(path), size: formatSize(load.size) })
              : load.binary
                ? `${baseName(path)} · ${formatSize(load.size)}`
                : t('editor.tooLarge.desc', { name: baseName(path), size: formatSize(load.size) })
          }
          action={
            remote ? undefined : (
              <Button icon={<ExternalLink />} onClick={reveal}>
                {isMac ? t('common.showInFinder') : t('common.showInExplorer')}
              </Button>
            )
          }
        />
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void save();
        }
        // 与 VS Code 的 Markdown 预览同一快捷键
        if (sourceable && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
          e.preventDefault();
          const next = view === 'preview' ? 'source' : 'preview';
          // 原来聚焦的编辑器 / 预览会被卸载，焦点会掉到 document.body 上、快捷键再也收不到；
          // 先同步把焦点交给不会卸载的外壳，切到源码后再交给编辑器
          bodyRef.current?.focus();
          setView(next);
          if (next === 'source') requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>('.cm-content')?.focus());
        }
      }}
    >
      {header}
      {diskConflict !== null ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-warning-soft px-3 py-1.5 text-xs text-primary">
          <span className="min-w-0 flex-1">{t('editor.conflict')}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSaved(diskConflict);
              setContent(diskConflict);
              setDiskConflict(null);
              drafts.delete(key);
              onDraftChange();
              focusBody();
            }}
          >
            {t('editor.loadDisk')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              // 以磁盘版本为基准继续编辑，之后保存即有意覆盖
              setSaved(diskConflict);
              setDiskConflict(null);
              focusBody();
            }}
          >
            {t('editor.keepMine')}
          </Button>
        </div>
      ) : null}
      {/* 可聚焦的外壳：切换视图后焦点留在面板内，快捷键还能再切回来 */}
      <div ref={bodyRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        {sourceable && view === 'preview' ? (
          kind === 'markdown' ? (
            <MarkdownPreview projectId={projectId} path={path} content={content} version={version} />
          ) : (
            <HtmlFilePreview projectId={projectId} path={path} content={content} kind={kind} />
          )
        ) : (
          <div className="selectable relative min-h-0 flex-1">
            <div className="absolute inset-0">
              <CodeEditor ref={setEditor} value={content} onChange={onChange} language={baseName(path)} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
