import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ExternalLink, Save } from 'lucide-react';
import { Button, CodeEditor, EmptyState, IconButton, Skeleton, Tooltip } from '@huaye/ui';
import { api, isMac, onEvent } from '../../lib/api';
import { DetailHeader, FileIcon, attempt, baseName, errMsg, formatSize } from './shared';
import { t as translate } from '../../i18n/core';
import { useT } from '../../i18n';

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

/** 超过这个大小 CodeMirror 明显卡顿，面板只是快速查看/小改，不值得硬开 */
const MAX_EDITABLE = 4 * 1024 * 1024;

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; binary: boolean; size: number };

function samePath(changed: string, path: string): boolean {
  const c = changed.replace(/\\/g, '/');
  return c === path || c.endsWith(`/${path}`);
}

export function FileEditor({
  projectId,
  path,
  onBack,
  onDraftChange,
}: {
  projectId: string;
  path: string;
  onBack: () => void;
  /** 草稿增删时通知文件树刷新“未保存”圆点 */
  onDraftChange: () => void;
}): ReactElement {
  const key = draftKey(projectId, path);
  const t = useT();
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  /** 磁盘内容在本地有未保存修改时被外部改动（常见于 Agent 同时在写） */
  const [diskConflict, setDiskConflict] = useState<string | null>(null);

  const dirty = load.status === 'ready' && !load.binary && content !== saved;
  const latest = useRef({ content, saved, dirty });
  latest.current = { content, saved, dirty };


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

  // 磁盘变化：没改过就静默重载；改过就提示冲突，绝不悄悄覆盖用户的编辑
  useEffect(
    () =>
      onEvent('files:changed', (e) => {
        if (e.projectId !== projectId) return;
        if (e.paths.length > 0 && !e.paths.some((p) => samePath(p, path))) return;
        api.files
          .read(projectId, path)
          .then((r) => {
            const cur = latest.current;
            if (r.binary || r.content === cur.saved) return;
            if (cur.dirty) {
              setDiskConflict(r.content);
            } else {
              setSaved(r.content);
              setContent(r.content);
            }
          })
          .catch(() => {
            // 文件被删除时由文件树负责关闭编辑器
          });
      }),
    [projectId, path],
  );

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
    setSaved(text);
    setDiskConflict(null);
    drafts.delete(key);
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
      <IconButton
        label={t('common.save')}
        shortcut="Ctrl+S"
        size="sm"
        icon={<Save />}
        disabled={!dirty}
        loading={saving}
        onClick={() => void save()}
      />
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

  if (load.binary || load.size > MAX_EDITABLE) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <EmptyState
          className="flex-1"
          icon={<FileIcon name={path} />}
          title={load.binary ? t('editor.binary') : t('editor.tooLarge')}
          description={
            load.binary
              ? `${baseName(path)} · ${formatSize(load.size)}`
              : t('editor.tooLarge.desc', { name: baseName(path), size: formatSize(load.size) })
          }
          action={
            <Button icon={<ExternalLink />} onClick={reveal}>
              {isMac ? t('common.showInFinder') : t('common.showInExplorer')}
            </Button>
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
            }}
          >
            {t('editor.keepMine')}
          </Button>
        </div>
      ) : null}
      <div className="selectable relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <CodeEditor value={content} onChange={onChange} language={baseName(path)} />
        </div>
      </div>
    </div>
  );
}
