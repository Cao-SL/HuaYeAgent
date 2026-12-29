import { create } from 'zustand';
import { newId } from '@huaye/shared';
import type { DiffComment } from '@huaye/ui';
import type { ReviewComment } from '../lib/review-message';

/**
 * 还没提交的行内评论。doc 记录行号指的是文件的哪个版本：同一个文件可以从检查点、暂存区、工作区几个差异里看，
 * 只在显示同一版本的差异里出现，否则会标到不相干的行上。
 */
export interface PendingComment extends ReviewComment {
  doc: string;
}

/** 差异两侧各是文件的哪个版本 */
export interface DiffDocs {
  original: string;
  modified: string;
}

interface ReviewCommentsState {
  /** 会话 → 评论；还没创建的会话用 draftKey */
  comments: Record<string, PendingComment[]>;
  add(key: string, c: Omit<PendingComment, 'id'>): void;
  edit(key: string, id: string, text: string): void;
  /** 删除并返回删掉的，供撤销 */
  remove(key: string, ids: readonly string[]): PendingComment[];
  restore(key: string, list: readonly PendingComment[]): void;
  /** 新会话创建后，把草稿里写的评论归到它名下 */
  move(from: string, to: string): void;
}

const EMPTY: PendingComment[] = [];

export const draftKey = (projectId: string | null): string => `draft:${projectId ?? ''}`;

const normalize = (file: string): string => file.replace(/\\/g, '/');

export const useReviewComments = create<ReviewCommentsState>((set, get) => {
  const put = (key: string, list: PendingComment[]): void => {
    const next = { ...get().comments };
    if (list.length) next[key] = list;
    else delete next[key];
    set({ comments: next });
  };
  const of = (key: string): PendingComment[] => get().comments[key] ?? EMPTY;
  return {
    comments: {},
    add: (key, c) => put(key, [...of(key), { ...c, file: normalize(c.file), id: newId('cmt') }]),
    edit: (key, id, text) => put(key, of(key).map((c) => (c.id === id ? { ...c, text } : c))),
    remove(key, ids) {
      const gone = of(key).filter((c) => ids.includes(c.id));
      put(key, of(key).filter((c) => !ids.includes(c.id)));
      return gone;
    },
    restore(key, list) {
      const have = new Set(of(key).map((c) => c.id));
      put(key, [...of(key), ...list.filter((c) => !have.has(c.id))]);
    },
    move(from, to) {
      const list = of(from);
      if (!list.length) return;
      put(from, []);
      get().restore(to, list);
    },
  };
});

export function useCommentsOf(key: string): PendingComment[] {
  return useReviewComments((s) => s.comments[key] ?? EMPTY);
}

export const countOnFile = (list: readonly PendingComment[], file: string): number =>
  list.filter((c) => c.file === normalize(file)).length;

/** 某个差异里要显示的评论。哪一侧按版本判断：暂存区的内容在一个差异里是新内容，在另一个里可能是旧内容 */
export function commentsOnDiff(list: readonly PendingComment[], file: string, docs: DiffDocs): DiffComment[] {
  const name = normalize(file);
  return list.flatMap((c) => {
    if (c.file !== name) return [];
    const side = c.doc === docs.modified ? 'modified' : c.doc === docs.original ? 'original' : null;
    return side ? [{ id: c.id, side, line: c.line, text: c.text }] : [];
  });
}
