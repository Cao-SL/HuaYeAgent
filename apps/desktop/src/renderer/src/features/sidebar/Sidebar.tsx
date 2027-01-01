import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { CalendarClock, Archive, Blocks, FolderPlus, Images, PanelLeftClose, Search, Server, Settings, SquarePen, X } from 'lucide-react';
import { Button, IconButton, ScrollArea, cn, formatShortcut, toast } from '@huaye/ui';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../i18n';
import { api, isMac } from '../../lib/api';
import { useKeys } from '../../lib/keybindings';
import { buildSidebarGroups, runStatus, sessionStatus, type RunStatus } from '../../lib/sidebar-list';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { focusComposer } from '../command/use-shortcuts';
import { openProjectFolder } from './actions';
import { ConversationRow, ROW_HEIGHT } from './ConversationRow';
import { FILTER_LABELS } from './GroupSortMenu';
import { LazyRows } from './LazyRows';
import { GroupSortBar, SessionGroup } from './SessionGroup';

function NavItem({
  icon,
  label,
  shortcut,
  current,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: string;
  current?: boolean;
  onClick(): void;
}): ReactElement {
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'flex h-7 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors duration-fast outline-none',
        'focus-visible:ring-2 focus-visible:ring-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:[stroke-width:1.75]',
        current ? 'bg-muted text-primary' : 'text-secondary hover:bg-subtle hover:text-primary',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {shortcut && <span className="shrink-0 text-xs text-tertiary">{formatShortcut(shortcut)}</span>}
    </button>
  );
}

function Navigation(): ReactElement {
  const view = useApp((s) => s.view);
  const drafting = useApp((s) => s.view === 'chat' && s.activeId === null);
  const newKeys = useKeys('new');
  const t = useT();
  return (
    <nav aria-label={t('sidebar.navigation')} className="shrink-0 space-y-px px-2 pb-1">
      <NavItem
        icon={<SquarePen />}
        label={t('common.newChat')}
        shortcut={newKeys}
        current={drafting}
        onClick={() => {
          useApp.getState().newConversation(null);
          requestAnimationFrame(focusComposer);
        }}
      />
      <NavItem icon={<Images />} label={t('nav.works')} current={view === 'works'} onClick={() => useApp.getState().setView('works')} />
      <NavItem icon={<CalendarClock />} label={t('scheduled.title')} current={view === 'scheduled'} onClick={() => useApp.getState().setView('scheduled')} />
      <NavItem icon={<Blocks />} label={t('nav.extensions')} onClick={() => useApp.getState().openSettings('mcp')} />
    </nav>
  );
}

function SearchBox({ onClose }: { onClose(): void }): ReactElement {
  const search = useApp((s) => s.search);
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useT();
  useEffect(() => {
    // 已经展开时再按快捷键：选中旧关键词，直接输入就能换一个
    const focus = (): void => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('huaye:focus-search', focus);
    return () => window.removeEventListener('huaye:focus-search', focus);
  }, []);
  return (
    <div className="shrink-0 px-2 pb-1">
      <div className="flex h-7 items-center gap-2 rounded-md bg-subtle px-2 text-sm text-tertiary focus-within:ring-2 focus-within:ring-accent">
        <Search className="size-4 shrink-0" strokeWidth={1.75} />
        <input
          ref={inputRef}
          autoFocus
          aria-label={t('sidebar.searchPlaceholder')}
          value={search}
          onChange={(e) => useApp.getState().setSearch(e.target.value)}
          onBlur={() => !search.trim() && onClose()}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
            e.stopPropagation();
            onClose();
          }}
          placeholder={t('sidebar.searchPlaceholder')}
          className="h-full min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-tertiary"
        />
        {search && (
          <IconButton
            size="xs"
            label={t('sidebar.clearSearch')}
            icon={<X />}
            // 不让输入框先失焦，清空后可以接着输入
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              useApp.getState().setSearch('');
              inputRef.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}

const SEARCH_DEBOUNCE_MS = 200;

/** 标题或正文命中的会话 id；第一次结果回来之前是 null。继续输入时保留上一次的结果，避免列表闪烁 */
function useSearchHits(query: string): string[] | null {
  const [hits, setHits] = useState<string[] | null>(null);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      api.conversations
        .list({ query })
        .then((list) => !stale && setHits(list.map((c) => c.id)))
        .catch((e: Error) => !stale && toast.error(e.message));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query]);
  return hits;
}

