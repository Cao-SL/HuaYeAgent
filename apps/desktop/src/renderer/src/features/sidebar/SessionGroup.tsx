import type { ReactElement } from 'react';
import { ChevronRight, FolderOpen, Plus, Server, X } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  IconButton,
  Tooltip,
  cn,
  toast,
} from '@huaye/ui';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import { useT, type Translator } from '../../i18n';
import { api, isMac } from '../../lib/api';
import { isRemoteProject, projectPlace, remotePlace } from '../../lib/project-place';
import { PROJECT_PREVIEW_COUNT, toggleKey, useExpandedGroups, visibleItems, type SidebarGroup } from '../../lib/sidebar-list';
import { useApp } from '../../stores/app';
import { focusComposer } from '../command/use-shortcuts';
import { ConversationRow, ROW_HEIGHT } from './ConversationRow';
import { GroupSortMenu } from './GroupSortMenu';
import { LazyRows } from './LazyRows';
import { noticeKeptCopies } from './actions';

function setCollapsed(key: string, collapsed: boolean): void {
  const { sidebar, setSidebarPrefs } = useApp.getState();
  if (sidebar.collapsed.includes(key) !== collapsed) setSidebarPrefs({ collapsed: toggleKey(sidebar.collapsed, key) });
}

async function removeProject(p: ProjectRecord, t: Translator): Promise<void> {
  const copies = useApp.getState().projects.filter((x) => x.parentId === p.id).length;
  // 项目马上从列表里消失，清理副本却可能要好几秒，得让人知道还在做什么
  const busy = copies ? toast.loading(t('worktree.cleaning')) : undefined;
  try {
    const kept = await api.projects.remove(p.id);
    await useApp.getState().refreshProjects();
    const cleaned = copies - kept.length;
    toast(t('sidebar.projectRemoved'), cleaned > 0 ? { description: t('worktree.projectRemoved.cleaned', { count: cleaned }) } : undefined);
    noticeKeptCopies(kept);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    if (busy !== undefined) toast.dismiss(busy);
  }
}

function ProjectMenu({ project, children }: { project: ProjectRecord; children: ReactElement }): ReactElement {
  const t = useT();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent aria-label={t('sidebar.projectActions')}>
        {!isRemoteProject(project) && (
          <>
            <ContextMenuItem icon={<FolderOpen />} onSelect={() => void api.system.showItemInFolder(project.path)}>
              {isMac ? t('common.showInFinder') : t('common.showInExplorer')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem danger icon={<X />} onSelect={() => void removeProject(project, t)}>
          {t('sidebar.removeFromList')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 没有分组标题可挂时（不分组、列表为空），「分组与排序」单独占一行，否则没有入口改回来 */
export function GroupSortBar(): ReactElement {
  return (
    <div className="flex h-7 items-center justify-end pr-1">
      <GroupSortMenu />
    </div>
  );
}

function GroupHeader({ group, collapsed, first }: { group: SidebarGroup; collapsed: boolean; first: boolean }): ReactElement {
  const { key, project } = group;
  const remote = remotePlace(project);
  const filtered = useApp((s) => s.sidebar.filter !== 'all');
  const t = useT();
  const header = (
    <div
      className={cn(
        'group/header flex h-7 items-center rounded-md text-xs font-medium text-tertiary transition-colors duration-fast',
        'hover:bg-subtle hover:text-secondary data-[state=open]:bg-subtle',
      )}
    >
      <Tooltip content={project && projectPlace(project).text} side="right" disabled={!project}>
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(key, !collapsed)}
          className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span className="truncate">{project ? project.name : group.label && t(group.label)}</span>
          {remote && (
            <span role="img" aria-label={remote.label} className="ml-0.5 flex shrink-0">
              <Server className="size-3" strokeWidth={1.75} />
            </span>
          )}
          <ChevronRight
            strokeWidth={1.75}
            className={cn(
              'size-3.5 shrink-0 transition-[rotate,opacity] duration-fast',
              !collapsed && 'rotate-90 opacity-0 group-hover/header:opacity-100 group-has-[:focus-visible]/header:opacity-100',
            )}
          />
        </button>
      </Tooltip>
      <span
        className={cn(
          'flex shrink-0 items-center gap-0.5 pr-1 transition-opacity duration-fast',
          // 开着筛选时第一组的入口常驻，提醒用户列表不完整
          !(first && filtered) &&
            'opacity-0 group-hover/header:opacity-100 group-has-[:focus-visible]/header:opacity-100 has-[[data-state=open]]:opacity-100',
        )}
      >
        <GroupSortMenu />
        {project && (
          <IconButton
            size="xs"
            label={t('sidebar.newChatInProject')}
            icon={<Plus />}
            onClick={() => {
              setCollapsed(key, false);
              useApp.getState().newConversation(project.id);
              requestAnimationFrame(focusComposer);
            }}
          />
        )}
      </span>
    </div>
  );
  return project ? <ProjectMenu project={project}>{header}</ProjectMenu> : header;
}

/** 写在外面：每次渲染都是同一个函数，LazyRows 才不用重新找当前行 */
const conversationId = (c: ConversationRecord): string => c.id;

export function SessionGroup({ group, first }: { group: SidebarGroup; first: boolean }): ReactElement {
  const collapsed = useApp((s) => s.sidebar.collapsed.includes(group.key));
  const activeId = useApp((s) => s.activeId);
  const expanded = useExpandedGroups((s) => s.keys.includes(group.key));
  const t = useT();

  // 分屏另一侧的会话也要一直看得到，否则没法从侧栏切过去
  const otherId = useApp((s) => (s.splitId ? (s.activeId === s.splitId ? s.mainId : s.splitId) : null));
  const visible = visibleItems(group, activeId, expanded, otherId);
  const hiddenCount = group.items.length - visible.length;
  const canFold = group.kind === 'project' && expanded && group.items.length > PROJECT_PREVIEW_COUNT;

  return (
    <section>
      {group.kind === 'all' ? <GroupSortBar /> : <GroupHeader group={group} collapsed={collapsed} first={first} />}
      {(!collapsed || group.kind === 'all') && (
        <div className="space-y-px">
          <LazyRows
            items={visible}
            rowHeight={ROW_HEIGHT}
            revealKey={activeId ?? undefined}
            keyOf={conversationId}
            render={(c) => <ConversationRow key={c.id} c={c} inPinnedGroup={group.kind === 'pinned'} />}
          />
          {group.items.length === 0 && (
            <div className="truncate py-1 pr-2 pl-8 text-xs text-tertiary">
              {group.hasHidden ? t('sidebar.projectAllHidden') : t('sidebar.projectEmpty')}
            </div>
          )}
          {(hiddenCount > 0 || canFold) && (
            <button
              type="button"
              onClick={() => useExpandedGroups.getState().toggle(group.key)}
              className="flex h-7 w-full items-center rounded-md pr-2 pl-8 text-xs text-tertiary transition-colors duration-fast outline-none hover:bg-subtle hover:text-secondary focus-visible:ring-2 focus-visible:ring-accent"
            >
              {hiddenCount > 0 ? t('sidebar.showMore', { count: hiddenCount }) : t('common.showLess')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
