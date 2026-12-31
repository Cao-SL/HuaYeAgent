import { describe, expect, it, vi } from 'vitest';
import type { ConversationRecord } from '@huaye/shared';
import {
  clampRatio,
  closeSide,
  dropFromSplit,
  exitSplit,
  focusSide,
  openInSplit,
  restoreSplit,
  selectInSplit,
  splitFields,
  type SplitSide,
  type SplitState,
} from './split';

vi.mock('./api', () => ({
  api: { settings: { setKv: async () => undefined } },
  onEvent: () => () => undefined,
  platform: 'win32',
  isMac: false,
  isWin: true,
  modKey: 'Ctrl',
}));
vi.stubGlobal('requestAnimationFrame', () => 0);
const { useApp } = await import('../stores/app');
const { runCommand } = await import('../features/command/use-shortcuts');

const one = (activeId: string | null): SplitState => ({ activeId, mainId: null, splitId: null, splitFocus: 'main', mainSlot: 0 });
const two = (mainId: string, splitId: string, splitFocus: SplitSide): SplitState => ({
  activeId: splitFocus === 'main' ? mainId : splitId,
  mainId,
  splitId,
  splitFocus,
  mainSlot: 0,
});

describe('openInSplit', () => {
  it('opens on the right and focuses it', () => {
    expect(openInSplit(one('a'), 'b')).toEqual(two('a', 'b', 'split'));
  });
  it('replaces the right side when already split', () => {
    expect(openInSplit(two('a', 'b', 'main'), 'c')).toEqual(two('a', 'c', 'split'));
  });
  it('ignores the current conversation, and just focuses one that is already on screen', () => {
    expect(openInSplit(one('a'), 'a')).toEqual(one('a'));
    expect(openInSplit(two('a', 'b', 'split'), 'a')).toEqual(two('a', 'b', 'main'));
  });
  it('selects normally when there is no current conversation', () => {
    expect(openInSplit(one(null), 'a')).toEqual(one('a'));
  });
});

describe('selectInSplit', () => {
  it('replaces the focused side only', () => {
    expect(selectInSplit(two('a', 'b', 'main'), 'c')).toEqual(two('c', 'b', 'main'));
    expect(selectInSplit(two('a', 'b', 'split'), 'c')).toEqual(two('a', 'c', 'split'));
  });
  it('moves focus instead of opening the same conversation twice', () => {
    expect(selectInSplit(two('a', 'b', 'main'), 'b')).toEqual(two('a', 'b', 'split'));
  });
  it('leaves split view when nothing is selected', () => {
    expect(selectInSplit(two('a', 'b', 'split'), null)).toEqual(one(null));
  });
});

describe('closeSide / dropFromSplit / exitSplit', () => {
  it('closes the focused side by default', () => {
    expect(closeSide(two('a', 'b', 'split'))).toEqual(one('a'));
    expect(closeSide(one('a'))).toEqual(one('a'));
  });
  it('keeps the right-hand view instance when the left side closes', () => {
    expect(closeSide(two('a', 'b', 'main'))).toEqual({ ...one('b'), mainSlot: 1 });
    expect(closeSide(two('a', 'b', 'split'), 'main')).toEqual({ ...one('b'), mainSlot: 1 });
  });
  it('closes the side a deleted conversation was on', () => {
    expect(dropFromSplit(two('a', 'b', 'main'), 'b')).toEqual(one('a'));
    expect(dropFromSplit(two('a', 'b', 'main'), 'a').activeId).toBe('b');
    expect(dropFromSplit(one('a'), 'a')).toEqual(one(null));
    const s = two('a', 'b', 'main');
    expect(dropFromSplit(s, 'x')).toBe(s);
  });
  it('keeps the focused conversation when leaving split view', () => {
    expect(exitSplit(two('a', 'b', 'split'))).toEqual(one('b'));
  });
});

describe('focusSide / restoreSplit / clampRatio', () => {
  it('makes activeId follow the focused side', () => {
    expect(focusSide(two('a', 'b', 'main'), 'split').activeId).toBe('b');
    expect(focusSide(one('a'), 'split')).toEqual(one('a'));
  });
  it('drops conversations that no longer exist', () => {
    const exists = (id: string): boolean => id !== 'gone';
    expect(restoreSplit(exists, 'a', 'b')).toEqual(two('a', 'b', 'main'));
    expect(restoreSplit(exists, 'a', 'gone')).toEqual(one('a'));
    expect(restoreSplit(exists, 'gone', 'b')).toEqual(one('b'));
    expect(restoreSplit(exists, undefined, undefined)).toEqual(one(null));
    expect(restoreSplit(exists, 'a', 'a')).toEqual(one('a'));
  });
  it('keeps both sides at least 320px wide', () => {
    expect(clampRatio(0.1, 1000)).toBeCloseTo(0.32);
    expect(clampRatio(0.95, 1000)).toBeCloseTo(0.68);
    expect(clampRatio(0.3, 500)).toBe(0.5);
  });
});

