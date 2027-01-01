import { useEffect, useLayoutEffect, useMemo, useState, type ReactElement } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  Button,
  DiffView,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  ScrollArea,
  Skeleton,
  Spinner,
  Textarea,
  cn,
  formatShortcut,
  toast,
} from '@huaye/ui';
import type { GitStatus } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { serialQueue, singleFlight } from '../../lib/single-flight';
import { useActiveConversation, useApp, useIsRemoteProject } from '../../stores/app';
import {
  DetailHeader,
  FileIcon,
  Toolbar,
  attempt,
  baseName,
  dirName,
  errMsg,
  rowActionsClass,
  rowClass,
  useDebouncedCallback,
} from './shared';
import { gitLayout, type GitLayout } from './pane-layout';
import { PrCard, PrRow, usePrEntry } from './PrCard';
import { CommentCount, ReviewShell, useDiffReview } from './ReviewBar';
import { useT, type MessageKey } from '../../i18n';

/** 极矮布局里提交说明的高度，等于旁边按钮的高度（h-7） */
const COMPACT_MESSAGE_HEIGHT = 28;

/** 提交说明按项目暂存在模块级：切页签或关面板不会丢 */
const messages = new Map<string, string>();

interface Entry {
  /** 用于 stage / diff 的路径（重命名取新路径） */
  path: string;
  code: string;
}

const STATUS: Record<string, { letter: string; label: MessageKey; className: string }> = {
  M: { letter: 'M', label: 'git.status.modified', className: 'text-warning' },
  A: { letter: 'A', label: 'git.status.added', className: 'text-success' },
  D: { letter: 'D', label: 'git.status.deleted', className: 'text-danger' },
  R: { letter: 'R', label: 'git.status.renamed', className: 'text-accent' },
  C: { letter: 'C', label: 'git.status.copied', className: 'text-accent' },
  U: { letter: '!', label: 'git.status.conflict', className: 'text-danger' },
  '?': { letter: 'U', label: 'git.status.untracked', className: 'text-success' },
};

const FALLBACK_STATUS: { letter: string; label: MessageKey; className: string } = {
  letter: 'M',
  label: 'git.status.modified',
  className: 'text-warning',
};

const has = (c: string): boolean => c.trim() !== '' && c !== '!';
const cleanPath = (p: string): string => (p.includes(' -> ') ? (p.split(' -> ').pop() ?? p) : p);

function split(status: GitStatus): { staged: Entry[]; changes: Entry[] } {
  const staged: Entry[] = [];
  const changes: Entry[] = [];
  for (const f of status.files) {
    const path = cleanPath(f.path);
    if (has(f.index) && f.index !== '?') staged.push({ path, code: f.index });
    if (has(f.worktree)) changes.push({ path, code: f.worktree === '?' ? '?' : f.worktree });
  }
  return { staged, changes };
}

function PrArea({ layout, projectId, conversationId }: { layout: GitLayout; projectId: string; conversationId?: string }): ReactElement {
  const [el, setEl] = useState<HTMLElement | null>(null);
  // 在外层也登记一次：拖动面板高度时一行和卡片会互相替换，不能因此重新取数
  usePrEntry(projectId, el);
  return (
    <div
      ref={setEl}
      className={cn('border-b border-border empty:hidden', layout === 'full' ? 'max-h-1/2 min-h-0 overflow-y-auto p-2' : 'h-9 shrink-0', layout === 'compact' && 'order-1')}
    >
      {layout === 'full' ? (
        <PrCard projectId={projectId} conversationId={conversationId} />
      ) : (
        <PrRow projectId={projectId} conversationId={conversationId} />
      )}
    </div>
  );
}

export function GitTab(props: { projectId: string; active: boolean }): ReactElement {
  return (
    <ReviewShell>
      <GitChanges {...props} />
    </ReviewShell>
  );
}

