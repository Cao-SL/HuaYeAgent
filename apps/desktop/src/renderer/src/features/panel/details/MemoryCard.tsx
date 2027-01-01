import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { FilePlus, Sparkles } from 'lucide-react';
import { Button, Skeleton, Tooltip, cn } from '@huaye/ui';
import { useT } from '../../../i18n';
import { api, onEvent } from '../../../lib/api';
import { loadMemoryFiles, startInitInstructions } from '../../../lib/init-instructions';
import { useApp } from '../../../stores/app';
import { FileIcon, attempt, rowClass, useDebouncedCallback } from '../shared';
import { CardNote, DetailCard } from './DetailCard';
import { NEW_MEMORY_FILE, affectsMemory } from './details';

const openFile = (filePath: string): void => useApp.getState().openPanel('files', { filePath });

/** 远程项目的说明文件列不出来：只说明情况，生成照常可用（由 AI 在远程查看和写入） */
export function RemoteMemoryCard({ projectId, conversationId }: { projectId: string; conversationId: string | null }): ReactElement {
  const t = useT();
  return (
    <DetailCard id="memory" title={t('details.memory')} className="flex flex-col gap-2">
      <CardNote>{t('remote.memory.note')}</CardNote>
      <Button size="sm" className="self-start" icon={<Sparkles />} onClick={() => void startInitInstructions(conversationId, projectId)}>
        {t('details.memory.generate')}
      </Button>
    </DetailCard>
  );
}

/** 项目说明文件的入口。换项目时由外层用 key 重建 */
export function MemoryCard({ projectId, conversationId, visible }: { projectId: string; conversationId: string | null; visible: boolean }): ReactElement {
  const t = useT();
  const [files, setFiles] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await loadMemoryFiles(projectId);
      if (mine !== seq.current) return;
      setFiles(next);
      setFailed(false);
    } catch {
      if (mine === seq.current) setFailed(true);
    }
  }, [projectId]);
  const reloadSoon = useDebouncedCallback(() => void reload(), 300);

  useEffect(() => {
    if (!visible) return;
    void reload();
    return onEvent('files:changed', (e) => {
      if (e.projectId === projectId && affectsMemory(e.paths)) reloadSoon();
    });
  }, [visible, projectId, reload, reloadSoon]);

  const create = async (): Promise<void> => {
    setCreating(true);
    const ok = await attempt(async () => {
      // 先独占创建再写内容：文件若刚好已经存在，这一步会报错，不会把它覆盖掉
      await api.files.create(projectId, NEW_MEMORY_FILE, 'file');
      await api.files.write(projectId, NEW_MEMORY_FILE, t('details.memory.template'));
      return true;
    }, t('details.memory.createFailed'));
    setCreating(false);
    if (ok) openFile(NEW_MEMORY_FILE);
    await reload();
  };

  return (
    <DetailCard id="memory" title={t('details.memory')} className="flex flex-col gap-2">
      {failed ? (
        <>
          <CardNote>{t('details.memory.loadFailed')}</CardNote>
          <Button size="sm" className="self-start" onClick={() => void reload()}>
            {t('common.retry')}
          </Button>
        </>
      ) : files === null ? (
        <Skeleton className="h-4 w-1/2" />
      ) : files.length === 0 ? (
        <>
          <CardNote>{t('details.memory.none')}</CardNote>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={<Sparkles />} onClick={() => void startInitInstructions(conversationId, projectId)}>
              {t('details.memory.generate')}
            </Button>
            <Button size="sm" icon={<FilePlus />} loading={creating} onClick={() => void create()}>
              {t('details.memory.create')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <ul className="-mx-1.5 flex flex-col">
            {files.map((path) => (
              <li key={path}>
                <Tooltip content={path} side="left">
                  <button type="button" onClick={() => openFile(path)} className={cn(rowClass, 'pl-1.5')}>
                    <FileIcon name={path} className="text-secondary" />
                    <span className="min-w-0 truncate">{path}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
          {files.length > 1 && <CardNote>{t('details.memory.firstOnly', { name: files[0]! })}</CardNote>}
        </>
      )}
    </DetailCard>
  );
}
