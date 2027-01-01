import { useMemo, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Archive, ArchiveRestore, ArrowLeftRight, ChevronDown, Rows3, Download, PanelLeft, PanelRight, Pencil, Pin, PinOff, SquarePen, Trash2, X } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Tooltip,
  cn,
} from '@huaye/ui';
import type { ConversationRecord, KeybindingOverrides } from '@huaye/shared';
import { api, isMac } from '../../lib/api';
import { displayTitle } from '../../lib/format';
import { keysOf, useKeys } from '../../lib/keybindings';
import { TRANSCRIPT_MODES, useApp, useIsFocusedSide, useScopedConversationId, type PaneId, type TranscriptMode } from '../../stores/app';
import { TRANSCRIPT_LABELS } from '../command/use-shortcuts';
import { useChanges } from '../../stores/changes';
import { useChat } from '../../stores/chat';
import { exportToFile, useExporting } from '../../stores/exports';
import { useRunningTaskCount } from '../../stores/tasks';
import { PANES, PANE_TOGGLES } from '../panel/registry';
import { archiveConversation, deleteConversation, unarchiveConversation } from '../sidebar/actions';
import { ChapterMenu } from './ChapterMenu';
import { chaptersOf } from './chapters';
import { SPLIT_CLOSE_ATTR } from './split-close';
import { useT } from '../../i18n';

/** 面板开关现在的快捷键；没有对应命令或被用户关掉了就没有 */
function paneKeys(id: PaneId, overrides: KeybindingOverrides | undefined): string | undefined {
  const { command } = PANES[id];
  return command && keysOf(command, overrides);
}

/** 标题栏右侧的面板开关：点一下开，再点一下关；几个面板可以同时开着 */
function PaneToggle({ id, label, icon, children }: { id: PaneId; label: string; icon: ReactNode; children?: ReactNode }): ReactElement {
  const open = useApp((s) => s.panel.panes.includes(id));
  const shortcut = useApp((s) => paneKeys(id, s.settings.keybindings));
  return (
    <Tooltip content={label} shortcut={shortcut} side="bottom">
      <button
        type="button"
        aria-label={label}
        aria-pressed={open}
        onClick={() => useApp.getState().togglePanel(id)}
        className={cn(
          'flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs tabular-nums transition-colors duration-fast',
          'outline-none focus-visible:ring-2 focus-visible:ring-accent [&_svg]:size-4 [&_svg]:[stroke-width:1.75]',
          open ? 'bg-accent-soft text-accent' : 'text-secondary hover:bg-subtle hover:text-primary',
        )}
      >
        {icon}
        {children}
      </button>
    </Tooltip>
  );
}

