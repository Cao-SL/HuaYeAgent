import type { ReactElement } from 'react';
import { ListFilter } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '@huaye/ui';
import { useT, type MessageKey } from '../../i18n';
import { useApp, type SidebarFilter, type SidebarGroupBy, type SidebarSortBy } from '../../stores/app';

const GROUP_BY: ReadonlyArray<[SidebarGroupBy, MessageKey]> = [
  ['project', 'sidebar.groupBy.project'],
  ['status', 'sidebar.groupBy.status'],
  ['date', 'sidebar.groupBy.date'],
  ['none', 'sidebar.groupBy.none'],
];

const SORT_BY: ReadonlyArray<[SidebarSortBy, MessageKey]> = [
  ['updated', 'sidebar.sortBy.updated'],
  ['created', 'sidebar.sortBy.created'],
  ['title', 'sidebar.sortBy.title'],
];

export const FILTER_LABELS: Record<SidebarFilter, MessageKey> = {
  all: 'sidebar.filter.all',
  running: 'sidebar.status.running',
  waiting: 'sidebar.status.waiting',
  unread: 'sidebar.status.unread',
};
const FILTERS = Object.entries(FILTER_LABELS) as Array<[SidebarFilter, MessageKey]>;

function RadioSection<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<[T, MessageKey]>;
  onChange(value: T): void;
}): ReactElement {
  const t = useT();
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup aria-label={label} value={value}>
        {options.map(([id, text]) => (
          <DropdownMenuRadioItem key={id} value={id} onSelect={() => onChange(id)}>
            {t(text)}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

export function GroupSortMenu(): ReactElement {
  const { groupBy, sortBy, filter } = useApp((s) => s.sidebar);
  const setPrefs = useApp((s) => s.setSidebarPrefs);
  const t = useT();
  const filtered = filter !== 'all';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          size="xs"
          label={filtered ? t('sidebar.organizeFiltered', { filter: t(FILTER_LABELS[filter]) }) : t('sidebar.organize')}
          icon={<ListFilter />}
          // 只借用按下态的强调色；这是菜单按钮，不该带 aria-pressed
          data-active={filtered ? '' : undefined}
        />
      </DropdownMenuTrigger>
      {/* 菜单渲染在别处，但 React 事件仍会冒泡到组标题：在菜单里点右键不该再弹出项目菜单 */}
      <DropdownMenuContent align="end" onContextMenu={(e) => e.stopPropagation()}>
        <RadioSection label={t('sidebar.groupBy')} value={groupBy} options={GROUP_BY} onChange={(v) => setPrefs({ groupBy: v })} />
        <DropdownMenuSeparator />
        <RadioSection label={t('sidebar.sortBy')} value={sortBy} options={SORT_BY} onChange={(v) => setPrefs({ sortBy: v })} />
        <DropdownMenuSeparator />
        <RadioSection label={t('sidebar.filter')} value={filter} options={FILTERS} onChange={(v) => setPrefs({ filter: v })} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
