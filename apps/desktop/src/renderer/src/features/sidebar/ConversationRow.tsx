import { memo, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { AppWindow, Archive, ArchiveRestore, Columns2, Download, GitFork, Mail, MailOpen, MoreHorizontal, Pencil, Pin, PinOff, Repeat, Trash2 } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Tooltip,
  cn,
  toast,
} from '@huaye/ui';
import type { ConversationRecord } from '@huaye/shared';
import { useT, type MessageKey } from '../../i18n';
import { api, isMac } from '../../lib/api';
import { displayTitle } from '../../lib/format';
import { openInNewWindow } from '../../lib/open-window';
import { exportToFile, useExporting } from '../../stores/exports';
import { runStatus, sessionStatus, type SessionStatus } from '../../lib/sidebar-list';
import { useApp } from '../../stores/app';
import { useChanges } from '../../stores/changes';
import { useChat } from '../../stores/chat';
import { useLoops } from '../../stores/loops';
import { archiveConversation, deleteConversation, unarchiveConversation } from './actions';

function save(update: Promise<ConversationRecord>): void {
  void update.then((c) => useApp.getState().upsertConversation(c)).catch((e: Error) => toast.error(e.message));
}

/** 单击选中；Alt 在分屏里打开；Ctrl（mac 是 ⌘）在新窗口打开 */
function openFromRow(id: string, e: MouseEvent): void {
  if (isMac ? e.metaKey : e.ctrlKey) openInNewWindow(id);
  else if (e.altKey) useApp.getState().openSplit(id);
  else useApp.getState().selectConversation(id);
}

const toggleArchived = (c: ConversationRecord): void => void (c.archivedAt ? unarchiveConversation(c) : archiveConversation(c));

/** 右键菜单和「更多」菜单各有自己的菜单项组件，内容只写一份 */
interface MenuParts {
  Item: ComponentType<{ icon?: ReactNode; shortcut?: string; danger?: boolean; disabled?: boolean; onSelect?(): void; children?: ReactNode }>;
  Separator: ComponentType;
}
const DROPDOWN_PARTS: MenuParts = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const CONTEXT_PARTS: MenuParts = { Item: ContextMenuItem, Separator: ContextMenuSeparator };

function SessionMenuItems({
  c,
  viewing,
  parts: { Item, Separator },
  onRename,
}: {
  c: ConversationRecord;
  viewing: boolean;
  parts: MenuParts;
  onRename(): void;
}): ReactElement {
  const t = useT();
  const unread = c.unread && !viewing;
  const exporting = useExporting('markdown', c.id);
  return (
    <>
      {/* 已经在屏幕上的会话没有可分的另一侧 */}
      <Item icon={<Columns2 />} disabled={viewing} onSelect={() => useApp.getState().openSplit(c.id)}>
        {t('split.open')}
      </Item>
      <Item icon={<AppWindow />} onSelect={() => openInNewWindow(c.id)}>
        {t('split.openWindow')}
      </Item>
      <Separator />
      <Item icon={c.archivedAt ? <ArchiveRestore /> : <Archive />} onSelect={() => toggleArchived(c)}>
        {c.archivedAt ? t('sidebar.unarchive') : t('sidebar.archive')}
      </Item>
      <Item icon={c.pinned ? <PinOff /> : <Pin />} onSelect={() => save(api.conversations.update(c.id, { pinned: !c.pinned }))}>
        {c.pinned ? t('sidebar.unpin') : t('sidebar.pin')}
      </Item>
      <Item icon={<Pencil />} shortcut="F2" onSelect={onRename}>
        {t('common.rename')}
      </Item>
      {/* 正看着的会话标为未读会立刻被清掉，等于没反应，所以禁用 */}
      <Item
        icon={unread ? <MailOpen /> : <Mail />}
        disabled={viewing}
        onSelect={() => save(api.conversations.setUnread(c.id, !unread))}
      >
        {unread ? t('sidebar.markRead') : t('sidebar.markUnread')}
      </Item>
      <Item
        icon={<Download />}
        disabled={exporting}
        onSelect={() => void exportToFile('markdown', c.id)}
      >
        {t('sidebar.exportMarkdown')}
      </Item>
      <Separator />
      <Item danger icon={<Trash2 />} onSelect={() => void deleteConversation(c)}>
        {t('common.delete')}
      </Item>
    </>
  );
}

const DOTS: Record<Exclude<SessionStatus, 'idle'>, { className: string; label: MessageKey }> = {
  waiting: { className: 'bg-warning', label: 'sidebar.waitingApproval' },
  running: { className: 'pulse-dot bg-accent', label: 'sidebar.running' },
  unread: { className: 'bg-success', label: 'sidebar.status.unread' },
};

