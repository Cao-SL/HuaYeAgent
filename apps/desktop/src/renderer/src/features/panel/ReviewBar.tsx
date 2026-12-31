import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { MessageSquare } from 'lucide-react';
import { Badge, Button, Tooltip, toast, toastUndo, type DiffViewProps } from '@huaye/ui';
import { modKey } from '../../lib/api';
import { buildCommentsMessage } from '../../lib/review-message';
import { sendMessage } from '../../lib/send-message';
import { useApp } from '../../stores/app';
import { commentsOnDiff, countOnFile, draftKey, useCommentsOf, useReviewComments, type DiffDocs } from '../../stores/review-comments';
import { t as translate, useT } from '../../i18n';

// 还没有会话时写的评论，在会话创建后要跟过去，否则开始会话后就看不见了。
// 切到一个旧会话时不能带：只认刚刚创建的
const JUST_CREATED_MS = 10_000;
useApp.subscribe((s, prev) => {
  if (prev.activeId || !s.activeId) return;
  const conv = s.conversations.find((c) => c.id === s.activeId);
  if (conv && Date.now() - conv.createdAt < JUST_CREATED_MS) useReviewComments.getState().move(draftKey(prev.draftProjectId), conv.id);
});

/** 当前会话的评论存在哪个键下 */
function useReviewKey(): string {
  return useApp((s) => s.activeId ?? draftKey(s.draftProjectId));
}

/** 给 DiffView 的评论属性。docs 说明差异两侧各是文件的哪个版本 */
export function useDiffReview(file: string, { original, modified }: DiffDocs): Pick<DiffViewProps, 'comments' | 'onAddComment' | 'onEditComment' | 'onDeleteComment'> {
  const key = useReviewKey();
  const all = useCommentsOf(key);
  const comments = useMemo(() => commentsOnDiff(all, file, { original, modified }), [all, file, original, modified]);
  const actions = useMemo(() => {
    const store = useReviewComments.getState;
    return {
      onAddComment: (c: { side: 'original' | 'modified'; line: number; lineText: string; text: string }) =>
        store().add(key, { ...c, file, doc: c.side === 'original' ? original : modified }),
      onEditComment: (id: string, text: string) => store().edit(key, id, text),
      onDeleteComment: (id: string) => {
        const gone = store().remove(key, [id]);
        toastUndo(translate('review.deleted'), () => store().restore(key, gone));
      },
    };
  }, [key, file, original, modified]);
  return { comments, ...actions };
}

/** 文件列表里的小标记：这个文件有几条还没提交的评论 */
export function CommentCount({ file }: { file: string }): ReactElement | null {
  const count = countOnFile(useCommentsOf(useReviewKey()), file);
  const t = useT();
  if (!count) return null;
  const label = t('review.count', { count });
  return (
    <Badge tone="accent" title={label} aria-label={label}>
      <MessageSquare aria-hidden />
      {count}
    </Badge>
  );
}

/** 改动面板的外壳：有未提交的评论时底部出现操作条，焦点在面板内时 Ctrl/⌘+Enter 提交 */
export function ReviewShell({ children }: { children: ReactNode }): ReactElement {
  const key = useReviewKey();
  const activeId = useApp((s) => s.activeId);
  const count = useCommentsOf(key).length;
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const t = useT();

  const submit = async (): Promise<void> => {
    // 从 store 现取：按快捷键时最后一条可能刚加上，还没渲染到这里
    const list = useReviewComments.getState().comments[key] ?? [];
    if (!list.length || busy.current) return;
    if (!activeId) {
      toast(translate('review.needSession'));
      return;
    }
    busy.current = true;
    setSending(true);
    try {
      if (await sendMessage(activeId, buildCommentsMessage(list))) {
        // 只清掉这次发出去的，发送期间新写的留着
        useReviewComments.getState().remove(key, list.map((c) => c.id));
        toast.success(translate('review.submitted', { count: list.length }));
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // 用原生监听而不是 onKeyDown：在评论框里按下时，那个框加完评论已从页面上移除，React 找不到事件的来源就不会派发；
    // 同时要赶在列表行和按钮把回车当成「点击」之前拦下
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      const from = e.target instanceof HTMLElement ? e.target : null;
      // Git 提交说明里的 Ctrl+Enter 是提交代码，不归这里
      if (from?.matches('textarea, input') && !from.closest('[data-diff-draft]')) return;
      e.preventDefault();
      if (!useReviewComments.getState().comments[key]?.length) return;
      e.stopPropagation();
      void submitRef.current();
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [key]);

  const clear = (): void => {
    const store = useReviewComments.getState();
    const gone = store.remove(key, (store.comments[key] ?? []).map((c) => c.id));
    toastUndo(translate('review.cleared', { count: gone.length }), () => useReviewComments.getState().restore(key, gone));
  };

  return (
    // tabIndex -1：点面板里的空白处也算焦点在面板内，快捷键才有用
    <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      {children}
      {count > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 border-t border-border bg-surface px-2 py-1.5">
          <span role="status" className="min-w-0 flex-1 truncate px-1 text-xs text-secondary">
            {t('review.count', { count })}
            {!activeId && ` · ${t('review.needSession')}`}
          </span>
          <Button size="sm" variant="ghost" disabled={sending} onClick={clear}>
            {t('review.clear')}
          </Button>
          <Tooltip content={t('review.submit')} shortcut={`${modKey}+Enter`}>
            <Button size="sm" variant="primary" loading={sending} disabled={!activeId} onClick={() => void submit()}>
              {t('review.submit')}
            </Button>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