function SearchResults({ query }: { query: string }): ReactElement | null {
  const hits = useSearchHits(query);
  const conversations = useApp((s) => s.conversations);
  const t = useT();
  // 只用命中的 id，内容取本地列表：改名、删除、归档后结果立即跟着变
  const results = useMemo(() => {
    const byId = new Map(conversations.map((c) => [c.id, c]));
    return hits?.flatMap((id) => byId.get(id) ?? []);
  }, [hits, conversations]);
  if (!results) return null;
  if (results.length === 0) return <div className="px-2 py-6 text-center text-sm text-tertiary">{t('sidebar.noMatches')}</div>;
  return (
    <div className="space-y-px">
      <LazyRows items={results} rowHeight={ROW_HEIGHT} render={(c) => <ConversationRow key={c.id} c={c} />} />
    </div>
  );
}

function SessionList(): ReactElement {
  const conversations = useApp((s) => s.conversations);
  const projects = useApp((s) => s.projects);
  const prefs = useApp((s) => s.sidebar);
  const viewingId = useApp((s) => (s.view === 'chat' ? s.activeId : null));
  // 流式输出时 runs 每个字都在变，这里只关心运行状态，浅比较后不会跟着重渲染
  const running = useChat(
    useShallow((s) => {
      const out: Record<string, RunStatus | undefined> = {};
      for (const id of Object.keys(s.runs)) out[id] = runStatus(s.runs[id]);
      return out;
    }),
  );
  const t = useT();

  const groups = useMemo(
    () =>
      buildSidebarGroups({
        conversations,
        projects,
        prefs,
        statusOf: (c) => sessionStatus(c.unread, running[c.id], c.id === viewingId),
      }),
    [conversations, projects, prefs, running, viewingId],
  );

  if (groups.length > 0) {
    return (
      <div className="space-y-2">
        {groups.map((g, i) => (
          <SessionGroup key={g.key} group={g} first={i === 0} />
        ))}
      </div>
    );
  }
  if (prefs.filter !== 'all') {
    return (
      <>
        <GroupSortBar />
        <div className="flex flex-col items-start gap-2 px-2 py-2 text-xs text-tertiary">
          {t('sidebar.filterEmpty', { filter: t(FILTER_LABELS[prefs.filter]) })}
          <Button size="sm" onClick={() => useApp.getState().setSidebarPrefs({ filter: 'all' })}>
            {t('sidebar.filterReset')}
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      {projects.length > 0 && <GroupSortBar />}
      <div className="flex flex-col items-start gap-2 px-2 py-2 text-xs text-tertiary">
        {t('sidebar.empty')}
        {projects.length === 0 && (
          <>
            <Button size="sm" icon={<FolderPlus />} onClick={() => void openProjectFolder()}>
              {t('common.openFolder')}
            </Button>
            <Button size="sm" icon={<Server />} onClick={() => useApp.getState().setConnectRemoteOpen(true)}>
              {t('remote.connect')}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

export function Sidebar(): ReactElement {
  const query = useApp((s) => s.search.trim());
  const view = useApp((s) => s.view);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const searchKeys = useKeys('search');
  const collapseKeys = useKeys('toggle-sidebar');
  const settingsKeys = useKeys('settings');
  // 收起侧栏再打开时，还在进行的搜索要接着显示
  const [searchOpen, setSearchOpen] = useState(query !== '');
  const t = useT();

  useEffect(() => {
    const open = (): void => setSearchOpen(true);
    window.addEventListener('huaye:focus-search', open);
    return () => window.removeEventListener('huaye:focus-search', open);
  }, []);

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
        <IconButton
          label={t('sidebar.searchPlaceholder')}
          shortcut={searchKeys}
          icon={<Search />}
          size="sm"
          aria-expanded={searchOpen}
          // 不让搜索框先失焦：空搜索框失焦会收起，紧接着又被这次点击打开，会闪一下
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => window.dispatchEvent(new Event('huaye:focus-search'))}
        />
        <IconButton
          label={t('sidebar.collapse')}
          shortcut={collapseKeys}
          icon={<PanelLeftClose />}
          size="sm"
          onClick={() => useApp.getState().toggleSidebar()}
        />
      </div>

      <Navigation />
      {searchOpen && (
        <SearchBox
          onClose={() => {
            useApp.getState().setSearch('');
            setSearchOpen(false);
          }}
        />
      )}

      <ScrollArea data-scroll-root="" className="min-h-0 flex-1 px-2 pt-2 pb-3" fade>
        {query ? <SearchResults query={query} /> : <SessionList />}
      </ScrollArea>

      <div className="shrink-0 space-y-px px-2 py-2">
        <NavItem
          icon={<Archive />}
          label={t('nav.archived')}
          current={view === 'archived'}
          onClick={() => useApp.getState().setView('archived')}
        />
        <NavItem
          icon={<Settings />}
          label={t('common.settings')}
          shortcut={settingsKeys}
          current={settingsOpen}
          onClick={() => useApp.getState().openSettings()}
        />
      </div>
    </div>
  );
}
