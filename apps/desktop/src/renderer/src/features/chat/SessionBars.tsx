import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Eraser, Target, X } from 'lucide-react';
import { IconButton, Tooltip } from '@huaye/ui';
import { DRAFT_GOAL, useSession } from '../../stores/session';
import { useIsFocusedSide } from '../../stores/app';
import { useT } from '../../i18n';

/** 让命令面板 / `/goal` 打开目标条的编辑态，避免把编辑状态提到全局 store */
export const EDIT_GOAL_EVENT = 'huaye:edit-goal';

/**
 * 会话顶部的目标条。只在设置了目标时出现，单击就地编辑，Enter 保存、Esc 放弃；
 * 清空输入再保存等同于清除（清除带撤销，见 session store）。
 */
export function GoalBar({ conversationId }: { conversationId: string | null }): ReactElement | null {
  const key = conversationId ?? DRAFT_GOAL;
  const goal = useSession((s) => s.goals[key]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const focused = useIsFocusedSide();
  const t = useT();

  useEffect(() => {
    setEditing(false);
    if (conversationId && useSession.getState().goals[conversationId] === undefined) {
      void useSession.getState().load(conversationId);
    }
  }, [conversationId]);

  useEffect(() => {
    if (!focused) return;
    const onEdit = () => {
      if (!useSession.getState().goals[key]) return;
      setDraft(useSession.getState().goals[key] ?? '');
      setEditing(true);
    };
    window.addEventListener(EDIT_GOAL_EVENT, onEdit);
    return () => window.removeEventListener(EDIT_GOAL_EVENT, onEdit);
  }, [key, focused]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  // 目标可能正编辑着就被别的窗口清除；不退出编辑态的话，下次设置目标时会直接带着旧草稿打开
  useEffect(() => {
    if (!goal) setEditing(false);
  }, [goal]);

  if (!goal) return null;

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next !== goal) void useSession.getState().setGoal(conversationId, next || null);
  };

  return (
    <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pt-1 @max-[26rem]/side:px-3">
      <div className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface pr-1 pl-2.5 text-sm">
        <Target className="size-3.5 shrink-0 text-accent" strokeWidth={2} aria-hidden />
        <span className="shrink-0 text-xs text-tertiary">{t('goal.label')}</span>
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            aria-label={t('goal.label')}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setEditing(false);
            }}
            className="h-6 min-w-0 flex-1 rounded-sm bg-subtle px-1.5 text-sm text-primary outline-none focus:ring-2 focus:ring-accent"
          />
        ) : (
          <Tooltip content={goal}>
            <button
              type="button"
              aria-label={t('goal.edit')}
              onClick={() => {
                setDraft(goal);
                setEditing(true);
              }}
              className="h-6 min-w-0 flex-1 truncate rounded-sm px-1.5 text-left text-primary outline-none transition-colors hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent"
            >
              {goal}
            </button>
          </Tooltip>
        )}
        <IconButton
          label={t('goal.clear')}
          icon={<X />}
          size="xs"
          onClick={() => void useSession.getState().setGoal(conversationId, null)}
        />
      </div>
    </div>
  );
}

/** /clear 的起点：之前的消息照常显示，但不再发给模型 */
export function ContextDivider({ conversationId, disabled }: { conversationId: string; disabled: boolean }): ReactElement {
  const t = useT();
  return (
    <div className="flex items-center gap-3 text-xs text-tertiary" role="separator">
      <div className="h-px flex-1 bg-border" />
      <Eraser className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="shrink-0">{t('clear.divider')}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => void useSession.getState().restoreContext(conversationId)}
        className="shrink-0 rounded-sm px-1 text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        {t('clear.restore')}
      </button>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}
