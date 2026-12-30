import { useMemo, useState, type ReactElement } from 'react';
import { Archive, ArchiveRestore, Search, Trash2 } from 'lucide-react';
import { Button, EmptyState, Input, ScrollArea, toast } from '@huaye/ui';
import type { ConversationRecord } from '@huaye/shared';
import { useT } from '../../i18n';
import { displayTitle, formatTime } from '../../lib/format';
import { homeProject } from '../../lib/worktree';
import { useApp } from '../../stores/app';
import { Header } from '../chat/Header';
import { deleteConversation, unarchiveConversation } from './actions';
import { LazyRows } from './LazyRows';

/** 两行文字（标题、说明）加上下内边距，给 LazyRows 占位用 */
const ROW_HEIGHT = 'calc(var(--text-sm) * var(--text-sm--line-height) + var(--text-xs) * var(--text-xs--line-height) + var(--spacing) * 4)';

function ArchivedRow({ c, projectName }: { c: ConversationRecord; projectName?: string }): ReactElement {
  const t = useT();
  const title = displayTitle(c.title);
  const time = t('sidebar.archivedAt', { time: formatTime(c.archivedAt ?? c.updatedAt) });
  const detail = projectName ? `${projectName} · ${time}` : time;
  return (
    <li className="flex items-center gap-1 rounded-md pr-2 transition-colors duration-fast hover:bg-subtle">
      <button
        type="button"
        onClick={() => useApp.getState().selectConversation(c.id)}
        className="min-w-0 flex-1 rounded-md px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="block truncate text-sm text-primary" title={title}>
          {title}
        </span>
        <span className="block truncate text-xs text-tertiary" title={detail}>
          {detail}
        </span>
      </button>
      <Button
        variant="ghost"
        size="sm"
        icon={<ArchiveRestore />}
        onClick={() =>
          void unarchiveConversation(c)
            .then(() => toast.success(t('sidebar.unarchived', { title })))
            .catch((e: Error) => toast.error(e.message))
        }
      >
        {t('sidebar.unarchive')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon={<Trash2 />}
        onClick={() => void deleteConversation(c).catch((e: Error) => toast.error(e.message))}
      >
        {t('common.delete')}
      </Button>
    </li>
  );
}

/** 「已归档」页：占据主区域，归档的会话按归档时间倒序列出 */
export function ArchivedView(): ReactElement {
  const conversations = useApp((s) => s.conversations);
  const projects = useApp((s) => s.projects);
  const [filter, setFilter] = useState('');
  const t = useT();

  const archived = useMemo(
    () => conversations.filter((c) => c.archivedAt).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)),
    [conversations],
  );
  const q = filter.trim().toLowerCase();
  const shown = q ? archived.filter((c) => displayTitle(c.title).toLowerCase().includes(q)) : archived;

  return (
    <>
      <Header title={t('nav.archived')} />
      <ScrollArea data-scroll-root="" className="flex-1">
        <div className="mx-auto w-full max-w-[760px] px-6 pt-2 pb-8">
          {archived.length === 0 ? (
            <EmptyState icon={<Archive />} title={t('sidebar.archivedEmpty')} description={t('sidebar.archivedEmptyHint')} className="mt-12" />
          ) : (
            <>
              <Input
                leading={<Search />}
                aria-label={t('sidebar.archivedFilter')}
                placeholder={t('sidebar.archivedFilter')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {shown.length === 0 ? (
                <div className="py-12 text-center text-sm text-tertiary">{t('sidebar.noMatches')}</div>
              ) : (
                <div className="mt-3 space-y-px">
                  <LazyRows
                    as="ul"
                    items={shown}
                    rowHeight={ROW_HEIGHT}
                    render={(c) => (
                      <ArchivedRow key={c.id} c={c} projectName={homeProject(projects, projects.find((p) => p.id === c.projectId))?.name} />
                    )}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>
    </>
  );
}