/** 空闲时只留占位，让所有标题左对齐 */
function StatusDot({ status }: { status: SessionStatus }): ReactElement {
  const t = useT();
  if (status === 'idle') return <span className="size-4 shrink-0" />;
  const { className, label } = DOTS[status];
  return (
    <Tooltip content={t(label)}>
      <span role="img" aria-label={t(label)} className="flex size-4 shrink-0 items-center justify-center">
        <span className={cn('size-1.5 rounded-full', className)} />
      </span>
    </Tooltip>
  );
}

/** 行尾信息，悬停时让位给操作按钮 */
function RowMeta({ c, status, inPinnedGroup }: { c: ConversationRecord; status: SessionStatus; inPinnedGroup: boolean }): ReactElement {
  const changes = useChanges((s) => s.summaries[c.id]);
  const t = useT();
  return (
    <>
      {c.archivedAt ? <span className="text-tertiary">{t('sidebar.archivedTag')}</span> : null}
      {status === 'waiting' ? (
        <span className="text-warning">{t('sidebar.status.waiting')}</span>
      ) : changes ? (
        <span className="flex gap-1 tabular-nums">
          <span className="text-success">+{changes.added}</span>
          <span className="text-danger">−{changes.removed}</span>
        </span>
      ) : null}
      {inPinnedGroup && <Pin className="size-3 text-tertiary" strokeWidth={1.75} aria-hidden />}
    </>
  );
}

/** 会话在独立副本里工作。放在悬停时会隐藏的行尾信息之外，否则提示永远弹不出来 */
function WorktreeMark({ projectId }: { projectId: string }): ReactElement | null {
  const branch = useApp((s) => {
    const p = s.projects.find((x) => x.id === projectId);
    return p?.parentId ? (p.branch ?? p.name) : undefined;
  });
  const t = useT();
  if (branch === undefined) return null;
  const label = t('worktree.badge', { branch });
  return (
    <Tooltip content={label}>
      <span role="img" aria-label={label} className="flex shrink-0 text-tertiary">
        <GitFork className="size-3" strokeWidth={1.75} />
      </span>
    </Tooltip>
  );
}

/** 会话里有循环。和左侧的状态圆点各说各的（等下一轮时并没有在运行），所以并存；不放进行尾信息的理由同上 */
function LoopMark({ conversationId }: { conversationId: string }): ReactElement | null {
  const active = useLoops((s) => !!s.loops[conversationId]);
  const t = useT();
  if (!active) return null;
  return (
    <Tooltip content={t('loop.active')}>
      <span role="img" aria-label={t('loop.active')} className="flex shrink-0 text-tertiary">
        <Repeat className="size-3" strokeWidth={1.75} />
      </span>
    </Tooltip>
  );
}

/** 行高（下面的 h-7），给 LazyRows 占位用 */
export const ROW_HEIGHT = 'calc(var(--spacing) * 7)';

