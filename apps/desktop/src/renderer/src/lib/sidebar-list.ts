import { create } from 'zustand';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import { getLanguage, type MessageKey } from '../i18n/core';
import { useApp, type SidebarPrefs, type SidebarSortBy } from '../stores/app';
import { useChat } from '../stores/chat';
import { TIME_GROUP_LABELS, displayTitle, groupConversations } from './format';
import { topProjects } from './worktree';

export type SessionStatus = 'waiting' | 'running' | 'unread' | 'idle';
export type RunStatus = 'waiting' | 'running';

export interface SidebarGroup {
  /** 收起状态按它记，改动会让用户已收起的组重新展开 */
  key: string;
  kind: 'pinned' | 'project' | 'chats' | 'status' | 'date' | 'all';
  /** 项目组 */
  project?: ProjectRecord;
  /** 非项目组的标题文案 key；all 组没有标题 */
  label?: MessageKey;
  items: ConversationRecord[];
  /** 组里没有会话，但项目其实有（都已置顶或归档）：这时不能说「还没有会话」 */
  hasHidden?: boolean;
}

/** 项目组默认显示的会话数，其余用「再显示 N 个」展开 */
export const PROJECT_PREVIEW_COUNT = 5;

/** 点过「再显示 N 个」的组。不必持久化，但 Ctrl+Tab 要按它算可见顺序，所以不能只放在组件里 */
export const useExpandedGroups = create<{ keys: string[]; toggle(key: string): void }>((set, get) => ({
  keys: [],
  toggle: (key) => set({ keys: toggleKey(get().keys, key) }),
}));

export function toggleKey(keys: string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
}

/** waiting：停下来等用户，不管是等批准还是等回答提问 */
export function runStatus(run: { approvals: readonly unknown[]; asking?: readonly unknown[] } | undefined): RunStatus | undefined {
  if (!run) return undefined;
  return run.approvals.length > 0 || (run.asking?.length ?? 0) > 0 ? 'waiting' : 'running';
}

/** viewing：用户正看着这个会话。它的未读标记马上会被清掉，不该闪一下 */
export function sessionStatus(unread: boolean, run: RunStatus | undefined, viewing: boolean): SessionStatus {
  return run ?? (unread && !viewing ? 'unread' : 'idle');
}

const byUpdated = (a: ConversationRecord, b: ConversationRecord): number => b.updatedAt - a.updatedAt;

function comparator(sortBy: SidebarSortBy): (a: ConversationRecord, b: ConversationRecord) => number {
  if (sortBy === 'created') return (a, b) => b.createdAt - a.createdAt;
  if (sortBy === 'title') {
    // 按界面语言排：中文按拼音，数字按大小（第 2 章在第 10 章前）
    const collator = new Intl.Collator(getLanguage(), { numeric: true });
    return (a, b) => collator.compare(displayTitle(a.title), displayTitle(b.title)) || byUpdated(a, b);
  }
  return byUpdated;
}

const STATUS_GROUPS: ReadonlyArray<[SessionStatus, MessageKey]> = [
  ['waiting', 'sidebar.status.waiting'],
  ['running', 'sidebar.status.running'],
  ['unread', 'sidebar.status.unread'],
  ['idle', 'sidebar.status.other'],
];

export function buildSidebarGroups(input: {
  conversations: ConversationRecord[];
  projects: ProjectRecord[];
  prefs: Pick<SidebarPrefs, 'groupBy' | 'sortBy' | 'filter'>;
  statusOf(c: ConversationRecord): SessionStatus;
  now?: number;
}): SidebarGroup[] {
  const { conversations, projects, prefs, statusOf, now } = input;
  const shown = conversations
    .filter((c) => !c.archivedAt && (prefs.filter === 'all' || statusOf(c) === prefs.filter))
    .sort(comparator(prefs.sortBy));
  const pinned = shown.filter((c) => c.pinned);
  const rest = shown.filter((c) => !c.pinned);

  const groups: SidebarGroup[] = [{ key: 'pinned', kind: 'pinned', label: 'sidebar.group.pinned', items: pinned }];
  switch (prefs.groupBy) {
    case 'project':
      groups.push(...projectGroups(conversations, rest, projects, prefs.filter === 'all'));
      break;
    case 'status':
      for (const [status, label] of STATUS_GROUPS) {
        groups.push({ key: `status:${status}`, kind: 'status', label, items: rest.filter((c) => statusOf(c) === status) });
      }
      break;
    case 'date':
      for (const [name, items] of groupConversations(rest, now)) {
        groups.push({ key: `date:${name}`, kind: 'date', label: TIME_GROUP_LABELS[name], items });
      }
      break;
    case 'none':
      groups.push({ key: 'all', kind: 'all', items: rest });
      break;
  }
  return groups.filter((g) => g.items.length > 0 || g.kind === 'project');
}

