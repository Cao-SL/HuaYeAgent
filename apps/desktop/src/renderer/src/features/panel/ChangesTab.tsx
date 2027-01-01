import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ChevronRight, FileDiff, RefreshCw, Undo2 } from 'lucide-react';
import { Badge, Button, DiffView, EmptyState, IconButton, ScrollArea, Skeleton, Tooltip, cn, toast } from '@huaye/ui';
import { parseProjectLocation } from '@huaye/shared';
import type { CheckpointInfo } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { useChanges } from '../../stores/changes';
import { useTurnChanges } from '../chat/turn-changes-store';
import { CommentCount, ReviewShell, useDiffReview } from './ReviewBar';
import { DetailHeader, FileIcon, Toolbar, attempt, baseName, dirName, errMsg, formatTime, rowClass } from './shared';
import { useT } from '../../i18n';

interface DiffTarget {
  checkpointId: string;
  abs: string;
  rel: string;
  created: boolean;
}

/** relFiles 与 files 按下标对应；缺失时退回用 projectRoot 截取 */
function relOf(cp: CheckpointInfo, i: number, abs: string): string {
  const rel = cp.relFiles[i];
  if (rel) return rel;
  const root = parseProjectLocation(cp.projectRoot).root.replace(/\\/g, '/').replace(/\/$/, '');
  const p = abs.replace(/\\/g, '/');
  return p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
}

export function ChangesTab({ active }: { active: boolean }): ReactElement {
  return (
    <ReviewShell>
      <CheckpointList active={active} />
    </ReviewShell>
  );
}

