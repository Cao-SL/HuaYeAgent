import { useEffect, useRef, useState, type ReactElement } from 'react';
import { FileDiff, Undo2 } from 'lucide-react';
import { Button, Tooltip, toast } from '@huaye/ui';
import { api } from '../../lib/api';
import type { TurnChange } from '../../lib/turn-changes';
import { useApp } from '../../stores/app';
import { useChanges } from '../../stores/changes';
import { useChat } from '../../stores/chat';
import { useT } from '../../i18n';
import { LineCount } from './LineCount';
import { useTurnChanges } from './turn-changes-store';

const CONFIRM_MS = 4000;

/** 一轮结束后的改动合计 */
export function TurnSummary({ conversationId, change }: { conversationId: string; change: TurnChange }): ReactElement {
  const t = useT();
  const busy = useChat((s) => !!s.runs[conversationId]);
  const [confirming, setConfirming] = useState(false);
  const [reverting, setReverting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { files, added, removed } = change.summary;

  // 撤销会改磁盘上的文件且不能反悔，但不弹模态框：与改动面板一样，原地变成「确认撤销」再点一次才执行
  const revert = async (): Promise<void> => {
    clearTimeout(timer.current);
    if (!confirming) {
      setConfirming(true);
      timer.current = setTimeout(() => setConfirming(false), CONFIRM_MS);
      return;
    }
    setConfirming(false);
    setReverting(true);
    try {
      const r = await api.checkpoints.revert(change.checkpointId);
      toast.success(t('changes.restored', { count: r.restored }));
    } catch (e) {
      toast.error(t('changes.revertFailed'), { description: e instanceof Error ? e.message : String(e) });
    }
    setReverting(false);
    useChanges.getState().refresh(conversationId);
    await useTurnChanges.getState().refresh(conversationId);
  };

  return (
    <div className="msg-in mt-3 w-full max-w-[360px] rounded-lg border border-border bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2 text-sm text-primary" title={files.map((f) => f.relPath).join('\n')}>
        <FileDiff className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">{t('changes.files', { count: files.length })}</span>
        {added + removed > 0 && <LineCount lines={{ added, removed }} />}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => useApp.getState().openPanel('changes', { changesView: 'session' })}>
          {t('transcript.viewChanges')}
        </Button>
        <Tooltip content={confirming ? t('changes.confirmHint') : t(change.hasLater ? 'transcript.revertLaterHint' : 'transcript.revertHint')}>
          <Button size="sm" variant={confirming ? 'danger' : 'ghost'} icon={<Undo2 />} loading={reverting} disabled={busy} onClick={() => void revert()}>
            {confirming ? t('changes.confirmRevert') : t(change.hasLater ? 'transcript.revertLater' : 'transcript.revert')}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