function projectGroups(
  all: ConversationRecord[],
  rest: ConversationRecord[],
  projects: ProjectRecord[],
  keepEmpty: boolean,
): SidebarGroup[] {
  const top = topProjects(projects);
  const known = new Set(top.map((p) => p.id));
  // 独立副本里的会话归到父项目，副本自己不成组
  const parents = new Map(projects.flatMap((p) => (p.parentId ? [[p.id, p.parentId] as const] : [])));
  const homeOf = (c: ConversationRecord): string | undefined => c.projectId && (parents.get(c.projectId) ?? c.projectId);
  const latest = (g: SidebarGroup): number => Math.max(...g.items.map((c) => c.updatedAt));
  const groups = top
    .map((project): SidebarGroup => {
      const items = rest.filter((c) => homeOf(c) === project.id);
      const hasHidden = items.length === 0 && all.some((c) => homeOf(c) === project.id);
      return { key: `project:${project.id}`, kind: 'project', project, items, hasHidden };
    })
    // 筛选时只留有结果的项目，否则满屏都是空项目
    .filter((g) => keepEmpty || g.items.length > 0)
    .sort((a, b) => {
      if (a.items.length && b.items.length) return latest(b) - latest(a);
      if (a.items.length || b.items.length) return b.items.length - a.items.length;
      return b.project!.lastOpenedAt - a.project!.lastOpenedAt;
    });
  // 项目被移除后，会话记录里可能还留着它的 id；归到普通对话，否则会话会从侧栏消失
  const chats = rest.filter((c) => !known.has(homeOf(c) ?? ''));
  return [...groups, { key: 'chats', kind: 'chats', label: 'sidebar.group.chats', items: chats }];
}

/** 组内实际显示的会话。项目组只显示前几个，但当前打开的会话（分屏时两侧都算）一定显示 */
export function visibleItems(group: SidebarGroup, activeId: string | null, expanded: boolean, otherId?: string | null): ConversationRecord[] {
  const { items } = group;
  if (group.kind !== 'project' || expanded) return items;
  return items.filter((c, i) => i < PROJECT_PREVIEW_COUNT || c.id === activeId || (!!otherId && c.id === otherId));
}

export function visibleSessionOrder(
  groups: SidebarGroup[],
  opts: { collapsed: string[]; expanded: string[]; activeId: string | null; otherId?: string | null },
): string[] {
  return groups
    .filter((g) => !opts.collapsed.includes(g.key))
    .flatMap((g) => visibleItems(g, opts.activeId, opts.expanded.includes(g.key), opts.otherId))
    .map((c) => c.id);
}

/** 侧栏当前可见的会话顺序（不含收起的组和没展开的部分），Ctrl+Tab 按它前后切换 */
export function currentSessionOrder(): string[] {
  const { conversations, projects, sidebar, activeId, view, mainId, splitId } = useApp.getState();
  const { runs } = useChat.getState();
  const groups = buildSidebarGroups({
    conversations,
    projects,
    prefs: sidebar,
    statusOf: (c) => sessionStatus(c.unread, runStatus(runs[c.id]), view === 'chat' && c.id === activeId),
  });
  const otherId = splitId ? (activeId === splitId ? mainId : splitId) : null;
  return visibleSessionOrder(groups, { collapsed: sidebar.collapsed, expanded: useExpandedGroups.getState().keys, activeId, otherId });
}