function CheckpointList({ active }: { active: boolean }): ReactElement {
  const activeId = useApp((s) => s.activeId);
  const t = useT();
  const [list, setList] = useState<CheckpointInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<DiffTarget | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [reverting, setReverting] = useState<string | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const reload = useCallback(async () => {
    if (!activeId) {
      setList([]);
      return;
    }
    try {
      const r = await api.checkpoints.list(activeId);
      setList([...r].sort((a, b) => b.createdAt - a.createdAt));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
      setList([]);
    }
  }, [activeId]);

  useEffect(() => {
    setList(null);
    setTarget(null);
  }, [reload]);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  useEffect(
    () =>
      onEvent('agent:event', (e) => {
        if (e.type === 'run_end' && e.conversationId === activeId) void reload();
      }),
    [activeId, reload],
  );

  // 在对话里点「撤销本轮」也会改动检查点：汇总变了就跟着重载，两处看到的保持一致
  const turns = useTurnChanges((s) => (activeId ? s.turns[activeId] : undefined));
  useEffect(() => {
    if (active && turns) void reload();
  }, [active, turns, reload]);

  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  // 回滚不可撤销，但不弹模态框：按钮原地变成“确认撤销”，几秒内再点一次才执行
  const onRevert = async (cp: CheckpointInfo): Promise<void> => {
    if (confirmId !== cp.id) {
      setConfirmId(cp.id);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirmId(null), 4000);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirmId(null);
    setReverting(cp.id);
    const r = await attempt(() => api.checkpoints.revert(cp.id), t('changes.revertFailed'));
    setReverting(null);
    if (r) toast.success(t('changes.restored', { count: r.restored }));
    await reload();
    // 对话里的每轮汇总和顶栏的增删行数也要跟着变
    if (activeId) {
      void useTurnChanges.getState().refresh(activeId);
      useChanges.getState().refresh(activeId);
    }
  };

  if (target) {
    return <CheckpointDiff target={target} onBack={() => setTarget(null)} />;
  }

  if (!activeId) {
    return (
      <EmptyState
        className="flex-1"
        icon={<FileDiff />}
        title={t('changes.empty')}
        description={t('changes.empty.desc')}
      />
    );
  }

  const confirmIndex = confirmId ? (list?.findIndex((c) => c.id === confirmId) ?? -1) : -1;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-tertiary">
          {list && list.length > 0 ? t('changes.summary', { count: list.length }) : t('changes.title')}
        </span>
        <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} onClick={() => void reload()} />
      </Toolbar>
      <ScrollArea className="flex-1 px-1.5 py-1.5">
        {list === null ? (
          <div className="flex flex-col gap-2 p-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : error ? (
          <EmptyState
            title={t('changes.loadFailed')}
            description={error}
            action={<Button onClick={() => void reload()}>{t('common.retry')}</Button>}
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<FileDiff />}
            title={t('changes.noneInChat')}
            description={t('changes.noneInChat.desc')}
          />
        ) : (
          list.map((cp, idx) => {
            const round = list.length - idx;
            const open = !collapsed.has(cp.id);
            // 撤销会连带之后的所有轮次：确认时把受影响的分组一起标出来
            const affected = confirmIndex >= 0 && idx <= confirmIndex;
            return (
              <section
                key={cp.id}
                className={cn(
                  'mb-1 rounded-md transition-colors duration-fast',
                  affected && 'bg-danger-soft',
                )}
              >
                <div className="group/row flex h-8 items-center gap-1 rounded-md pr-1 pl-1 hover:bg-subtle">
                  <button
                    type="button"
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-accent"
                    onClick={() =>
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(cp.id)) next.delete(cp.id);
                        else next.add(cp.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight
                      size={14}
                      strokeWidth={1.75}
                      className={cn('shrink-0 text-tertiary transition-transform duration-fast', open && 'rotate-90')}
                    />
                    <span className="shrink-0 font-medium text-primary">{t('changes.round', { round })}</span>
                    <span className="min-w-0 truncate text-xs text-tertiary">{formatTime(cp.createdAt)}</span>
                    <Badge className="ml-1">{t('changes.files', { count: cp.files.length })}</Badge>
                  </button>
                  <Tooltip content={confirmId === cp.id ? t('changes.confirmHint') : t('changes.revertHint')}>
                    <Button
                      size="sm"
                      variant={confirmId === cp.id ? 'danger' : 'ghost'}
                      icon={<Undo2 />}
                      loading={reverting === cp.id}
                      disabled={reverting !== null && reverting !== cp.id}
                      onClick={() => void onRevert(cp)}
                    >
                      {confirmId === cp.id ? t('changes.confirmRevert') : t('changes.revert')}
                    </Button>
                  </Tooltip>
                </div>
                {open ? (
                  <div className="pb-1">
                    {cp.files.map((f, i) => {
                      const rel = relOf(cp, i, f.path);
                      const created = f.blob === null;
                      return (
                        <div
                          key={f.path}
                          role="button"
                          tabIndex={0}
                          className={cn(rowClass, 'pl-7')}
                          title={rel}
                          onClick={() => setTarget({ checkpointId: cp.id, abs: f.path, rel, created })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setTarget({ checkpointId: cp.id, abs: f.path, rel, created });
                            }
                          }}
                        >
                          <FileIcon name={rel} className="text-secondary" />
                          <span className="max-w-[70%] shrink-0 truncate">{baseName(rel)}</span>
                          <span className="min-w-0 flex-1 truncate text-xs text-tertiary">{dirName(rel)}</span>
                          <CommentCount file={rel} />
                          <Badge tone={created ? 'success' : 'warning'}>{created ? t('changes.created') : t('changes.modified')}</Badge>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })
        )}
      </ScrollArea>
    </div>
  );
}

function CheckpointDiff({ target, onBack }: { target: DiffTarget; onBack: () => void }): ReactElement {
  const t = useT();
  const review = useDiffReview(target.rel, { original: `checkpoint:${target.checkpointId}`, modified: 'worktree' });
  const [diff, setDiff] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.checkpoints
      .diff(target.checkpointId, target.abs)
      .then((d) => !cancelled && setDiff(d))
      .catch((e: unknown) => !cancelled && setError(errMsg(e)));
    return () => {
      cancelled = true;
    };
  }, [target.checkpointId, target.abs]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailHeader path={target.rel} onBack={onBack}>
        <Badge tone={target.created ? 'success' : 'warning'}>{target.created ? t('changes.created') : t('changes.modified')}</Badge>
      </DetailHeader>
      {error ? (
        <EmptyState className="flex-1" title={t('changes.diffFailed')} description={error} action={<Button onClick={onBack}>{t('common.back')}</Button>} />
      ) : diff === null ? (
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : diff.before === diff.after ? (
        <EmptyState className="flex-1" icon={<FileDiff />} title={t('changes.noDiff')} description={t('changes.noDiff.desc')} />
      ) : (
        <div className="selectable relative min-h-0 flex-1">
          <div className="absolute inset-0">
            <DiffView original={diff.before} modified={diff.after} language={baseName(target.rel)} {...review} />
          </div>
        </div>
      )}
    </div>
  );
}
