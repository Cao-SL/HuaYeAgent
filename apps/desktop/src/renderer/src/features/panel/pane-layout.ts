import type { PaneId } from '../../stores/app';

/** 移动不超过这么多像素算点击，不算拖动 */
export const DRAG_THRESHOLD = 4;

/** 两个都展开着的相邻面板之间才有分隔线：最小化的面板高度固定，拖它旁边的线没有意义 */
export function resizablePairs(panes: readonly PaneId[], minimized: readonly PaneId[]): Array<{ above: PaneId; below: PaneId }> {
  const out: Array<{ above: PaneId; below: PaneId }> = [];
  for (let i = 0; i + 1 < panes.length; i++) {
    const above = panes[i]!;
    const below = panes[i + 1]!;
    if (!minimized.includes(above) && !minimized.includes(below)) out.push({ above, below });
  }
  return out;
}

/**
 * 拖动分隔线后的新权重：只在上下两个面板之间挪高度，其余不动。
 * heights 只包含展开着的面板。结果按平均高度折算成 1 左右的数，而不是直接存像素：
 * 没有记录的面板按 1 算，存像素的话，之后新打开或还原的面板会被挤成最小高度。
 */
export function resizeWeights(
  heights: Partial<Record<PaneId, number>>,
  above: PaneId,
  below: PaneId,
  dy: number,
  min: number,
): Partial<Record<PaneId, number>> | null {
  const a = heights[above] ?? 0;
  const b = heights[below] ?? 0;
  const move = Math.max(min - a, Math.min(b - min, dy));
  if (move === 0) return null;
  const next = { ...heights, [above]: a + move, [below]: b - move };
  const ids = Object.keys(next) as PaneId[];
  const total = ids.reduce((sum, id) => sum + (next[id] ?? 0), 0);
  if (total <= 0) return null;
  const average = total / ids.length;
  const weights: Partial<Record<PaneId, number>> = {};
  for (const id of ids) weights[id] = (next[id] ?? 0) / average;
  return weights;
}

/** 比这更矮时，PR 卡片和提交框会占满 Git 视图，看不到文件；这时 PR 只显示一行 */
export const MIN_HEIGHT_FOR_PR_CARD = 400;
/**
 * 比这更矮时，完整的提交框也放不下，提交按钮会被挤到视口外面；这时提交说明和按钮收成一行。
 * 由各块的最小高度相加得到：工具栏 36 + PR 行 36 + 提交框 112 + 文件列表 64。
 */
export const MIN_HEIGHT_FOR_COMMIT_BOX = 248;

/** Git 视图的排法：full 完整的 PR 卡片；short PR 收成一行；compact 提交框也收成一行 */
export type GitLayout = 'full' | 'short' | 'compact';

export function gitLayout(height: number): GitLayout {
  if (height < MIN_HEIGHT_FOR_COMMIT_BOX) return 'compact';
  return height < MIN_HEIGHT_FOR_PR_CARD ? 'short' : 'full';
}

export interface PaneSpan {
  top: number;
  bottom: number;
}

export interface DropTarget {
  /** 松手后面板所在的位置（可直接传给 movePane） */
  index: number;
  /** 指示线的纵坐标，与 spans 同一坐标系 */
  line: number;
}

/**
 * 拖到 y 时会落在哪。以每个面板的中线为界：过了中线就排到它后面。
 * 落点等于原位置时返回 null，不画指示线。
 *
 * @param spans 打开的面板从上到下的范围
 * @param from 被拖动面板的当前位置
 */
export function dropTarget(spans: readonly PaneSpan[], from: number, y: number): DropTarget | null {
  const slot = spans.filter((s) => y > (s.top + s.bottom) / 2).length;
  // slot 按「面板还在原处」计数，把它抽走后，后面的位置都要往前挪一格
  const index = slot > from ? slot - 1 : slot;
  if (index === from) return null;
  const line = slot < spans.length ? spans[slot]!.top : spans[spans.length - 1]!.bottom;
  return { index, line };
}
