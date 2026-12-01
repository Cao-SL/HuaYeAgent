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
import { groupConversations } from '../../lib/format';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';

export async function deleteConversation(c: ConversationRecord): Promise<void> {
  const token = await api.conversations.delete(c.id);
  useApp.getState().removeConversation(c.id);
  toastUndo(`已删除「${c.title}」`, () => {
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

  const commitRename = async (title: string) => {
    setEditing(false);
    const t = title.trim();
    if (!t || t === c.title) return;
    useApp.getState().upsertConversation(await api.conversations.update(c.id, { title: t }));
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
          defaultValue={c.title}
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
        <span className="min-w-0 flex-1 truncate">{c.title}</span>
      )}
      {running && !editing && (
        <Tooltip content={waiting ? '等待你的批准' : '正在运行'}>
          <span className={cn('pulse-dot size-1.5 shrink-0 rounded-full', waiting ? 'bg-warning' : 'bg-accent')} />
        </Tooltip>
      )}
      {c.pinned && !running && !editing && <Pin className="size-3 shrink-0 text-tertiary group-hover:hidden" strokeWidth={1.75} />}
      {!editing && (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="更多操作"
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
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem icon={c.pinned ? <PinOff /> : <Pin />} onSelect={() => void togglePin()}>
              {c.pinned ? '取消置顶' : '置顶'}
            </DropdownMenuItem>
            <DropdownMenuItem icon={<Download />} onSelect={() => void api.conversations.exportMarkdown(c.id)}>
              导出为 Markdown
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem danger icon={<Trash2 />} onSelect={() => void deleteConversation(c)}>
              删除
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
            label="在此项目中新建对话"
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
                aria-label="项目操作"
                onClick={(e) => e.stopPropagation()}
                className="flex size-5 items-center justify-center rounded-sm text-tertiary hover:bg-muted hover:text-primary"
              >
                <MoreHorizontal className="size-3.5" strokeWidth={1.75} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem icon={<FolderOpen />} onSelect={() => void api.system.showItemInFolder(p.path)}>
                在{isMac ? '访达' : '资源管理器'}中显示
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                danger
                icon={<X />}
                onSelect={async () => {
                  await api.projects.remove(p.id);
                  await useApp.getState().refreshProjects();
                  toast('已从列表中移除项目（文件不受影响）');
                }}
              >
                从列表移除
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
          {conversations.length === 0 && <div className="py-1 pl-9 text-xs text-tertiary">暂无对话</div>}
          {conversations.length > 5 && (
            <button type="button" onClick={() => setShowAll(!showAll)} className="h-6 pl-9 text-xs text-tertiary hover:text-secondary">
              {showAll ? '收起' : `显示全部 ${conversations.length} 个`}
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
  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener('huaye:focus-search', focus);
    return () => window.removeEventListener('huaye:focus-search', focus);
  }, []);

  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => (q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : conversations), [conversations, q]);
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
        <IconButton label="收起侧栏" shortcut={`${modKey}+B`} icon={<PanelLeftClose />} size="sm" onClick={() => useApp.getState().toggleSidebar()} />
        <IconButton label="新对话" shortcut={`${modKey}+N`} icon={<MessageSquarePlus />} size="sm" onClick={() => useApp.getState().newConversation(null)} />
      </div>

      <div className="px-2.5 pb-1">
        <div className="flex h-7 items-center gap-1.5 rounded-md bg-subtle px-2 text-sm text-tertiary focus-within:ring-2 focus-within:ring-accent">
          <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            ref={searchRef}
            value={search}
            onChange={(e) => useApp.getState().setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && useApp.getState().setSearch('')}
            placeholder="搜索对话"
            className="h-full min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-tertiary"
          />
          {search && (
            <button type="button" aria-label="清除搜索" onClick={() => useApp.getState().setSearch('')} className="text-tertiary hover:text-primary">
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2" fade>
        {!q && (
          <>
            <SectionLabel action={<IconButton size="xs" label="打开文件夹" icon={<FolderPlus />} onClick={() => void openProjectFolder()} />}>
              项目
            </SectionLabel>
            {projects.length === 0 ? (
              <button
                type="button"
                onClick={() => void openProjectFolder()}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
              >
                <FolderPlus className="size-4" strokeWidth={1.75} />
                打开文件夹开始编程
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
            <SectionLabel>{q ? `${group}` : group}</SectionLabel>
            <div className="space-y-px">
              {list.map((c) => (
                <ConversationRow key={c.id} c={c} />
              ))}
            </div>
          </div>
        ))}
        {q && filtered.length === 0 && <div className="px-2.5 py-6 text-center text-sm text-tertiary">没有匹配的对话</div>}
        {/* 项目下已有对话时不算空：提示语会让人以为对话丢了 */}
        {!q && conversations.length === 0 && (
          <div className="px-2.5 py-4 text-xs leading-relaxed text-tertiary">还没有对话。在右侧输入框中开始第一段对话吧。</div>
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
          设置
          <span className="ml-auto text-xs text-tertiary">{modKey === '⌘' ? '⌘,' : 'Ctrl+,'}</span>
        </button>
      </div>
    </div>
  );
}
