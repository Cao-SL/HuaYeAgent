/**
 * 分屏的状态规则。activeId 始终是有焦点那一侧的会话，所以面板、快捷键、命令面板照旧读它就对；
 * 另外记着左右两个槽位各是哪个会话。两侧永远是两个不同的会话。
 */
export type SplitSide = 'main' | 'split';

export interface SplitState {
  /** 有焦点那一侧的会话；null 表示新会话草稿（此时一定没有分屏） */
  activeId: string | null;
  /** 分屏时左边的会话；没有分屏时为 null，左边就是 activeId */
  mainId: string | null;
  /** 分屏时右边的会话；null 表示没有分屏 */
  splitId: string | null;
  splitFocus: SplitSide;
  /**
   * 左边用的是哪个界面实例。关掉左侧时右侧的会话移到左边，换的是编号而不是重新渲染，
   * 滚动位置、输入框里还没发出的附件才不会丢。
   */
  mainSlot: 0 | 1;
}

/** 每一侧最窄多少像素：再窄输入框下面那一行就放不下了 */
export const MIN_SPLIT_WIDTH = 320;

const single = (s: SplitState, activeId: string | null, mainSlot = s.mainSlot): SplitState => ({
  activeId,
  mainId: null,
  splitId: null,
  splitFocus: 'main',
  mainSlot,
});

const both = (s: SplitState, mainId: string, splitId: string, splitFocus: SplitSide): SplitState => ({
  activeId: splitFocus === 'main' ? mainId : splitId,
  mainId,
  splitId,
  splitFocus,
  mainSlot: s.mainSlot,
});

export function splitSides(s: SplitState): { main: string | null; split: string | null } {
  return { main: s.splitId ? s.mainId : s.activeId, split: s.splitId };
}

export function sideOf(s: SplitState, conversationId: string): SplitSide | null {
  const { main, split } = splitSides(s);
  return conversationId === main ? 'main' : conversationId === split ? 'split' : null;
}

/** 选中会话：放进有焦点的一侧；已经在另一侧时只把焦点移过去 */
export function selectInSplit(s: SplitState, id: string | null): SplitState {
  if (!id || !s.splitId || !s.mainId) return single(s, id);
  const side = sideOf(s, id);
  if (side) return both(s, s.mainId, s.splitId, side);
  return s.splitFocus === 'main' ? both(s, id, s.splitId, 'main') : both(s, s.mainId, id, 'split');
}

/** 在右侧打开。新打开的那一侧得到焦点：用户点它就是想看它 */
export function openInSplit(s: SplitState, id: string): SplitState {
  const { main } = splitSides(s);
  if (!main || sideOf(s, id)) return selectInSplit(s, id);
  return both(s, main, id, 'split');
}

/** 关掉一侧，留下的会话成为唯一的对话区 */
export function closeSide(s: SplitState, side: SplitSide = s.splitFocus): SplitState {
  if (!s.splitId) return s;
  return side === 'main' ? single(s, s.splitId, s.mainSlot === 0 ? 1 : 0) : single(s, s.mainId);
}

export function focusSide(s: SplitState, side: SplitSide): SplitState {
  if (!s.splitId || !s.mainId || s.splitFocus === side) return s;
  return both(s, s.mainId, s.splitId, side);
}

/**
 * 只取分屏的几个字段。这些函数拿到的常常是整个应用状态，
 * 「原样返回」时会把别的字段一起带回去：展开进新状态就会盖掉同一次更新里改过的内容。
 */
export function splitFields(s: SplitState): SplitState {
  return { activeId: s.activeId, mainId: s.mainId, splitId: s.splitId, splitFocus: s.splitFocus, mainSlot: s.mainSlot };
}

/** 会话没了（删除、归档）：它所在的那一侧关闭；不在屏幕上时原样返回 */
export function dropFromSplit(s: SplitState, id: string): SplitState {
  const side = sideOf(s, id);
  if (!side) return s;
  return s.splitId ? closeSide(s, side) : single(s, null);
}

/** 只留有焦点的一侧（或换成 activeId） */
export function exitSplit(s: SplitState, activeId = s.activeId): SplitState {
  return single(s, activeId);
}

/** 从保存的布局恢复；会话已经不存在的那一侧丢弃 */
export function restoreSplit(exists: (id: string) => boolean, mainId?: string | null, splitId?: string | null): SplitState {
  const base: SplitState = { activeId: null, mainId: null, splitId: null, splitFocus: 'main', mainSlot: 0 };
  const main = mainId && exists(mainId) ? mainId : null;
  const split = splitId && exists(splitId) ? splitId : null;
  return main && split && main !== split ? both(base, main, split, 'main') : single(base, main ?? split);
}

/** 左侧占的比例，保证两侧都不小于最小宽度 */
export function clampRatio(ratio: number, total: number): number {
  const min = total > 0 ? Math.min(0.5, MIN_SPLIT_WIDTH / total) : 0.5;
  return Math.min(1 - min, Math.max(min, ratio));
}
