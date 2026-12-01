import type { CanonicalMessage } from '@huaye/shared';
import type { BranchInfo } from '../shared/api';

/**
 * 回复分支（M1-12）。
 *
 * 消息表只保存"当前可见"的那条线，这样 agent、导出、压缩都不需要理解树结构。
 * 被替换掉的尾部按分叉点（anchor = 分叉处前一条消息的 ID，开头用 ROOT）存成版本列表，
 * 切换时把当前尾部存回去、再把目标版本写回消息表。嵌套分叉的记录以各自的 anchor 保存，
 * 外层切走时它们暂时不可见，切回来自然恢复。
 */
export const ROOT = '^';

export interface BranchEntry {
  versions: CanonicalMessage[][];
  active: number;
}
export type BranchBook = Record<string, BranchEntry>;

/** 从 startIdx 开始分叉时的 anchor */
export function anchorAt(messages: CanonicalMessage[], startIdx: number): string {
  return startIdx <= 0 ? ROOT : messages[startIdx - 1]!.id;
}

/** anchor 之后第一条消息的下标；anchor 不在当前线上时返回 -1 */
export function startOf(messages: CanonicalMessage[], anchor: string): number {
  if (anchor === ROOT) return 0;
  const i = messages.findIndex((m) => m.id === anchor);
  return i < 0 ? -1 : i + 1;
}

/** 重新生成 / 编辑重发前调用：保存当前尾部为一个版本，并为即将生成的内容开一个新版本 */
export function fork(book: BranchBook, anchor: string, currentTail: CanonicalMessage[]): BranchBook {
  const prev = book[anchor];
  const versions = prev ? prev.versions.map((v, i) => (i === prev.active ? currentTail : v)) : [currentTail];
  versions.push([]);
  return { ...book, [anchor]: { versions, active: versions.length - 1 } };
}

/** 切换到指定版本：返回新的记录与要写回消息表的尾部 */
export function switchTo(
  book: BranchBook,
  anchor: string,
  currentTail: CanonicalMessage[],
  index: number,
): { book: BranchBook; tail: CanonicalMessage[] } | null {
  const entry = book[anchor];
  if (!entry || index < 0 || index >= entry.versions.length || index === entry.active) return null;
  const versions = entry.versions.map((v, i) => (i === entry.active ? currentTail : v));
  return { book: { ...book, [anchor]: { versions, active: index } }, tail: versions[index]! };
}

/** 给界面的摘要：只列出当前线上可见、且确有多个版本的分叉点 */
export function summarize(book: BranchBook, messages: CanonicalMessage[]): Record<string, BranchInfo> {
  const out: Record<string, BranchInfo> = {};
  for (const [anchor, e] of Object.entries(book)) {
    // 空版本是生成失败或被立即取消留下的，不计入
    const count = e.versions.length;
    if (count < 2 || startOf(messages, anchor) < 0) continue;
    out[anchor] = { count, active: e.active };
  }
  return out;
}