/** 顶栏窄到放不下一排开关时（多半是分屏），收成一个菜单 */
function PaneMenu({ ids }: { ids: PaneId[] }): ReactElement {
  const panes = useApp((s) => s.panel.panes);
  const keybindings = useApp((s) => s.settings.keybindings);
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t('split.panes')} icon={<PanelRight />} tooltipSide="bottom" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ids.map((id) => (
          <DropdownMenuCheckboxItem
            key={id}
            checked={panes.includes(id)}
            shortcut={paneKeys(id, keybindings)}
            onCheckedChange={() => useApp.getState().togglePanel(id)}
          >
            {t(PANES[id].label)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 分屏时每一侧顶栏最右边的按钮 */
function SplitControls({ isRight, single, focused }: { isRight: boolean; single: boolean; focused: boolean }): ReactElement {
  const otherTitle = useApp((s) => s.conversations.find((c) => c.id === (isRight ? s.mainId : s.splitId))?.title ?? '');
  const closeKeys = useKeys('close-split');
  const t = useT();
  return (
    <>
      {single && (
        <IconButton
          label={t('split.switch', { title: displayTitle(otherTitle) })}
          icon={<ArrowLeftRight />}
          tooltipSide="bottom"
          onClick={() => useApp.getState().focusSplit(isRight ? 'main' : 'split')}
        />
      )}
      <IconButton
        {...{ [SPLIT_CLOSE_ATTR]: '' }}
        label={t('split.closeSide')}
        // 快捷键关的是有焦点的一侧
        shortcut={focused ? closeKeys : undefined}
        icon={<X />}
        tooltipSide="bottom"
        onClick={() => useApp.getState().closeSplit(isRight ? 'split' : 'main')}
      />
    </>
  );
}

/** 本会话至今改了多少行，显示在改动面板的开关上 */
function ChangeCount({ conversationId }: { conversationId: string }): ReactElement | null {
  const summary = useChanges((s) => s.summaries[conversationId]);
  if (!summary) return null;
  return (
    <span className="flex items-center gap-1">
      <span className="text-success">+{summary.added}</span>
      <span className="text-danger">−{summary.removed}</span>
    </span>
  );
}

/** 还在运行的后台命令和子代理的数量，显示在后台任务面板的开关上 */
function RunningCount({ conversationId }: { conversationId: string }): ReactElement | null {
  const count = useRunningTaskCount(conversationId);
  return count ? <span>{count}</span> : null;
}

function TitleMenu({ conv, onRename }: { conv: ConversationRecord; onRename(): void }): ReactElement {
  const t = useT();
  const transcript = useApp((s) => s.transcript);
  const exporting = useExporting('markdown', conv.id);
  const update = (patch: Partial<ConversationRecord>) =>
    void api.conversations.update(conv.id, patch).then((c) => useApp.getState().upsertConversation(c));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('header.sessionMenu')}
        title={displayTitle(conv.title)}
        className={cn(
          'no-drag flex h-7 max-w-full min-w-0 items-center gap-1 rounded-md px-2 text-sm font-medium text-primary outline-none transition-colors duration-fast',
          'hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-subtle',
        )}
      >
        <span className="truncate">{displayTitle(conv.title)}</span>
        <ChevronDown className="size-3.5 shrink-0 text-tertiary" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem icon={<Pencil />} onSelect={onRename}>
          {t('common.rename')}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon={<Rows3 />}>{t('transcript.title')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent numberKeys>
            <DropdownMenuRadioGroup value={transcript} onValueChange={(v) => useApp.getState().setTranscript(v as TranscriptMode)}>
              {TRANSCRIPT_MODES.map((m) => (
                <DropdownMenuRadioItem key={m} value={m}>
                  {t(TRANSCRIPT_LABELS[m])}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={conv.pinned ? <PinOff /> : <Pin />} onSelect={() => update({ pinned: !conv.pinned })}>
          {conv.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
        </DropdownMenuItem>
        {conv.archivedAt ? (
          <DropdownMenuItem icon={<ArchiveRestore />} onSelect={() => void unarchiveConversation(conv)}>
            {t('sidebar.unarchive')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem icon={<Archive />} onSelect={() => void archiveConversation(conv)}>
            {t('sidebar.archive')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          icon={<Download />}
          disabled={exporting}
          onSelect={() => void exportToFile('markdown', conv.id)}
        >
          {t('sidebar.exportMarkdown')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem danger icon={<Trash2 />} onSelect={() => void deleteConversation(conv)}>
          {t('chat.deleteChat')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 这一侧的消息列表，目录用它找到分隔线并滚动过去 */
export interface TranscriptHandle {
  list: RefObject<HTMLElement | null>;
  jumpTo(target: HTMLElement): void;
}

/**
 * 对话区顶栏：左边是会话标题（点开是会话菜单），右边是各面板的开关。
 * 整条是窗口拖拽区，里面的控件单独标 no-drag。
 * 分屏时面板开关只出现在有焦点的一侧：面板显示的就是这一侧的会话，点开关不会把焦点切走。
 * 目录是这一侧会话自己的导航，两侧都显示。它排在面板开关右边：点没有焦点的一侧时开关会冒出来，排在左边的话按钮会从鼠标下面移走。
 */
export function Header({ conv, title, transcript }: { conv?: ConversationRecord; title?: string; transcript?: TranscriptHandle }): ReactElement {
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const panelOpen = useApp((s) => s.panel.open);
  const id = useScopedConversationId();
  const inSplit = useApp((s) => s.splitId !== null);
  const single = useApp((s) => s.splitSingle);
  const isRight = useApp((s) => s.splitId === id);
  const focused = useIsFocusedSide();
  const sidebarKeys = useKeys('toggle-sidebar');
  const newKeys = useKeys('new');
  // 只有最左 / 最右的顶栏才需要给折叠侧栏的按钮、系统窗口按钮让位置
  const alone = !inSplit || single;
  const leftmost = alone || !isRight;
  const rightmost = alone || isRight;
  const toggles = PANE_TOGGLES.filter((p) => PANES[p].ready && !PANES[p].noToggle);
  const messages = useChat((s) => (conv ? s.messages[conv.id] : undefined));
  const chapters = useMemo(() => (messages ? chaptersOf(messages) : []), [messages]);
  const hasChapters = chapters.length > 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const t = useT();

  const startRename = (): void => {
    if (!conv) return;
    setDraft(displayTitle(conv.title));
    setEditing(true);
  };
  const commit = (): void => {
    setEditing(false);
    const next = draft.trim();
    if (!conv || !next || next === conv.title || next === displayTitle(conv.title)) return;
    void api.conversations.update(conv.id, { title: next }).then((c) => useApp.getState().upsertConversation(c));
  };

  return (
    <header
      className={cn(
        'drag @container/header flex h-[52px] shrink-0 items-center gap-1 px-3',
        // macOS 红绿灯 / Windows 和 Linux 标题栏按钮的避让区。Linux 上按钮同样叠在右上角，不让位的话最右边三个按钮会被盖住
        collapsed && leftmost && isMac && 'pl-[84px]',
        !isMac && rightmost && !panelOpen && 'pr-[140px]',
      )}
    >
      {collapsed && leftmost && (
        <div className="no-drag flex items-center gap-0.5">
          <IconButton label={t('chat.showSidebar')} shortcut={sidebarKeys} icon={<PanelLeft />} size="sm" onClick={() => useApp.getState().toggleSidebar()} />
          <IconButton label={t('common.newChat')} shortcut={newKeys} icon={<SquarePen />} size="sm" onClick={() => useApp.getState().newConversation()} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 items-center">
        {editing ? (
          <input
            autoFocus
            aria-label={t('common.rename')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setEditing(false);
            }}
            className="no-drag h-7 w-full max-w-[360px] rounded-md border border-border bg-surface px-2 text-sm font-medium text-primary outline-none focus:ring-2 focus:ring-accent"
          />
        ) : conv ? (
          <TitleMenu conv={conv} onRename={startRename} />
        ) : (
          <span className="truncate px-2 text-sm font-medium text-primary">{title}</span>
        )}
      </div>
      <div className="no-drag flex shrink-0 items-center gap-0.5">
        {focused && (
          <>
            {/* 多了目录按钮，要早一点收成菜单，否则标题被挤没 */}
            <div className={cn('flex items-center gap-0.5', hasChapters ? '@max-[24rem]/header:hidden' : '@max-[22rem]/header:hidden')}>
              {toggles.map((p) => (
                <PaneToggle key={p} id={p} label={t(PANES[p].label)} icon={PANES[p].icon}>
                  {p === 'changes' && conv && <ChangeCount conversationId={conv.id} />}
                  {p === 'tasks' && conv && <RunningCount conversationId={conv.id} />}
                </PaneToggle>
              ))}
            </div>
            <div className={cn('hidden', hasChapters ? '@max-[24rem]/header:block' : '@max-[22rem]/header:block')}>
              <PaneMenu ids={toggles} />
            </div>
          </>
        )}
        {/* key：用快捷键切换会话时，上一个会话打开着的目录要关掉 */}
        {conv && transcript && hasChapters && <ChapterMenu key={conv.id} chapters={chapters} list={transcript.list} onJump={transcript.jumpTo} />}
        {inSplit && <SplitControls isRight={isRight} single={single} focused={focused} />}
      </div>
    </header>
  );
}
