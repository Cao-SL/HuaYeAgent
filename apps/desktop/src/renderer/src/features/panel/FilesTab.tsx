import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import {
  ChevronRight,
  ChevronsDownUp,
  ClipboardCopy,
  Ellipsis,
  ExternalLink,
  FilePlus,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Trash,
  X,
} from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Input,
  ScrollArea,
  Skeleton,
  cn,
  copyText,
  toast,
} from '@huaye/ui';
import type { FileNode } from '../../../../shared/api';
import { api, isMac, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { FileEditor, dropDraft, hasDraft, moveDraft } from './FileEditor';
import {
  FileIcon,
  Toolbar,
  attempt,
  baseName,
  dirName,
  errMsg,
  joinPath,
  rowActionsClass,
  rowClass,
  useDebouncedCallback,
} from './shared';
import { t as translate } from '../../i18n/core';
import { useT, type MessageKey } from '../../i18n';

type Pending =
  | { kind: 'create'; parent: string; type: 'file' | 'dir' }
  | { kind: 'rename'; path: string; type: 'file' | 'dir' };

interface MenuState {
  x: number;
  y: number;
  /** null 表示在空白处右键：针对项目根 */
  node: FileNode | null;
}

const REVEAL_LABEL: MessageKey = isMac ? 'common.showInFinder' : 'common.showInExplorer';

function sortNodes(list: FileNode[]): FileNode[] {
  return [...list].sort((a, b) =>
    a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

/** 缩进按 4px 栅格（--spacing）计算，避免硬编码像素 */
function indent(depth: number): string {
  return `calc(var(--spacing) * ${2 + depth * 4})`;
}

function ancestors(path: string): string[] {
  const parts = path.split('/');
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
  return out;
}

const isUnder = (p: string, base: string): boolean => p === base || p.startsWith(`${base}/`);

export function FilesTab({ projectId }: { projectId: string }): ReactElement {
  const filePath = useApp((s) => s.panel.filePath);
  const tr = useT();
  const [tree, setTree] = useState<Record<string, FileNode[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [rootState, setRootState] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[] | null>(null);
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadDir = useCallback(
    async (dir: string) => {
      const list = await api.files.list(projectId, dir);
      setTree((t) => ({ ...t, [dir]: sortNodes(list) }));
    },
    [projectId],
  );

  useEffect(() => {
    let cancelled = false;
    loadDir('')
      .then(() => !cancelled && setRootState({ loading: false, error: null }))
      .catch((e: unknown) => !cancelled && setRootState({ loading: false, error: errMsg(e) }));
    return () => {
      cancelled = true;
    };
  }, [loadDir]);

  const refresh = useCallback(async () => {
    const dirs = ['', ...expandedRef.current];
    await Promise.all(
      dirs.map((d) =>
        loadDir(d).catch(() => {
          // 目录已被删除/改名：从展开集合中移除，子树自然消失
          setExpanded((prev) => {
            const next = new Set(prev);
            next.delete(d);
            return next;
          });
          setTree((t) => {
            const next = { ...t };
            delete next[d];
            return next;
          });
        }),
      ),
    );
  }, [loadDir]);

  const refreshSoon = useDebouncedCallback(() => void refresh(), 250);
  useEffect(
    () =>
      onEvent('files:changed', (e) => {
        if (e.projectId === projectId) refreshSoon();
      }),
    [projectId, refreshSoon],
  );

  const expandTo = useCallback(
    (path: string) => {
      const dirs = ancestors(path);
      if (dirs.length === 0) return;
      setExpanded((prev) => new Set([...prev, ...dirs]));
      for (const d of dirs) void loadDir(d).catch(() => undefined);
    },
    [loadDir],
  );

  // 对话里点文件会 openPanel('files', {filePath})：在树中定位并展开它的上级目录
  useEffect(() => {
    if (!filePath) return;
    setSelected(filePath);
    expandTo(filePath);
  }, [filePath, expandTo]);

  // 模糊搜索：输入停顿 150ms 再查，过期结果丢弃
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      api.files
        .search(projectId, q)
        .then((r) => !cancelled && setResults(r))
        .catch(() => !cancelled && setResults([]));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, projectId]);

  const openFile = (path: string): void => {
    setSelected(path);
    useApp.getState().openPanel('files', { filePath: path });
  };
  const closeFile = useCallback(() => {
    useApp.getState().openPanel('files', { filePath: undefined });
    // 回到列表后把焦点还给树，键盘用户可以继续上下浏览
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[data-selected]')?.focus());
  }, []);

  const toggle = (dir: string): void => {
    const opening = !expanded.has(dir);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (opening) next.add(dir);
      else next.delete(dir);
      return next;
    });
    if (opening) void loadDir(dir).catch((e: unknown) => toast.error(translate('files.readDirFailed'), { description: errMsg(e) }));
  };

  /** 新建的目标目录：选中目录则建在里面，选中文件则建在同级 */
  const targetDir = (node: FileNode | null): string => {
    if (node) return node.type === 'dir' ? node.path : dirName(node.path);
    if (!selected) return '';
    const sel = findNode(tree, selected);
    if (sel?.type === 'dir') return sel.path;
    return dirName(selected);
  };

  const startCreate = (parent: string, type: 'file' | 'dir'): void => {
    if (parent) {
      setExpanded((prev) => new Set(prev).add(parent));
      void loadDir(parent).catch(() => undefined);
    }
    setQuery('');
    setPending({ kind: 'create', parent, type });
  };

  const commitPending = async (value: string): Promise<void> => {
    const p = pending;
    setPending(null);
    const name = value.trim();
    if (!p || !name) return;
    if (p.kind === 'create') {
      const path = joinPath(p.parent, name);
      const ok = await attempt(async () => {
        await api.files.create(projectId, path, p.type);
        return true;
      }, p.type === 'dir' ? translate('files.newFolderFailed') : translate('files.newFileFailed'));
      if (!ok) return;
      await loadDir(p.parent).catch(() => undefined);
      setSelected(path);
      if (p.type === 'file') openFile(path);
      return;
    }
    if (name === baseName(p.path)) return;
    const to = joinPath(dirName(p.path), name);
    const ok = await attempt(async () => {
      await api.files.rename(projectId, p.path, to);
      return true;
    }, translate('files.renameFailed'));
    if (!ok) return;
    moveDraft(projectId, p.path, to);
    setExpanded((prev) => new Set([...prev].map((d) => (isUnder(d, p.path) ? to + d.slice(p.path.length) : d))));
    if (filePath && isUnder(filePath, p.path)) {
      useApp.getState().openPanel('files', { filePath: to + filePath.slice(p.path.length) });
    }
    setSelected(to);
    await refresh();
  };

  const remove = async (node: FileNode): Promise<void> => {
    const ok = await attempt(async () => {
      await api.files.delete(projectId, node.path);
      return true;
    }, translate('common.deleteFailed'));
    if (!ok) return;
    toast.success(translate('files.trashed'), { description: node.name });
    dropDraft(projectId, node.path);
    if (filePath && isUnder(filePath, node.path)) closeFile();
    if (selected && isUnder(selected, node.path)) setSelected(null);
    await loadDir(dirName(node.path)).catch(() => undefined);
  };

  const openMenuAt = (x: number, y: number, node: FileNode | null): void => {
    if (node) setSelected(node.path);
    setMenu({ x, y, node });
  };

  // 菜单关闭的动画期间焦点仍在菜单里，延后一帧再进入行内编辑，避免输入框一出现就失焦
  const deferred = (fn: () => void) => () => {
    setTimeout(fn, 0);
  };

  const onRowKey = (e: KeyboardEvent<HTMLDivElement>, node: FileNode): void => {
    if (pending) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (node.type === 'dir') toggle(node.path);
      else openFile(node.path);
    } else if (e.key === 'F2') {
      e.preventDefault();
      setPending({ kind: 'rename', path: node.path, type: node.type });
    } else if (e.key === 'Delete' || (isMac && e.metaKey && e.key === 'Backspace')) {
      e.preventDefault();
      void remove(node);
    } else if (e.key === 'ArrowRight' && node.type === 'dir' && !expanded.has(node.path)) {
      e.preventDefault();
      toggle(node.path);
    } else if (e.key === 'ArrowLeft' && node.type === 'dir' && expanded.has(node.path)) {
      e.preventDefault();
      toggle(node.path);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
      const i = rows.indexOf(e.currentTarget);
      rows[e.key === 'ArrowDown' ? i + 1 : i - 1]?.focus();
    }
  };

  if (filePath) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <FileEditor key={filePath} projectId={projectId} path={filePath} onBack={closeFile} onDraftChange={rerender} />
      </div>
    );
  }

  // ---- 树形列表 ----
  const rows: ReactElement[] = [];
  const renderPendingCreate = (parent: string, depth: number): void => {
    if (pending?.kind !== 'create' || pending.parent !== parent) return;
    rows.push(
      <div key={`__new__${parent}`} className={cn(rowClass, 'hover:bg-transparent')} style={{ paddingLeft: indent(depth) }}>
        <span className="size-4 shrink-0" />
        <FileIcon name="" dir={pending.type === 'dir'} className={pending.type === 'dir' ? 'text-accent' : 'text-secondary'} />
        <InlineName
          initial=""
          placeholder={pending.type === 'dir' ? tr('files.folderName') : tr('files.fileName')}
          onCommit={(v) => void commitPending(v)}
          onCancel={() => setPending(null)}
        />
      </div>,
    );
  };
  const walk = (dir: string, depth: number): void => {
    renderPendingCreate(dir, depth);
    for (const node of tree[dir] ?? []) {
      const isDir = node.type === 'dir';
      const open = isDir && expanded.has(node.path);
      const renaming = pending?.kind === 'rename' && pending.path === node.path;
      const draft = !isDir && hasDraft(projectId, node.path);
      rows.push(
        <div
          key={node.path}
          data-row=""
          role="treeitem"
          aria-expanded={isDir ? open : undefined}
          aria-selected={selected === node.path}
          tabIndex={selected === node.path || (!selected && rows.length === 0) ? 0 : -1}
          data-selected={selected === node.path ? '' : undefined}
          className={rowClass}
          style={{ paddingLeft: indent(depth) }}
          title={node.path}
          onClick={() => {
            if (renaming) return;
            setSelected(node.path);
            if (isDir) toggle(node.path);
            else openFile(node.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openMenuAt(e.clientX, e.clientY, node);
          }}
          onKeyDown={(e) => onRowKey(e, node)}
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-tertiary">
            {isDir ? (
              <ChevronRight
                size={14}
                strokeWidth={1.75}
                className={cn('transition-transform duration-fast', open && 'rotate-90')}
              />
            ) : null}
          </span>
          <FileIcon name={node.name} dir={isDir} open={open} className={isDir ? 'text-accent' : 'text-secondary'} />
          {renaming ? (
            <InlineName
              initial={node.name}
              onCommit={(v) => void commitPending(v)}
              onCancel={() => setPending(null)}
            />
          ) : (
            <span className="min-w-0 truncate">{node.name}</span>
          )}
          {draft ? <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={tr('editor.unsaved')} /> : null}
          {renaming ? null : (
            <span className={rowActionsClass}>
              <IconButton
                label={tr('common.moreActions')}
                size="xs"
                icon={<Ellipsis />}
                hideTooltip
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  openMenuAt(r.left, r.bottom, node);
                }}
              />
            </span>
          )}
        </div>,
      );
      if (open) walk(node.path, depth + 1);
    }
  };
  walk('', 0);

  const menuNode = menu?.node ?? null;
  const menuDir = menuNode === null || menuNode.type === 'dir';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        <Input
          ref={searchRef}
          size="sm"
          value={query}
          placeholder={tr('files.search')}
          aria-label={tr('files.search')}
          leading={<Search />}
          trailing={
            query ? (
              <IconButton label={tr('files.clear')} size="xs" icon={<X />} hideTooltip onClick={() => setQuery('')} />
            ) : undefined
          }
          className="min-w-0 flex-1"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setQuery('');
            } else if (e.key === 'Enter' && results?.[0]) {
              openFile(results[0]);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              listRef.current?.querySelector<HTMLElement>('[data-row]')?.focus();
            }
          }}
        />
        <IconButton label={tr('files.newFile')} size="sm" icon={<FilePlus />} onClick={() => startCreate(targetDir(null), 'file')} />
        <IconButton label={tr('files.newFolder')} size="sm" icon={<FolderPlus />} onClick={() => startCreate(targetDir(null), 'dir')} />
        <IconButton label={tr('files.collapseAll')} size="sm" icon={<ChevronsDownUp />} onClick={() => setExpanded(new Set())} />
        <IconButton label={tr('common.refresh')} size="sm" icon={<RefreshCw />} onClick={() => void refresh()} />
      </Toolbar>

      <ScrollArea
        ref={listRef}
        role="tree"
        aria-label={tr('files.tree')}
        className="flex-1 px-1.5 py-1"
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt(e.clientX, e.clientY, null);
        }}
      >
        {results !== null ? (
          results.length === 0 ? (
            <EmptyState icon={<Search />} title={tr('files.noMatch')} description={tr('files.noMatch.desc', { query: query.trim() })} />
          ) : (
            results.map((p) => (
              <div
                key={p}
                data-row=""
                role="treeitem"
                aria-selected={false}
                tabIndex={-1}
                className={rowClass}
                style={{ paddingLeft: indent(0) }}
                title={p}
                onClick={() => openFile(p)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') openFile(p);
                  else if (e.key === 'Escape') {
                    setQuery('');
                    searchRef.current?.focus();
                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const all = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
                    const i = all.indexOf(e.currentTarget);
                    const next = all[e.key === 'ArrowDown' ? i + 1 : i - 1];
                    if (next) next.focus();
                    else if (e.key === 'ArrowUp') searchRef.current?.focus();
                  }
                }}
              >
                <FileIcon name={p} className="text-secondary" />
                <span className="shrink-0 truncate">{baseName(p)}</span>
                <span className="min-w-0 truncate text-xs text-tertiary">{dirName(p)}</span>
              </div>
            ))
          )
        ) : rootState.loading ? (
          <div className="flex flex-col gap-2 p-2">
            {[0.6, 0.45, 0.7, 0.5, 0.55].map((w, i) => (
              <Skeleton key={i} className="h-4" style={{ width: `${w * 100}%` }} />
            ))}
          </div>
        ) : rootState.error ? (
          <EmptyState
            title={tr('files.loadFailed')}
            description={rootState.error}
            action={
              <Button
                onClick={() => {
                  setRootState({ loading: true, error: null });
                  loadDir('')
                    .then(() => setRootState({ loading: false, error: null }))
                    .catch((e: unknown) => setRootState({ loading: false, error: errMsg(e) }));
                }}
              >
                {tr('common.retry')}
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<FilePlus />}
            title={tr('files.empty')}
            description={tr('files.empty.desc')}
            action={<Button onClick={() => startCreate('', 'file')}>{tr('files.newFile')}</Button>}
          />
        ) : (
          rows
        )}
      </ScrollArea>

      <DropdownMenu open={menu !== null} onOpenChange={(o) => !o && setMenu(null)} modal={false}>
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden
            className="pointer-events-none fixed size-0"
            style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent onCloseAutoFocus={(e) => e.preventDefault()} className="min-w-48">
          {menuDir ? (
            <>
              <DropdownMenuItem icon={<FilePlus />} onSelect={deferred(() => startCreate(menuNode?.path ?? '', 'file'))}>
                {tr('files.newFile')}
              </DropdownMenuItem>
              <DropdownMenuItem icon={<FolderPlus />} onSelect={deferred(() => startCreate(menuNode?.path ?? '', 'dir'))}>
                {tr('files.newFolder')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {menuNode ? (
            <>
              <DropdownMenuItem
                icon={<Pencil />}
                shortcut="F2"
                onSelect={deferred(() => setPending({ kind: 'rename', path: menuNode.path, type: menuNode.type }))}
              >
                {tr('common.rename')}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<ClipboardCopy />}
                onSelect={() => void copyText(menuNode.path).then((ok) => ok && toast.success(tr('files.pathCopied')))}
              >
                {tr('files.copyPath')}
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem
            icon={<ExternalLink />}
            onSelect={() => void attempt(() => api.files.reveal(projectId, menuNode?.path ?? ''))}
          >
            {tr(REVEAL_LABEL)}
          </DropdownMenuItem>
          {menuNode ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<Trash />} danger shortcut={isMac ? 'Cmd+Backspace' : 'Del'} onSelect={() => void remove(menuNode)}>
                {tr('common.delete')}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function findNode(tree: Record<string, FileNode[]>, path: string): FileNode | undefined {
  return tree[dirName(path)]?.find((n) => n.path === path);
}

/** 行内命名输入框：Enter 确认、Esc 取消、失焦确认（与 Finder 一致） */
function InlineName({
  initial,
  placeholder,
  onCommit,
  onCancel,
}: {
  initial: string;
  placeholder?: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}): ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const [value, setValue] = useState(initial);
  const tr = useT();

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      // 只选中主文件名，改名时通常不想动扩展名
      const dot = initial.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    });
    return () => cancelAnimationFrame(id);
  }, [initial]);

  const finish = (commit: boolean): void => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };

  return (
    <Input
      ref={ref}
      size="sm"
      value={value}
      placeholder={placeholder}
      aria-label={placeholder ?? tr('models.name')}
      className="selectable h-5 min-w-0 flex-1 px-1"
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(value.trim() !== '' && value !== initial)}
    />
  );
}
