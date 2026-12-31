import { useState, type ReactElement } from 'react';
import { CalendarClock } from 'lucide-react';
import { Button, EmptyState, ScrollArea, Skeleton } from '@huaye/ui';
import { api } from '../../lib/api';
import { useT } from '../../i18n';
import { Header } from '../chat/Header';
import { useList } from '../works/use-list';
import { useScheduledRefresh } from './actions';
import { deleteTask, usePendingDelete } from './pending-delete';
import { TaskDetail } from './TaskDetail';
import { TaskForm } from './TaskForm';
import { TaskList } from './TaskList';

type Page = { name: 'list'; focusId?: string } | { name: 'detail'; id: string } | { name: 'form'; id?: string };

const fetchTasks = () => api.scheduled.list();

/** 「定时任务」页：占据主区域，列表、详情、表单在同一页里切换，不弹框 */
export function ScheduledView(): ReactElement {
  const t = useT();
  const { items, error, reload, retry } = useList(fetchTasks, 'scheduled.loadFailed');
  const hidden = usePendingDelete((s) => s.hidden);
  const [page, setPage] = useState<Page>({ name: 'list' });
  useScheduledRefresh(reload);

  const tasks = items?.filter((x) => !hidden.has(x.id));
  const current = page.name !== 'list' && page.id ? tasks?.find((x) => x.id === page.id) : undefined;

  const content = (): ReactElement => {
    if (!tasks) {
      if (!error) return <Skeleton className="h-24 w-full" />;
      return (
        <EmptyState
          icon={<CalendarClock />}
          title={t('scheduled.loadFailed')}
          description={error}
          action={<Button onClick={retry}>{t('common.retry')}</Button>}
          className="mt-12"
        />
      );
    }
    if (page.name === 'form' && (!page.id || current)) {
      return (
        <TaskForm
          key={page.id ?? 'new'}
          task={current}
          onCancel={() => setPage(page.id ? { name: 'detail', id: page.id } : { name: 'list' })}
          onSaved={(saved) => {
            // 先等列表里有了它再进详情，否则会闪回列表
            void reload().then(() => setPage({ name: 'detail', id: saved.id }));
          }}
        />
      );
    }
    if (page.name === 'detail' && current) {
      return (
        <TaskDetail
          key={current.id}
          task={current}
          onBack={() => setPage({ name: 'list', focusId: current.id })}
          onEdit={() => setPage({ name: 'form', id: current.id })}
          onDelete={() => {
            deleteTask(current);
            setPage({ name: 'list' });
          }}
        />
      );
    }
    return (
      <TaskList
        tasks={tasks}
        focusId={page.name === 'list' ? page.focusId : undefined}
        onOpen={(id) => setPage({ name: 'detail', id })}
        onNew={() => setPage({ name: 'form' })}
      />
    );
  };

  return (
    <>
      <Header title={t('scheduled.title')} />
      <ScrollArea className="flex-1">
        <div className="mx-auto w-full max-w-[760px] px-6 pt-2 pb-8">{content()}</div>
      </ScrollArea>
    </>
  );
}
