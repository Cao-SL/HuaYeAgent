import { useEffect, type ReactElement } from 'react';
import { FileMinus, FilePen, FilePlus, type LucideIcon } from 'lucide-react';
import { Button, Tooltip, cn } from '@huaye/ui';
import type { ChangeSummaryFile } from '../../../../../shared/api';
import { useT, type MessageKey } from '../../../i18n';
import { useApp } from '../../../stores/app';
import { useChanges } from '../../../stores/changes';
import { LineCount } from '../../chat/LineCount';
import { ICON, baseName, dirName, rowClass } from '../shared';
import { CardNote, DetailCard } from './DetailCard';

/** 改动很多时只列前面一些，完整列表在改动面板里 */
const MAX_FILES = 20;

const STATUS: Record<ChangeSummaryFile['status'], { icon: LucideIcon; label: MessageKey; className: string }> = {
  added: { icon: FilePlus, label: 'git.status.added', className: 'text-success' },
  modified: { icon: FilePen, label: 'git.status.modified', className: 'text-warning' },
  deleted: { icon: FileMinus, label: 'git.status.deleted', className: 'text-danger' },
};

const openChanges = (): void => useApp.getState().openPanel('changes', { changesView: 'session' });

export function ChangesCard({ conversationId, visible }: { conversationId: string; visible: boolean }): ReactElement {
  const t = useT();
  const summary = useChanges((s) => s.summaries[conversationId]);
  const loaded = useChanges((s) => s.loaded[conversationId]);
  useEffect(() => {
    if (visible) useChanges.getState().refresh(conversationId);
  }, [conversationId, visible]);

  const files = summary?.files ?? [];
  const rest = files.length - MAX_FILES;
  return (
    <DetailCard id="changes" title={t('pane.changes')} aside={summary ? <LineCount lines={summary} /> : null}>
      {files.length === 0 && loaded === undefined ? (
        <CardNote>{t('common.loading')}</CardNote>
      ) : files.length === 0 && loaded === false ? (
        <CardNote>
          {t('changes.loadFailed')}
          <Button variant="ghost" size="sm" className="ml-1" onClick={() => useChanges.getState().refresh(conversationId)}>
            {t('common.retry')}
          </Button>
        </CardNote>
      ) : files.length === 0 ? (
        <CardNote>{t('changes.noneInChat')}</CardNote>
      ) : (
        <ul className="-mx-1.5 flex flex-col">
          {files.slice(0, MAX_FILES).map((f) => (
            <li key={f.path}>
              <FileRow file={f} />
            </li>
          ))}
          {rest > 0 && (
            <li>
              <Button variant="ghost" size="sm" onClick={openChanges}>
                {t('details.changes.more', { count: rest })}
              </Button>
            </li>
          )}
        </ul>
      )}
    </DetailCard>
  );
}

function FileRow({ file }: { file: ChangeSummaryFile }): ReactElement {
  const t = useT();
  const { icon: Icon, label, className } = STATUS[file.status];
  return (
    <Tooltip content={file.relPath} side="left">
      <button type="button" onClick={openChanges} className={cn(rowClass, 'pl-1.5')}>
        <Icon {...ICON} aria-label={t(label)} className={cn('shrink-0', className)} />
        <span className="max-w-[70%] shrink-0 truncate">{baseName(file.relPath)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-tertiary">{dirName(file.relPath)}</span>
        {/* 二进制或过大的文件没有行数 */}
        {file.added + file.removed > 0 && <LineCount lines={file} />}
      </button>
    </Tooltip>
  );
}
