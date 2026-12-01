import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ChevronRight,
  Download,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  ScrollArea,
  Tooltip,
  cn,
  toast,
  toastUndo,
} from '@huaye/ui';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import { api, isMac, modKey } from '../../lib/api';
import { TIME_GROUP_LABELS, displayTitle, groupConversations } from '../../lib/format';
import { t as translate, useT } from '../../i18n';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';

export async function deleteConversation(c: ConversationRecord): Promise<void> {
  const token = await api.conversations.delete(c.id);
  useApp.getState().removeConversation(c.id);
  toastUndo(translate('sidebar.deleted', { title: displayTitle(c.title) }), () => {
    void api.conversations.undoDelete(token).then((restored) => {
      if (restored) useApp.getState().upsertConversation(restored);
    });
  });
}

export async function openProjectFolder(): Promise<ProjectRecord | null> {
  try {
    const p = await api.projects.add();
    if (!p) return null;
    await useApp.getState().refreshProjects();
    useApp.getState().newConversation(p.id);
    return p;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

function ConversationRow({ c, depth = 0 }: { c: ConversationRecord; depth?: number }): ReactElement {
  const active = useApp((s) => s.activeId === c.id);
  const running = useChat((s) => !!s.runs[c.id]);
  const waiting = useChat((s) => (s.runs[c.id]?.approvals.length ?? 0) > 0);
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useT();

  const commitRename = async (title: string) => {
    setEditing(false);
    const next = title.trim();
    if (!next || next === c.title || next === displayTitle(c.title)) return;
    useApp.getState().upsertConversation(await api.conversations.update(c.id, { title: next }));
  };

  const togglePin = async () => {
    useApp.getState().upsertConversation(await api.conversations.update(c.id, { pinned: !c.pinned }));
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => !editing && useApp.getState().selectConversation(c.id)}
      onDoubleClick={() => {
        setEditing(true);
        requestAnimationFrame(() => inputRef.current?.select());
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !editing) useApp.getState().selectConversation(c.id);
        if (e.key === 'F2') setEditing(true);
      }}
      className={cn(
        'group relative flex h-7 items-center gap-2 rounded-md pr-1 text-sm outline-none transition-colors',
        'focus-visible:ring-2 focus-visible:ring-accent',
        active ? 'bg-muted text-primary' : 'text-secondary hover:bg-subtle hover:text-primary',
      )}
      style={{ paddingLeft: 10 + depth * 14 }}
    >
      {editing ? (
        <input
          ref={inputRef}
          autoFocus
          defaultValue={displayTitle(c.title)}
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => void commitRename(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') void commitRename(e.currentTarget.value);
            if (e.key === 'Escape') setEditing(false);
          }}
          className="h-5 min-w-0 flex-1 rounded-sm bg-surface px-1 text-sm text-primary outline-none ring-2 ring-accent"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{displayTitle(c.title)}</span>
      )}
      {running && !editing && (
        <Tooltip content={waiting ? t('sidebar.waitingApproval') : t('sidebar.running')}>
          <span className={cn('pulse-dot size-1.5 shrink-0 rounded-full', waiting ? 'bg-warning' : 'bg-accent')} />
        </Tooltip>
      )}
      {c.pinned && !running && !editing && <Pin className="size-3 shrink-0 text-tertiary group-hover:hidden" strokeWidth={1.75} />}
      {!editing && (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('common.moreActions')}
              onClick={(e) => e.stopPropagation()}
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-sm text-tertiary hover:bg-muted hover:text-primary',
                menuOpen ? 'flex' : 'hidden group-hover:flex',
              )}
            >
              <MoreHorizontal className="size-3.5" strokeWidth={1.75} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem icon={<Pencil />} onSelect={() => setEditing(true)} shortcut="F2">
              {t('common.rename')}
            </DropdownMenuItem>
            <DropdownMenuItem icon={c.pinned ? <PinOff /> : <Pin />} onSelect={() => void togglePin()}>
              {c.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
            </DropdownMenuItem>
            <DropdownMenuItem icon={<Download />} onSelect={() => void api.conversations.exportMarkdown(c.id)}>
              {t('sidebar.exportMarkdown')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem danger icon={<Trash2 />} onSelect={() => void deleteConversation(c)}>
              {t('common.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function SectionLabel({ children, action }: { children: string; action?: ReactElement }): ReactElement {
  return (
    <div className="group/section flex h-7 items-center justify-between px-2.5 pt-2 text-xs font-medium text-tertiary">
      <span>{children}</span>
      {action && <span className="opacity-0 transition-opacity group-hover/section:opacity-100">{action}</span>}
    </div>
  );
}

function ProjectGroup({ p, conversations }: { p: ProjectRecord; conversations: ConversationRecord[] }): ReactElement {
  const currentProject = useApp((s) => s.currentProjectId());
  const [open, setOpen] = useState(currentProject === p.id);
  const [showAll, setShowAll] = useState(false);
  const t = useT();
  const visible = showAll ? conversations : conversations.slice(0, 5);
  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => e.key === 'Enter' && setOpen(!open)}
        className={cn(
          'group flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm text-secondary transition-colors hover:bg-subtle hover:text-primary',
          currentProject === p.id && 'text-primary',
        )}
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-tertiary transition-transform duration-fast', open && 'rotate-90')} strokeWidth={1.75} />
        <FolderOpen className="size-4 shrink-0 text-accent" strokeWidth={1.75} />
        <Tooltip content={p.path} side="right">
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
        </Tooltip>
        <span className="hidden items-center group-hover:flex">
          <IconButton
            size="xs"
            label={t('sidebar.newChatInProject')}
            icon={<MessageSquarePlus />}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(true);
              useApp.getState().newConversation(p.id);
            }}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('sidebar.projectActions')}
                onClick={(e) => e.stopPropagation()}
                className="flex size-5 items-center justify-center rounded-sm text-tertiary hover:bg-muted hover:text-primary"
              >
                <MoreHorizontal className="size-3.5" strokeWidth={1.75} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem icon={<FolderOpen />} onSelect={() => void api.system.showItemInFolder(p.path)}>
                {isMac ? t('common.showInFinder') : t('common.showInExplorer')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                danger
                icon={<X />}
                onSelect={async () => {
                  await api.projects.remove(p.id);
                  await useApp.getState().refreshProjects();
                  toast(t('sidebar.projectRemoved'));
                }}
              >
                {t('sidebar.removeFromList')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
      {open && (
        <div className="mt-0.5 space-y-px">
          {visible.map((c) => (
            <ConversationRow key={c.id} c={c} depth={1} />
          ))}
          {conversations.length === 0 && <div className="py-1 pl-9 text-xs text-tertiary">{t('sidebar.noChats')}</div>}
          {conversations.length > 5 && (
            <button type="button" onClick={() => setShowAll(!showAll)} className="h-6 pl-9 text-xs text-tertiary hover:text-secondary">
              {showAll ? t('common.showLess') : t('sidebar.showAll', { count: conversations.length })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function Sidebar(): ReactElement {
  const conversations = useApp((s) => s.conversations);
  const projects = useApp((s) => s.projects);
  const search = useApp((s) => s.search);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const searchRef = useRef<HTMLInputElement>(null);
  const t = useT();
  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener('huaye:focus-search', focus);
    return () => window.removeEventListener('huaye:focus-search', focus);
  }, []);

  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => (q ? conversations.filter((c) => displayTitle(c.title).toLowerCase().includes(q)) : conversations), [conversations, q]);
  const chats = useMemo(() => groupConversations(filtered.filter((c) => !c.projectId || q)), [filtered, q]);
  const byProject = useMemo(() => {
    const m = new Map<string, ConversationRecord[]>();
    for (const c of conversations) if (c.projectId) m.set(c.projectId, [...(m.get(c.projectId) ?? []), c]);
    return m;
  }, [conversations]);

  return (
    <div className="flex h-full flex-col">
      {/* 标题栏区域：macOS 红绿灯在左侧，需要让出位置 */}
      <div className={cn('drag flex h-[52px] shrink-0 items-center justify-end gap-0.5 pr-2', isMac ? 'pl-[78px]' : 'pl-3')}>
        {!isMac && (
          <div className="mr-auto flex items-center gap-2 text-sm font-semibold text-primary">
            <span className="flex size-5 items-center justify-center rounded-md bg-accent text-xs font-semibold text-on-accent">H</span>
            HuaYe
          </div>
        )}
        <IconButton label={t('sidebar.collapse')} shortcut={`${modKey}+B`} icon={<PanelLeftClose />} size="sm" onClick={() => useApp.getState().toggleSidebar()} />
        <IconButton label={t('common.newChat')} shortcut={`${modKey}+N`} icon={<MessageSquarePlus />} size="sm" onClick={() => useApp.getState().newConversation(null)} />
      </div>

      <div className="px-2.5 pb-1">
        <div className="flex h-7 items-center gap-1.5 rounded-md bg-subtle px-2 text-sm text-tertiary focus-within:ring-2 focus-within:ring-accent">
          <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            ref={searchRef}
            value={search}
            onChange={(e) => useApp.getState().setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && useApp.getState().setSearch('')}
            placeholder={t('sidebar.searchPlaceholder')}
            className="h-full min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-tertiary"
          />
          {search && (
            <button type="button" aria-label={t('sidebar.clearSearch')} onClick={() => useApp.getState().setSearch('')} className="text-tertiary hover:text-primary">
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2" fade>
        {!q && (
          <>
            <SectionLabel action={<IconButton size="xs" label={t('common.openFolder')} icon={<FolderPlus />} onClick={() => void openProjectFolder()} />}>
              {t('sidebar.projects')}
            </SectionLabel>
            {projects.length === 0 ? (
              <button
                type="button"
                onClick={() => void openProjectFolder()}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
              >
                <FolderPlus className="size-4" strokeWidth={1.75} />
                {t('sidebar.openFolderToCode')}
              </button>
            ) : (
              <div className="space-y-px">
                {projects.map((p) => (
                  <ProjectGroup key={p.id} p={p} conversations={byProject.get(p.id) ?? []} />
                ))}
              </div>
            )}
          </>
        )}

        {chats.map(([group, list]) => (
          <div key={group}>
            <SectionLabel>{t(TIME_GROUP_LABELS[group])}</SectionLabel>
            <div className="space-y-px">
              {list.map((c) => (
                <ConversationRow key={c.id} c={c} />
              ))}
            </div>
          </div>
        ))}
        {q && filtered.length === 0 && <div className="px-2.5 py-6 text-center text-sm text-tertiary">{t('sidebar.noMatches')}</div>}
        {/* 项目下已有对话时不算空：提示语会让人以为对话丢了 */}
        {!q && conversations.length === 0 && (
          <div className="px-2.5 py-4 text-xs leading-relaxed text-tertiary">{t('sidebar.empty')}</div>
        )}
        <div className="h-3" />
      </ScrollArea>

      <div className="flex shrink-0 items-center gap-1 px-2 py-2">
        <button
          type="button"
          onClick={() => useApp.getState().openSettings()}
          className={cn(
            'flex h-7 flex-1 items-center gap-2 rounded-md px-2.5 text-sm text-secondary transition-colors hover:bg-subtle hover:text-primary',
            settingsOpen && 'bg-subtle text-primary',
          )}
        >
          <Settings className="size-4" strokeWidth={1.75} />
          {t('common.settings')}
          <span className="ml-auto text-xs text-tertiary">{modKey === '⌘' ? '⌘,' : 'Ctrl+,'}</span>
        </button>
      </div>
    </div>
  );
}