export const ConversationRow = memo(function ConversationRow({
  c,
  inPinnedGroup = false,
}: {
  c: ConversationRecord;
  inPinnedGroup?: boolean;
}): ReactElement {
  const viewing = useApp((s) => s.view === 'chat' && s.activeId === c.id);
  // 分屏时没有焦点的那一侧；窗口太窄、它没显示出来时也算，选中样式要告诉用户它还开着
  const beside = useApp((s) => s.splitId !== null && s.activeId !== c.id && (s.splitId === c.id || s.mainId === c.id));
  const besideVisible = useApp((s) => !s.splitSingle) && beside;
  const run = useChat((s) => runStatus(s.runs[c.id]));
  const status = sessionStatus(c.unread, run, viewing);
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [titleTipOpen, setTitleTipOpen] = useState(false);
  // 会话多时，每行都挂一套菜单和提示会拖慢首屏；碰到这一行才挂上，之后不再卸载
  const [armed, setArmed] = useState(false);
  const mainRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const renameOnClose = useRef(false);
  const t = useT();
  const title = displayTitle(c.title);

  const startRename = (): void => {
    setTitleTipOpen(false);
    setEditing(true);
  };

  const commitRename = (value: string): void => {
    setEditing(false);
    const next = value.trim();
    if (!next || next === c.title || next === title) return;
    save(api.conversations.update(c.id, { title: next }));
  };

  const onEditKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    e.stopPropagation();
    // 输入法选词时的 Enter / Esc 不是给我们的
    if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    if (e.key === 'Enter') commitRename(e.currentTarget.value);
    else setEditing(false);
    requestAnimationFrame(() => mainRef.current?.focus());
  };

  // 菜单关闭时会把焦点还给触发按钮：改名要等这一步之后再开始，否则输入框一出现就失焦提交；
  // 其他情况还给会话行，因为触发按钮不悬停时是隐藏的
  const onCloseAutoFocus = (e: Event): void => {
    e.preventDefault();
    if (renameOnClose.current) startRename();
    else if (document.activeElement === document.body) mainRef.current?.focus();
    renameOnClose.current = false;
  };

  // 标题被截断时才弹出完整标题；菜单的指针事件会冒泡到这一行，菜单开着时不弹
  const onTitleTip = (open: boolean): void => {
    const el = titleRef.current;
    setTitleTipOpen(open && !menuOpen && !!el && el.scrollWidth > el.clientWidth);
  };

  const menu = (parts: MenuParts): ReactElement => (
    <SessionMenuItems c={c} viewing={viewing || besideVisible} parts={parts} onRename={() => (renameOnClose.current = true)} />
  );

  if (editing) {
    return (
      <div className="flex h-7 items-center rounded-md bg-subtle pr-1 pl-8">
        <input
          autoFocus
          aria-label={t('common.rename')}
          defaultValue={title}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => commitRename(e.currentTarget.value)}
          onKeyDown={onEditKeyDown}
          className="h-5 w-full min-w-0 rounded-sm bg-surface px-1 text-sm text-primary ring-2 ring-accent outline-none"
        />
      </div>
    );
  }

  return (
    <ContextMenu>
      {/* 提示挂在整行外面，才会出现在侧栏右侧，不盖住行尾的按钮 */}
      <Tooltip content={title} side="right" open={titleTipOpen} onOpenChange={onTitleTip}>
        <div>
          <ContextMenuTrigger asChild>
            <div
              onPointerEnter={() => setArmed(true)}
              onFocus={() => setArmed(true)}
              className={cn(
                'group/row flex h-7 items-center rounded-md text-sm transition-colors duration-fast',
                'has-[[data-row-main]:focus-visible]:ring-2 has-[[data-row-main]:focus-visible]:ring-accent',
                viewing
                  ? 'bg-muted text-primary'
                  : beside
                    ? 'bg-subtle text-primary hover:bg-muted data-[state=open]:bg-muted'
                    : 'text-secondary hover:bg-subtle hover:text-primary data-[state=open]:bg-subtle',
              )}
            >
              <button
                ref={mainRef}
                type="button"
                data-row-main=""
                aria-current={viewing ? 'page' : beside ? 'true' : undefined}
                onClick={(e) => openFromRow(c.id, e)}
                onDoubleClick={(e) => !(e.altKey || e.ctrlKey || e.metaKey) && startRename()}
                onKeyDown={(e) => e.key === 'F2' && startRename()}
                className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 outline-none"
              >
                <StatusDot status={status} />
                <span
                  ref={titleRef}
                  className={cn('min-w-0 flex-1 truncate text-left', status === 'unread' && 'font-semibold text-primary')}
                >
                  {title}
                </span>
                <LoopMark conversationId={c.id} />
                {c.projectId && <WorktreeMark projectId={c.projectId} />}
                <span
                  className={cn(
                    'shrink-0 items-center gap-1.5 text-xs group-hover/row:hidden group-has-[:focus-visible]/row:hidden',
                    menuOpen ? 'hidden' : 'flex',
                  )}
                >
                  <RowMeta c={c} status={status} inPinnedGroup={inPinnedGroup} />
                </span>
              </button>
              {armed && (
                <span
                  className={cn(
                    'shrink-0 items-center gap-0.5 pr-1',
                    menuOpen ? 'flex' : 'hidden group-hover/row:flex group-has-[:focus-visible]/row:flex',
                  )}
                >
                  <IconButton
                    size="xs"
                    label={c.archivedAt ? t('sidebar.unarchive') : t('sidebar.archive')}
                    icon={c.archivedAt ? <ArchiveRestore /> : <Archive />}
                    onClick={() => toggleArchived(c)}
                  />
                  <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                    <DropdownMenuTrigger asChild>
                      <IconButton size="xs" label={t('common.moreActions')} icon={<MoreHorizontal />} />
                    </DropdownMenuTrigger>
                    {/* 菜单渲染在别处，但 React 事件仍会冒泡到这一行：在菜单里点右键不该再弹出右键菜单 */}
                    <DropdownMenuContent align="start" onCloseAutoFocus={onCloseAutoFocus} onContextMenu={(e) => e.stopPropagation()}>
                      {menu(DROPDOWN_PARTS)}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              )}
            </div>
          </ContextMenuTrigger>
        </div>
      </Tooltip>
      <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>{menu(CONTEXT_PARTS)}</ContextMenuContent>
    </ContextMenu>
  );
});