function GitChanges({ projectId, active }: { projectId: string; active: boolean }): ReactElement {
  const t = useT();
  const conversationId = useActiveConversation()?.id;
  const remote = useIsRemoteProject(projectId);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessageState] = useState(() => messages.get(projectId) ?? '');
  const [committing, setCommitting] = useState(false);
  const [initing, setIniting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [busyPaths, setBusyPaths] = useState<Set<string>>(() => new Set());
  const [target, setTarget] = useState<{ path: string; staged: boolean } | null>(null);
  const [branches, setBranches] = useState<{ current: string; all: string[] } | null>(null);
  const [folded, setFolded] = useState<{ staged: boolean; changes: boolean }>({ staged: false, changes: false });
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<GitLayout>('full');
  const compact = layout === 'compact';

  // 画之前先量一次，免得矮面板里先闪一下整张卡片
  useLayoutEffect(() => {
    if (!root) return;
    const measure = (): void => {
      // 隐藏时高度是 0，保持原样
      if (root.clientHeight) setLayout(gitLayout(root.clientHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [root]);

  const setMessage = (v: string): void => {
    setMessageState(v);
    messages.set(projectId, v);
  };

  /** 读不出来时返回原因。远程项目里读一次要一两秒，这期间又来的几次合成一次 */
  const reload = useMemo(
    () =>
      singleFlight(async (): Promise<string | undefined> => {
        setLoading(true);
        try {
          setStatus(await api.git.status(projectId));
          setError(null);
          return undefined;
        } catch (e) {
          setError(errMsg(e));
          return errMsg(e);
        } finally {
          setLoading(false);
        }
      }),
    [projectId],
  );

  /** 已经有内容时读失败不会换掉内容，所以手动刷新要另外提示 */
  const refreshNow = async (): Promise<void> => {
    const reason = await reload();
    if (reason) toast.error(t('git.loadFailed'), { description: reason });
  };

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  const reloadSoon = useDebouncedCallback(() => void reload(), 500);
  // 隐藏时不跟踪变化（git status 在大仓库里不便宜），切回来时上面的 effect 会补一次刷新
  useEffect(() => {
    if (!active) return;
    return onEvent('files:changed', (e) => {
      if (e.projectId === projectId) reloadSoon();
    });
  }, [active, projectId, reloadSoon]);

  // 用户可能在外部终端 / IDE 里 commit、切分支：窗口重新获得焦点时同步。
  // 远程项目不这样做：每查一次状态是一次新的连接，切回窗口就连一次太重，那边改的由「刷新」来
  useEffect(() => {
    if (!active || remote) return;
    const onFocus = (): void => reloadSoon();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, remote, reloadSoon]);

  // 改动仓库的命令排队做：远程的一条要一两秒，接着点下一个文件时上一条还没完，git 会因为 index.lock 报错
  const [enqueue] = useState(serialQueue);

  const withBusy = async (all: string[], fn: (paths: string[]) => Promise<void>, fail: string): Promise<void> => {
    const paths = all.filter((p) => !busyPaths.has(p));
    if (paths.length === 0) return;
    setBusyPaths((prev) => new Set([...prev, ...paths]));
    await attempt(() => enqueue(() => fn(paths)), fail);
    // 等列表更新了再放开：放早了，这一行还在原来的位置上，会被再点一次
    await reload();
    setBusyPaths((prev) => {
      const next = new Set(prev);
      for (const p of paths) next.delete(p);
      return next;
    });
  };
  const stage = (all: string[]): Promise<void> => withBusy(all, (paths) => api.git.stage(projectId, paths), t('git.stageFailed'));
  const unstage = (all: string[]): Promise<void> => withBusy(all, (paths) => api.git.unstage(projectId, paths), t('git.unstageFailed'));
  /** 还在暂存时不能提交：列表没更新，会被当成「没有暂存内容」而把全部改动都提交掉。本机很快，不值得让按钮闪一下 */
  const staging = remote && busyPaths.size > 0;

  const { staged, changes } = status ? split(status) : { staged: [], changes: [] };

  const commit = async (): Promise<void> => {
    const msg = message.trim();
    if (!msg || committing || staging) return;
    if (staged.length === 0 && changes.length === 0) return;
    setCommitting(true);
    const ok = await attempt(
      () =>
        enqueue(async () => {
          // 没有暂存内容时等同“全部暂存并提交”，省去一步常见操作
          if (staged.length === 0) await api.git.stage(projectId, changes.map((c) => c.path));
          await api.git.commit(projectId, msg);
          return true;
        }),
      t('git.commitFailed'),
    );
    if (ok) {
      setMessage('');
      toast.success(t('git.committed'), { description: msg.split('\n')[0] });
    }
    await reload();
    setCommitting(false);
  };

  const checkout = async (branch: string): Promise<void> => {
    if (branch === status?.branch || switching) return;
    setSwitching(true);
    const ok = await attempt(
      () =>
        enqueue(async () => {
          await api.git.checkout(projectId, branch);
          return true;
        }),
      t('git.checkoutFailed'),
    );
    if (ok) toast.success(t('git.checkedOut', { branch }));
    await reload();
    setSwitching(false);
  };

  const openBranches = async (open: boolean): Promise<void> => {
    setBranchesOpen(open);
    if (!open) return;
    const next = await attempt(() => api.git.branches(projectId), t('git.branchesFailed'));
    if (next) setBranches(next);
    // 一次都没读到过：收起来，不留一个一直转圈的菜单
    else if (branches === null) setBranchesOpen(false);
  };

  if (target) {
    return <GitDiff projectId={projectId} target={target} onBack={() => setTarget(null)} />;
  }

  if (status === null && !error) {
    return (
      <div className="flex flex-col gap-2 p-3">
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  if (error && status === null) {
    return (
      <EmptyState
        className="flex-1"
        icon={<FolderGit2 />}
        title={t('git.loadFailed')}
        description={error}
        action={
          <Button loading={loading} onClick={() => void reload()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }

  if (status && !status.isRepo) {
    return (
      <EmptyState
        className="flex-1"
        icon={<FolderGit2 />}
        title={t('git.notRepo')}
        description={t('git.notRepo.desc')}
        action={
          <>
            <Button
              variant="primary"
              loading={initing}
              onClick={async () => {
                setIniting(true);
                const ok = await attempt(async () => {
                  await api.git.init(projectId);
                  return true;
                }, t('git.initFailed'));
                if (ok) toast.success(t('git.initialized'));
                await reload();
                setIniting(false);
              }}
            >
              {t('git.init')}
            </Button>
            {/* 这里没有工具栏；在远程的终端里建好仓库之后要有办法重新读 */}
            {remote && (
              <Button icon={<RefreshCw />} loading={loading && !initing} onClick={() => void refreshNow()}>
                {t('common.refresh')}
              </Button>
            )}
          </>
        }
      />
    );
  }

  const canCommit = !staging && message.trim() !== '' && (staged.length > 0 || changes.length > 0);
  const commitLabel = staged.length > 0 ? t('git.commitFiles', { count: staged.length }) : t('git.commitAll');

  return (
    // 极矮时整个视图一起滚动，提交行始终贴在视口里，PR 行和文件列表排在它下面。
    // 只用 order 换位置、不动节点：挪动节点会重新读取 PR，输入框也会丢掉焦点。reading-flow 让 Tab 键按看到的顺序走
    <div ref={setRoot} className={cn('flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto', compact && 'scroll-pt-9 [reading-flow:flex-visual]')}>
      <Toolbar>
        <DropdownMenu open={branchesOpen} onOpenChange={(o) => void openBranches(o)}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" icon={<GitBranch />} loading={remote && switching} iconRight={<ChevronDown />} className="min-w-0 max-w-56">
              <span className="truncate">{status?.branch ?? t('git.noBranch')}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-w-72">
            <DropdownMenuLabel>{t('git.switchBranch')}</DropdownMenuLabel>
            {branches === null ? (
              <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-tertiary">
                <Spinner size="sm" /> {t('common.loading')}
              </div>
            ) : (
              <DropdownMenuRadioGroup value={status?.branch ?? branches.current} onValueChange={(b) => void checkout(b)}>
                {branches.all.map((b) => (
                  <DropdownMenuRadioItem key={b} value={b}>
                    {b}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {status?.ahead ? (
          <span className="flex items-center text-xs text-tertiary" title={t('git.ahead', { count: status.ahead })}>
            <ArrowUp size={12} strokeWidth={1.75} />
            {status.ahead}
          </span>
        ) : null}
        {status?.behind ? (
          <span className="flex items-center text-xs text-tertiary" title={t('git.behind', { count: status.behind })}>
            <ArrowDown size={12} strokeWidth={1.75} />
            {status.behind}
          </span>
        ) : null}
        <span className="flex-1" />
        <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} loading={remote && loading} onClick={() => void refreshNow()} />
      </Toolbar>

      {/* 远程项目看不了 PR，会话详情里有一句说明，这里不再占地方 */}
      {!remote && <PrArea layout={layout} projectId={projectId} conversationId={conversationId} />}

      {/* 提交说明很长时先压缩输入框（压缩后里面要能滚动），给文件列表留出位置 */}
      <div
        className={cn(
          'flex gap-2 border-b border-border px-2',
          // 上下都贴边：连工具栏加这一行都放不下时，它盖住工具栏也要露出来
          compact ? 'sticky inset-y-0 z-10 h-9 shrink-0 items-center bg-surface' : 'min-h-28 flex-col py-2',
        )}
      >
        <Textarea
          autoResize
          rows={compact ? 1 : 2}
          // 单行时与旁边的按钮同高；写了多行的说明不会丢，在里面滚动
          maxHeight={compact ? COMPACT_MESSAGE_HEIGHT : 160}
          value={message}
          placeholder={t('git.message.placeholder', { keys: formatShortcut('Mod+Enter') })}
          aria-label={t('git.message')}
          className={cn('selectable', compact ? 'flex-1 py-1! leading-snug! placeholder:truncate' : 'min-h-14 overflow-y-auto!')}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void commit();
            }
          }}
        />
        <Button
          variant="primary"
          className={cn('shrink-0', compact && 'max-w-1/2')}
          icon={<GitCommitHorizontal />}
          loading={committing}
          disabled={!canCommit}
          onClick={() => void commit()}
        >
          <span className="truncate">{commitLabel}</span>
        </Button>
      </div>

      <ScrollArea className={cn('px-1.5 py-1', compact ? 'order-2 shrink-0 overflow-visible!' : 'min-h-16 flex-1')}>
        {staged.length === 0 && changes.length === 0 ? (
          <EmptyState icon={<Check />} title={t('git.clean')} description={t('git.clean.desc')} />
        ) : (
          <>
            {staged.length > 0 ? (
              <Section
                title={t('git.staged')}
                count={staged.length}
                folded={folded.staged}
                onToggle={() => setFolded((f) => ({ ...f, staged: !f.staged }))}
                action={
                  <IconButton
                    label={t('git.unstageAll')}
                    size="xs"
                    icon={<Minus />}
                    disabled={staged.every((s) => busyPaths.has(s.path))}
                    onClick={() => void unstage(staged.map((s) => s.path))}
                  />
                }
              >
                {staged.map((e) => (
                  <GitRow
                    key={`s:${e.path}`}
                    entry={e}
                    busy={busyPaths.has(e.path)}
                    onOpen={() => setTarget({ path: e.path, staged: true })}
                    action={
                      <IconButton label={t('git.unstage')} size="xs" icon={<Minus />} onClick={() => void unstage([e.path])} />
                    }
                  />
                ))}
              </Section>
            ) : null}
            {changes.length > 0 ? (
              <Section
                title={t('git.changes')}
                count={changes.length}
                folded={folded.changes}
                onToggle={() => setFolded((f) => ({ ...f, changes: !f.changes }))}
                action={
                  <IconButton
                    label={t('git.stageAll')}
                    size="xs"
                    icon={<Plus />}
                    disabled={changes.every((c) => busyPaths.has(c.path))}
                    onClick={() => void stage(changes.map((c) => c.path))}
                  />
                }
              >
                {changes.map((e) => (
                  <GitRow
                    key={`c:${e.path}`}
                    entry={e}
                    busy={busyPaths.has(e.path)}
                    onOpen={() => setTarget({ path: e.path, staged: false })}
                    action={
                      <>
                        {e.code !== 'D' ? (
                          <IconButton
                            label={t('git.openFile')}
                            size="xs"
                            icon={<FileCode />}
                            onClick={() => useApp.getState().openPanel('files', { filePath: e.path })}
                          />
                        ) : null}
                        <IconButton label={t('git.stage')} size="xs" icon={<Plus />} onClick={() => void stage([e.path])} />
                      </>
                    }
                  />
                ))}
              </Section>
            ) : null}
          </>
        )}
      </ScrollArea>
    </div>
  );
}

function Section({
  title,
  count,
  folded,
  onToggle,
  action,
  children,
}: {
  title: string;
  count: number;
  folded: boolean;
  onToggle: () => void;
  action: ReactElement;
  children: ReactElement[];
}): ReactElement {
  return (
    <section className="mb-1">
      <div className="group/row flex h-7 items-center gap-1 rounded-sm pr-1 pl-1 hover:bg-subtle">
        <button
          type="button"
          aria-expanded={!folded}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-xs font-medium text-secondary focus-visible:outline-2 focus-visible:outline-accent"
          onClick={onToggle}
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={cn('shrink-0 text-tertiary transition-transform duration-fast', !folded && 'rotate-90')}
          />
          <span className="truncate">{title}</span>
          <span className="text-tertiary tabular-nums">{count}</span>
        </button>
        <span className={rowActionsClass}>{action}</span>
      </div>
      {folded ? null : children}
    </section>
  );
}

function GitRow({
  entry,
  busy,
  onOpen,
  action,
}: {
  entry: Entry;
  busy: boolean;
  onOpen: () => void;
  action: ReactElement;
}): ReactElement {
  const info = STATUS[entry.code] ?? FALLBACK_STATUS;
  const t = useT();
  const statusLabel = t(info.label);
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(rowClass, 'pl-6', entry.code === 'D' && '[&_.git-name]:line-through')}
      title={`${entry.path} · ${statusLabel}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        // 行内按钮的回车和空格会冒泡到这里，不拦下就变成打开差异，按钮用键盘按不动
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <FileIcon name={entry.path} className="text-secondary" />
      <span className="git-name max-w-[70%] shrink-0 truncate">{baseName(entry.path)}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-tertiary">{dirName(entry.path)}</span>
      <CommentCount file={entry.path} />
      {busy ? (
        <Spinner size="sm" className="text-tertiary" />
      ) : (
        <span className={rowActionsClass} onClick={(e) => e.stopPropagation()}>
          {action}
        </span>
      )}
      <span className={cn('w-4 shrink-0 text-center font-mono text-xs font-semibold', info.className)} aria-label={statusLabel}>
        {info.letter}
      </span>
    </div>
  );
}

function GitDiff({
  projectId,
  target,
  onBack,
}: {
  projectId: string;
  target: { path: string; staged: boolean };
  onBack: () => void;
}): ReactElement {
  const review = useDiffReview(target.path, { original: 'head', modified: target.staged ? 'index' : 'worktree' });
  const [diff, setDiff] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useT();

  useEffect(() => {
    let cancelled = false;
    api.git
      .diff(projectId, target.path, target.staged)
      .then((d) => !cancelled && setDiff(d))
      .catch((e: unknown) => !cancelled && setError(errMsg(e)));
    return () => {
      cancelled = true;
    };
  }, [projectId, target.path, target.staged]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailHeader path={target.path} onBack={onBack}>
        <span className="shrink-0 px-1 text-xs text-tertiary">{target.staged ? t('git.stagedShort') : t('git.workingTree')}</span>
      </DetailHeader>
      {error ? (
        <EmptyState className="flex-1" title={t('changes.diffFailed')} description={error} action={<Button onClick={onBack}>{t('common.back')}</Button>} />
      ) : diff === null ? (
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : (
        <div className="selectable relative min-h-0 flex-1">
          <div className="absolute inset-0">
            <DiffView original={diff.before} modified={diff.after} language={baseName(target.path)} {...review} />
          </div>
        </div>
      )}
    </div>
  );
}
