import { WORKTREE_COPY_LIMITS, type CreatedWorktreeProject, type KeptWorktree } from '../../../shared/api';
import { t } from '../i18n/core';

export interface NoticeText {
  title: string;
  description: string;
}

function keptReason(k: KeptWorktree): string {
  switch (k.reason) {
    case 'changes':
      return t('worktree.kept.changes', { count: k.count ?? 0 });
    case 'commits':
      return t('worktree.kept.commits', { count: k.count ?? 0 });
    case 'busy':
      return t('worktree.kept.busy');
    case 'failed':
      return t('worktree.kept.failed', { reason: k.detail ?? '' });
  }
}

/** 会话删除或项目移除后，独立副本还留在磁盘上时的提示：留下了什么、为什么、在哪 */
export function keptText(kept: readonly KeptWorktree[]): NoticeText {
  const [first] = kept;
  if (first && kept.length === 1) {
    return { title: t('worktree.kept.one'), description: t('worktree.kept.where', { reason: keptReason(first), path: first.path }) };
  }
  // 几个副本都在同一个文件夹里，路径只说到那一层
  const name = (k: KeptWorktree): string => k.path.split(/[\\/]/).pop() ?? k.path;
  const items = kept.map((k) => t('worktree.kept.item', { name: name(k), reason: keptReason(k) })).join(t('worktree.separator'));
  return {
    title: t('worktree.kept.many', { count: kept.length }),
    description: t('worktree.kept.where', { reason: items, path: first?.path.replace(/[\\/][^\\/]*$/, '') ?? '' }),
  };
}

/** 按 .worktreeinclude 复制文件时跳过了什么；没有跳过时返回 null，不打扰 */
export function skippedText({ copied, skipped }: Pick<CreatedWorktreeProject, 'copied' | 'skipped'>): NoticeText | null {
  if (!skipped.length) return null;
  const items = skipped.map((s) => {
    const names = s.examples.join(t('worktree.nameSeparator'));
    return t('worktree.skipped.item', {
      names: s.count > s.examples.length ? t('worktree.skipped.more', { names, count: s.count }) : names,
      reason: t(`worktree.skipped.${s.reason}`, WORKTREE_COPY_LIMITS),
    });
  });
  return {
    title: t('worktree.skipped.title', { count: skipped.reduce((n, s) => n + s.count, 0) }),
    description: t('worktree.skipped.desc', { copied, items: items.join(t('worktree.separator')) }),
  };
}
