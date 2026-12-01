import { useCallback, useEffect, useState, type ReactElement } from 'react';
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
  toast,
} from '@huaye/ui';
import type { GitStatus } from '../../../../shared/api';
import { api, modKey, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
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

/** 提交说明按项目暂存在模块级：切页签或关面板不会丢 */
const messages = new Map<string, string>();

interface Entry {
  /** 用于 stage / diff 的路径（重命名取新路径） */
  path: string;
  code: string;
}

const STATUS: Record<string, { letter: string; label: string; className: string }> = {
  M: { letter: 'M', label: '已修改', className: 'text-warning' },
  A: { letter: 'A', label: '新增', className: 'text-success' },
  D: { letter: 'D', label: '已删除', className: 'text-danger' },
  R: { letter: 'R', label: '重命名', className: 'text-accent' },
  C: { letter: 'C', label: '复制', className: 'text-accent' },
  U: { letter: '!', label: '冲突', className: 'text-danger' },
  '?': { letter: 'U', label: '未跟踪', className: 'text-success' },
};

const FALLBACK_STATUS = { letter: 'M', label: '已修改', className: 'text-warning' };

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

export function GitTab({ projectId, active }: { projectId: string; active: boolean }): ReactElement {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessageState] = useState(() => messages.get(projectId) ?? '');
  const [committing, setCommitting] = useState(false);
  const [initing, setIniting] = useState(false);
  const [busyPaths, setBusyPaths] = useState<Set<string>>(() => new Set());
  const [target, setTarget] = useState<{ path: string; staged: boolean } | null>(null);
  const [branches, setBranches] = useState<{ current: string; all: string[] } | null>(null);
  const [folded, setFolded] = useState<{ staged: boolean; changes: boolean }>({ staged: false, changes: false });

  const setMessage = (v: string): void => {
    setMessageState(v);
    messages.set(projectId, v);
  };

  const reload = useCallback(async () => {
    try {
      setStatus(await api.git.status(projectId));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [projectId]);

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

  // 用户可能在外部终端 / IDE 里 commit、切分支：窗口重新获得焦点时同步
  useEffect(() => {
    if (!active) return;
    const onFocus = (): void => reloadSoon();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, reloadSoon]);

  const withBusy = async (paths: string[], fn: () => Promise<void>, fail: string): Promise<void> => {
    setBusyPaths((prev) => new Set([...prev, ...paths]));
    await attempt(fn, fail);
    setBusyPaths((prev) => {
      const next = new Set(prev);
      for (const p of paths) next.delete(p);
      return next;
    });
    await reload();
  };
  const stage = (paths: string[]): Promise<void> => withBusy(paths, () => api.git.stage(projectId, paths), '暂存失败');
  const unstage = (paths: string[]): Promise<void> =>
    withBusy(paths, () => api.git.unstage(projectId, paths), '取消暂存失败');

  const { staged, changes } = status ? split(status) : { staged: [], changes: [] };

  const commit = async (): Promise<void> => {
    const msg = message.trim();
    if (!msg || committing) return;
    if (staged.length === 0 && changes.length === 0) return;
    setCommitting(true);
    const ok = await attempt(async () => {
      // 没有暂存内容时等同“全部暂存并提交”，省去一步常见操作
      if (staged.length === 0) await api.git.stage(projectId, changes.map((c) => c.path));
      await api.git.commit(projectId, msg);
      return true;
    }, '提交失败');
    setCommitting(false);
    if (ok) {
      setMessage('');
      toast.success('已提交', { description: msg.split('\n')[0] });
    }
    await reload();
  };

  const checkout = async (branch: string): Promise<void> => {
    if (branch === status?.branch) return;
    const ok = await attempt(async () => {
      await api.git.checkout(projectId, branch);
      return true;
    }, '切换分支失败');
    if (ok) toast.success(`已切换到 ${branch}`);
    await reload();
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
        title="无法读取 Git 状态"
        description={error}
        action={<Button onClick={() => void reload()}>重试</Button>}
      />
    );
  }

  if (status && !status.isRepo) {
    return (
      <EmptyState
        className="flex-1"
        icon={<FolderGit2 />}
        title="此项目还不是 Git 仓库"
        description="初始化后即可在这里查看改动、暂存并提交。"
        action={
          <Button
            variant="primary"
            loading={initing}
            onClick={async () => {
              setIniting(true);
              const ok = await attempt(async () => {
                await api.git.init(projectId);
                return true;
              }, '初始化失败');
              setIniting(false);
              if (ok) toast.success('已初始化 Git 仓库');
              await reload();
            }}
          >
            初始化 Git 仓库
          </Button>
        }
      />
    );
  }

  const canCommit = message.trim() !== '' && (staged.length > 0 || changes.length > 0);
  const commitLabel = staged.length > 0 ? `提交 ${staged.length} 个文件` : '全部暂存并提交';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        <DropdownMenu
          onOpenChange={(o) => {
            if (o) void attempt(() => api.git.branches(projectId), '无法读取分支').then((b) => b && setBranches(b));
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" icon={<GitBranch />} iconRight={<ChevronDown />} className="min-w-0 max-w-56">
              <span className="truncate">{status?.branch ?? '（无分支）'}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-w-72">
            <DropdownMenuLabel>切换分支</DropdownMenuLabel>
            {branches === null ? (
              <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-tertiary">
                <Spinner size="sm" /> 读取中…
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
          <span className="flex items-center text-xs text-tertiary" title={`领先远端 ${status.ahead} 个提交`}>
            <ArrowUp size={12} strokeWidth={1.75} />
            {status.ahead}
          </span>
        ) : null}
        {status?.behind ? (
          <span className="flex items-center text-xs text-tertiary" title={`落后远端 ${status.behind} 个提交`}>
            <ArrowDown size={12} strokeWidth={1.75} />
            {status.behind}
          </span>
        ) : null}
        <span className="flex-1" />
        <IconButton label="刷新" size="sm" icon={<RefreshCw />} onClick={() => void reload()} />
      </Toolbar>

      <div className="flex shrink-0 flex-col gap-2 border-b border-border p-2">
        <Textarea
          autoResize
          rows={2}
          maxHeight={160}
          value={message}
          placeholder={`提交说明（${modKey}+Enter 提交）`}
          aria-label="提交说明"
          className="selectable"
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
          icon={<GitCommitHorizontal />}
          loading={committing}
          disabled={!canCommit}
          onClick={() => void commit()}
        >
          {commitLabel}
        </Button>
      </div>

      <ScrollArea className="flex-1 px-1.5 py-1">
        {staged.length === 0 && changes.length === 0 ? (
          <EmptyState icon={<Check />} title="工作区很干净" description="没有需要提交的改动。" />
        ) : (
          <>
            {staged.length > 0 ? (
              <Section
                title="暂存的更改"
                count={staged.length}
                folded={folded.staged}
                onToggle={() => setFolded((f) => ({ ...f, staged: !f.staged }))}
                action={
                  <IconButton
                    label="全部取消暂存"
                    size="xs"
                    icon={<Minus />}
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
                      <IconButton label="取消暂存" size="xs" icon={<Minus />} onClick={() => void unstage([e.path])} />
                    }
                  />
                ))}
              </Section>
            ) : null}
            {changes.length > 0 ? (
              <Section
                title="更改"
                count={changes.length}
                folded={folded.changes}
                onToggle={() => setFolded((f) => ({ ...f, changes: !f.changes }))}
                action={
                  <IconButton
                    label="全部暂存"
                    size="xs"
                    icon={<Plus />}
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
                            label="打开文件"
                            size="xs"
                            icon={<FileCode />}
                            onClick={() => useApp.getState().openPanel('files', { filePath: e.path })}
                          />
                        ) : null}
                        <IconButton label="暂存" size="xs" icon={<Plus />} onClick={() => void stage([e.path])} />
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
          className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-xs font-medium text-secondary outline-none focus-visible:outline-2 focus-visible:outline-accent"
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
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(rowClass, 'pl-6', entry.code === 'D' && '[&_.git-name]:line-through')}
      title={`${entry.path} · ${info.label}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <FileIcon name={entry.path} className="text-secondary" />
      <span className="git-name shrink-0 truncate">{baseName(entry.path)}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-tertiary">{dirName(entry.path)}</span>
      {busy ? (
        <Spinner size="sm" className="text-tertiary" />
      ) : (
        <span className={rowActionsClass} onClick={(e) => e.stopPropagation()}>
          {action}
        </span>
      )}
      <span className={cn('w-4 shrink-0 text-center font-mono text-xs font-semibold', info.className)} aria-label={info.label}>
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
  const [diff, setDiff] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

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
        <span className="shrink-0 px-1 text-xs text-tertiary">{target.staged ? '已暂存' : '工作区'}</span>
      </DetailHeader>
      {error ? (
        <EmptyState className="flex-1" title="无法生成对比" description={error} action={<Button onClick={onBack}>返回</Button>} />
      ) : diff === null ? (
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : (
        <div className="selectable relative min-h-0 flex-1">
          <div className="absolute inset-0">
            <DiffView original={diff.before} modified={diff.after} language={baseName(target.path)} />
          </div>
        </div>
      )}
    </div>
  );
}