describe('app store', () => {
  const conv = (id: string, over: Partial<ConversationRecord> = {}): ConversationRecord => ({
    id,
    title: id,
    mode: 'auto',
    pinned: false,
    unread: false,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });
  const reset = (): void =>
    useApp.setState({ ...one(null), view: 'chat', draftProjectId: null, conversations: [conv('a', { projectId: 'p1' }), conv('b', { projectId: 'p2' }), conv('c')] });

  it('删除不在屏幕上的会话：它从列表里消失，当前会话不变', () => {
    reset();
    useApp.getState().selectConversation('a');
    useApp.getState().removeConversation('c');
    expect(useApp.getState().conversations.map((c) => c.id)).toEqual(['a', 'b']);
    expect(useApp.getState().activeId).toBe('a');
    useApp.getState().removeConversation('a');
    expect(useApp.getState().conversations.map((c) => c.id)).toEqual(['b']);
    expect(useApp.getState().activeId).toBeNull();
  });

  it('删除独立副本里的会话后，新会话页回到原项目，不留在可能被清理的副本里', () => {
    reset();
    const project = { mode: 'auto', sandbox: 'host-restricted', network: true, createdAt: 0, lastOpenedAt: 0 } as const;
    useApp.setState({ projects: [{ ...project, id: 'home', name: 'home', path: '/h' }, { ...project, id: 'p1', name: 'x', path: '/h/x', parentId: 'home' }] });
    useApp.getState().selectConversation('a');
    expect(useApp.getState().draftProjectId).toBe('p1');
    useApp.getState().removeConversation('a');
    expect(useApp.getState()).toMatchObject({ activeId: null, draftProjectId: 'home' });
    useApp.setState({ projects: [] });
  });

  it('follows the focused side with the current project', () => {
    reset();
    useApp.getState().selectConversation('a');
    useApp.getState().openSplit('b');
    expect(useApp.getState().currentProjectId()).toBe('p2');
    useApp.getState().focusSplit('main');
    expect(useApp.getState().currentProjectId()).toBe('p1');
  });

  it('leaves split view for a new chat and for the other views', () => {
    reset();
    useApp.getState().selectConversation('a');
    useApp.getState().openSplit('b');
    useApp.getState().setView('works');
    expect(useApp.getState()).toMatchObject({ splitId: null, activeId: 'b', view: 'works' });
    useApp.getState().openSplit('c');
    expect(useApp.getState()).toMatchObject({ mainId: 'b', splitId: 'c', view: 'chat' });
    useApp.getState().newConversation();
    expect(useApp.getState()).toMatchObject({ splitId: null, mainId: null, activeId: null });
  });

  it('Ctrl+W 分屏时只关有焦点的一侧，与 Ctrl+Alt+W 一致；不在分屏时回到新会话页', () => {
    const splitOf = (focus: SplitSide): void => {
      reset();
      useApp.getState().selectConversation('a');
      useApp.getState().openSplit('b');
      useApp.getState().focusSplit(focus);
    };
    for (const [focus, left] of [['split', 'a'], ['main', 'b']] as const) {
      splitOf(focus);
      runCommand('close-split');
      const expected = splitFields(useApp.getState());
      splitOf(focus);
      runCommand('close-session');
      expect(splitFields(useApp.getState())).toEqual(expected);
      expect(useApp.getState()).toMatchObject({ activeId: left, splitId: null, view: 'chat' });
      expect(useApp.getState().currentProjectId()).toBe(left === 'a' ? 'p1' : 'p2');
    }
    runCommand('close-session');
    expect(useApp.getState()).toMatchObject({ activeId: null, splitId: null });
    expect(useApp.getState().conversations).toHaveLength(3);
  });

  it('closes the side of a conversation that gets archived or deleted, but not of one that already was archived', () => {
    reset();
    useApp.getState().selectConversation('a');
    useApp.getState().openSplit('b');
    useApp.getState().upsertConversation(conv('b', { archivedAt: 1 }));
    expect(useApp.getState()).toMatchObject({ splitId: null, activeId: 'a' });
    useApp.getState().openSplit('b');
    useApp.getState().upsertConversation(conv('b', { archivedAt: 1, title: 'renamed' }));
    expect(useApp.getState()).toMatchObject({ splitId: 'b', activeId: 'b' });
    useApp.getState().removeConversation('a');
    expect(useApp.getState()).toMatchObject({ splitId: null, activeId: 'b' });
  });
});

describe('splitFields', () => {
  it('不在屏幕上的会话被删除：结果里不带调用方状态的其他字段', () => {
    // 传进来的是整个应用状态；原样返回再展开，会把同一次更新里刚过滤掉的会话列表盖回去
    const state = { activeId: 'a', mainId: null, splitId: null, splitFocus: 'main' as const, mainSlot: 0 as const, conversations: ['a', 'b'] };
    expect(dropFromSplit(state, 'b')).toBe(state);
    expect(splitFields(dropFromSplit(state, 'b'))).toEqual({ activeId: 'a', mainId: null, splitId: null, splitFocus: 'main', mainSlot: 0 });
  });
});
