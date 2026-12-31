import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import type { SidebarPrefs } from '../stores/app';

vi.mock('./api', () => ({ api: { settings: { setKv: async () => undefined } } }));

const { useApp } = await import('../stores/app');
const { useChat } = await import('../stores/chat');
const { buildSidebarGroups, currentSessionOrder, runStatus, sessionStatus, useExpandedGroups, visibleItems, visibleSessionOrder } =
  await import('./sidebar-list');

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 30, 12).getTime();

const conv = (id: string, over: Partial<ConversationRecord> = {}): ConversationRecord => ({
  id,
  title: id,
  mode: 'auto',
  pinned: false,
  unread: false,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const project = (id: string, lastOpenedAt = 0): ProjectRecord => ({
  id,
  name: id,
  path: `D:/${id}`,
  mode: 'auto',
  sandbox: 'host-restricted',
  network: true,
  createdAt: 0,
  lastOpenedAt,
});

const PREFS: SidebarPrefs = { groupBy: 'project', sortBy: 'updated', filter: 'all', collapsed: [] };

function build(
  conversations: ConversationRecord[],
  prefs: Partial<SidebarPrefs> = {},
  opts: { projects?: ProjectRecord[]; status?: Record<string, 'waiting' | 'running'> } = {},
) {
  return buildSidebarGroups({
    conversations,
    projects: opts.projects ?? [],
    prefs: { ...PREFS, ...prefs },
    statusOf: (c) => sessionStatus(c.unread, opts.status?.[c.id], false),
    now: NOW,
  });
}
const shape = (groups: ReturnType<typeof build>) => groups.map((g) => [g.key, g.items.map((c) => c.id)]);

describe('session status', () => {
  it('approval beats running, running beats unread, and the viewed session is never unread', () => {
    expect(runStatus(undefined)).toBeUndefined();
    expect(runStatus({ approvals: [] })).toBe('running');
    expect(runStatus({ approvals: [{}] })).toBe('waiting');
    expect(runStatus({ approvals: [], asking: ['c1'] })).toBe('waiting');
    expect(runStatus({ approvals: [], asking: [] })).toBe('running');
    expect(sessionStatus(true, 'running', false)).toBe('running');
    expect(sessionStatus(true, undefined, false)).toBe('unread');
    expect(sessionStatus(true, undefined, true)).toBe('idle');
    expect(sessionStatus(false, undefined, false)).toBe('idle');
  });
});

describe('buildSidebarGroups', () => {
  it('puts pinned sessions in their own first group and never repeats them', () => {
    const list = [conv('a', { projectId: 'p' }), conv('b', { projectId: 'p', pinned: true }), conv('c', { pinned: true, updatedAt: NOW - 1 })];
    for (const groupBy of ['project', 'status', 'date', 'none'] as const) {
      const groups = build(list, { groupBy }, { projects: [project('p')] });
      expect(groups[0]).toMatchObject({ key: 'pinned', items: [{ id: 'b' }, { id: 'c' }] });
      expect(groups.flatMap((g) => g.items.map((c) => c.id)).sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('leaves archived sessions out, pinned or not', () => {
    const list = [conv('a', { archivedAt: 1 }), conv('b', { archivedAt: 1, pinned: true }), conv('c')];
    expect(shape(build(list, { groupBy: 'none' }))).toEqual([['all', ['c']]]);
  });

  it('orders projects by latest session, empty ones after by last opened, plain chats last', () => {
    const list = [
      conv('old', { projectId: 'p1', updatedAt: NOW - 2 * DAY }),
      conv('new', { projectId: 'p2', updatedAt: NOW - DAY }),
      conv('chat', { updatedAt: NOW }),
    ];
    const projects = [project('e1', 1), project('p1', 99), project('e2', 2), project('p2', 0)];
    expect(shape(build(list, {}, { projects }))).toEqual([
      ['project:p2', ['new']],
      ['project:p1', ['old']],
      ['project:e2', []],
      ['project:e1', []],
      ['chats', ['chat']],
    ]);
  });

  it('tells a truly empty project from one whose sessions are all pinned or archived', () => {
    const list = [conv('a', { projectId: 'p1', pinned: true }), conv('b', { projectId: 'p2', archivedAt: 1 })];
    const groups = build(list, {}, { projects: [project('p1', 3), project('p2', 2), project('p3', 1)] });
    expect(groups.filter((g) => g.kind === 'project').map((g) => g.hasHidden)).toEqual([true, true, false]);
  });

  it('lists worktree sessions under the parent project, never as a group of their own', () => {
    const copy: ProjectRecord = { ...project('copy', 99), parentId: 'p', branch: 'huaye/copy' };
    const list = [conv('main', { projectId: 'p', updatedAt: NOW - 1 }), conv('wt', { projectId: 'copy' }), conv('chat')];
    expect(shape(build(list, {}, { projects: [copy, project('p')] }))).toEqual([
      ['project:p', ['wt', 'main']],
      ['chats', ['chat']],
    ]);
    // 副本里的会话全归档了，父项目也不能说「还没有会话」
    const hidden = build([conv('wt', { projectId: 'copy', archivedAt: 1 })], {}, { projects: [copy, project('p')] });
    expect(hidden).toMatchObject([{ key: 'project:p', items: [], hasHidden: true }]);
    // 父项目不在了的副本
    expect(shape(build([conv('wt', { projectId: 'copy' })], {}, { projects: [copy] }))).toEqual([['chats', ['wt']]]);
  });

  it('keeps sessions of a removed project reachable under plain chats', () => {
    expect(shape(build([conv('a', { projectId: 'gone' })]))).toEqual([['chats', ['a']]]);
  });

  it('groups by status and skips empty groups', () => {
    const list = [conv('idle'), conv('unread', { unread: true }), conv('run'), conv('wait')];
    const status = { run: 'running', wait: 'waiting' } as const;
    expect(shape(build(list, { groupBy: 'status' }, { status }))).toEqual([
      ['status:waiting', ['wait']],
      ['status:running', ['run']],
      ['status:unread', ['unread']],
      ['status:idle', ['idle']],
    ]);
    expect(shape(build([conv('idle')], { groupBy: 'status' }))).toEqual([['status:idle', ['idle']]]);
  });

  it('groups by date', () => {
    const list = [0, 1, 5, 20, 90].map((d) => conv(`d${d}`, { updatedAt: NOW - d * DAY }));
    expect(shape(build(list, { groupBy: 'date' }))).toEqual([
      ['date:today', ['d0']],
      ['date:yesterday', ['d1']],
      ['date:last7', ['d5']],
      ['date:last30', ['d20']],
      ['date:older', ['d90']],
    ]);
  });

  it('sorts by updated, created or title', () => {
    const list = [
      conv('1', { title: '第 10 章', updatedAt: 3, createdAt: 1 }),
      conv('2', { title: '第 2 章', updatedAt: 1, createdAt: 2 }),
      conv('3', { title: '安装', updatedAt: 2, createdAt: 3 }),
    ];
    const ids = (sortBy: SidebarPrefs['sortBy']) => build(list, { groupBy: 'none', sortBy })[0]!.items.map((c) => c.id);
    expect(ids('updated')).toEqual(['1', '3', '2']);
    expect(ids('created')).toEqual(['3', '2', '1']);
    expect(ids('title')).toEqual(['3', '2', '1']);
  });

  it('filters by status, pinned sessions included, and hides projects without matches', () => {
    const list = [
      conv('run', { projectId: 'p1' }),
      conv('wait', { pinned: true }),
      conv('unread', { unread: true }),
      conv('idle', { projectId: 'p2' }),
    ];
    const opts = { projects: [project('p1'), project('p2')], status: { run: 'running', wait: 'waiting' } as const };
    expect(shape(build(list, { filter: 'running' }, opts))).toEqual([['project:p1', ['run']]]);
    expect(shape(build(list, { filter: 'waiting' }, opts))).toEqual([['pinned', ['wait']]]);
    expect(shape(build(list, { filter: 'unread' }, opts))).toEqual([['chats', ['unread']]]);
    expect(build([conv('idle')], { filter: 'unread' }, opts)).toEqual([]);
  });
});

describe('visible sessions', () => {
  const seven = Array.from({ length: 7 }, (_, i) => conv(`s${i}`, { projectId: 'p', updatedAt: NOW - i }));

  it('previews five per project but always keeps the open session', () => {
    const [group] = build(seven, {}, { projects: [project('p')] });
    expect(visibleItems(group!, null, false).map((c) => c.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(visibleItems(group!, 's6', false).map((c) => c.id)).toEqual(['s0', 's1', 's2', 's3', 's4', 's6']);
    expect(visibleItems(group!, null, true)).toHaveLength(7);
  });

  it('does not limit groups other than projects', () => {
    const [group] = build(seven, { groupBy: 'none' });
    expect(visibleItems(group!, null, false)).toHaveLength(7);
  });

  it('skips collapsed groups', () => {
    const groups = build([conv('a', { pinned: true }), conv('b')]);
    expect(visibleSessionOrder(groups, { collapsed: [], expanded: [], activeId: null })).toEqual(['a', 'b']);
    expect(visibleSessionOrder(groups, { collapsed: ['pinned'], expanded: [], activeId: null })).toEqual(['b']);
  });
});

describe('currentSessionOrder', () => {
  beforeEach(() => {
    useApp.setState({ conversations: [], projects: [], sidebar: PREFS, activeId: null, view: 'chat' });
    useChat.setState({ runs: {} });
    useExpandedGroups.setState({ keys: [] });
  });

  it('follows the stores: grouping, collapsed groups, expanded projects and live runs', () => {
    useApp.setState({
      projects: [project('p')],
      conversations: [
        conv('chat', { updatedAt: NOW + 1 }),
        ...Array.from({ length: 6 }, (_, i) => conv(`s${i}`, { projectId: 'p', updatedAt: NOW - i })),
        conv('archived', { archivedAt: 1 }),
      ],
    });
    expect(currentSessionOrder()).toEqual(['s0', 's1', 's2', 's3', 's4', 'chat']);

    useExpandedGroups.getState().toggle('project:p');
    expect(currentSessionOrder()).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 'chat']);

    useApp.setState({ sidebar: { ...PREFS, collapsed: ['project:p'] } });
    expect(currentSessionOrder()).toEqual(['chat']);

    useApp.setState({ sidebar: { ...PREFS, filter: 'running' } });
    useChat.setState({ runs: { s3: { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} } } });
    expect(currentSessionOrder()).toEqual(['s3']);
  });
});
