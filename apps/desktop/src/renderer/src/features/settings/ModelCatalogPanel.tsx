import { Plus, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type { ProviderRecord } from '@huaye/shared';
import { Badge, Button, Checkbox, cn, IconButton, Input, Spinner, toast } from '@huaye/ui';
import type { CatalogModel } from '../../../../shared/api';
import { api } from '../../lib/api';
import { formatTokens } from '../../lib/format';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { describeProviderError } from './constants';
import { errorMessage, InlineStatus } from './parts';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; models: CatalogModel[]; recommended?: string };

/**
 * 「可添加的模型」：就地展开在模型列表上方，拉到的清单只用来挑选，不直接写入列表。
 * 每次挂载拉一次；需要重新拉取时由父组件换 key 重新挂载，省得在这里维护刷新状态。
 */
export function ModelCatalogPanel({
  provider,
  refresh,
  preselectRecommended,
  onClose,
  onAdded,
}: {
  provider: ProviderRecord;
  /** true 时忽略主进程缓存重新拉取（用户点「获取模型列表」）；新建服务商后刚测试过，用缓存即可 */
  refresh: boolean;
  /** 新建服务商时预选推荐模型，让用户一步就能开始对话 */
  preselectRecommended: boolean;
  onClose: () => void;
  onAdded: (ids: string[]) => void;
}): ReactElement {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const t = useT();

  useEffect(() => {
    let alive = true;
    api.providers.catalog(provider.id, refresh).then(
      (r) => {
        if (!alive) return;
        if (!r.ok) {
          setState({ status: 'error', message: describeProviderError(r.error) });
          return;
        }
        setState({ status: 'ready', models: r.models, recommended: r.recommended });
        if (preselectRecommended && r.recommended) setSelected(new Set([r.recommended]));
      },
      (e: unknown) => alive && setState({ status: 'error', message: errorMessage(e) }),
    );
    return () => {
      alive = false;
    };
  }, [provider.id, refresh, preselectRecommended]);

  const models = useMemo(() => (state.status === 'ready' ? state.models : []), [state]);
  const recommended = state.status === 'ready' ? state.recommended : undefined;
  const q = query.trim().toLowerCase();

  const { notAdded, added } = useMemo(() => {
    const hit = (m: CatalogModel) => !q || m.id.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q);
    const rest = models.filter((m) => !m.added && hit(m));
    // 推荐模型置顶：清单动辄上百项，预选了却要滚动去找就失去意义了
    const rec = rest.findIndex((m) => m.id === recommended);
    if (rec > 0) rest.unshift(...rest.splice(rec, 1));
    return { notAdded: rest, added: models.filter((m) => m.added && hit(m)) };
  }, [models, q, recommended]);

  const addedTotal = models.filter((m) => m.added).length;
  const selectedCount = models.filter((m) => !m.added && selected.has(m.id)).length;
  const shownSelected = notAdded.filter((m) => selected.has(m.id)).length;
  const allState = notAdded.length && shownSelected === notAdded.length ? true : shownSelected ? 'indeterminate' : false;

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // 只作用于当前筛选结果：先搜 "gpt-5" 再全选是最常见的批量添加方式
  const toggleAll = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const m of notAdded) {
        if (on) next.add(m.id);
        else next.delete(m.id);
      }
      return next;
    });

  const add = async () => {
    const ids = models.filter((m) => !m.added && selected.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
    setAdding(true);
    try {
      const done = await api.providers.addModels(provider.id, ids);
      await useApp.getState().refreshProviders();
      toast.success(t('models.catalog.addedToast', { count: done.length }));
      onAdded(done);
    } catch (e) {
      toast.error(t('common.addFailed'), { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const row = (m: CatalogModel) => {
    const name = m.displayName || m.id;
    return (
      <label
        key={m.id}
        className={cn('flex min-h-9 items-center gap-2.5 px-3 py-1.5', m.added ? 'opacity-60' : 'hover:bg-subtle')}
      >
        <Checkbox
          checked={m.added || selected.has(m.id)}
          disabled={m.added}
          aria-label={t('models.catalog.select', { name })}
          onCheckedChange={(v) => toggle(m.id, v)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm text-primary" title={name}>
              {name}
            </span>
            {m.id === recommended ? <Badge tone="accent">{t('models.catalog.recommended')}</Badge> : null}
          </div>
          {m.displayName && m.displayName !== m.id ? (
            <div className="truncate font-mono text-xs text-tertiary" title={m.id}>
              {m.id}
            </div>
          ) : null}
        </div>
        <span className="w-12 shrink-0 text-right text-xs tabular-nums text-tertiary">{formatTokens(m.contextWindow)}</span>
        {/* 固定三格，没有的能力留空位，各行的标签才能对齐 */}
        <div className="grid shrink-0 grid-cols-3 gap-1">
          {(['vision', 'thinking', 'tools'] as const).map((key) => (
            <Badge key={key} className={cn('justify-center', !m.capabilities[key] && 'invisible')}>
              {t(`models.cap.${key}`)}
            </Badge>
          ))}
        </div>
      </label>
    );
  };

  const section = (label: string, list: CatalogModel[]) =>
    list.length ? (
      <div>
        <div className="sticky top-0 z-10 border-b border-border bg-app px-3 py-1 text-xs text-tertiary">
          {label} · {list.length}
        </div>
        <div className="divide-y divide-border">{list.map(row)}</div>
      </div>
    ) : null;

  return (
    <section
      aria-label={t('models.catalog.title')}
      className="animate-rise-in flex flex-col gap-2 rounded-md border border-border-strong bg-surface p-3 shadow-control"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <h5 className="text-sm font-medium text-primary">{t('models.catalog.title')}</h5>
        {state.status === 'ready' ? (
          <span className="text-xs text-tertiary">{t('models.catalog.summary', { count: models.length, added: addedTotal })}</span>
        ) : null}
        <div className="flex-1" />
        <IconButton size="xs" label={t('models.catalog.close')} icon={<X />} onClick={onClose} />
      </div>

      {state.status === 'loading' ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-tertiary">
          <Spinner size="xs" />
          {t('models.catalog.loading')}
        </div>
      ) : state.status === 'error' ? (
        <InlineStatus tone="danger">{state.message}</InlineStatus>
      ) : models.length === 0 ? (
        <p className="py-4 text-center text-xs text-tertiary">{t('models.catalog.empty')}</p>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Input
              size="sm"
              className="flex-1"
              autoFocus
              aria-label={t('models.catalog.search')}
              placeholder={t('models.catalog.search')}
              leading={<Search />}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <label className="flex shrink-0 items-center gap-2 text-xs text-secondary">
              <Checkbox
                checked={allState}
                disabled={!notAdded.length}
                aria-label={t('models.catalog.selectAllLabel')}
                onCheckedChange={toggleAll}
              />
              {t('models.catalog.selectAll')}
            </label>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-md border border-border">
            {section(t('models.catalog.notAdded'), notAdded)}
            {section(t('models.catalog.added'), added)}
            {notAdded.length + added.length === 0 ? (
              <p className="px-3 py-3 text-center text-xs text-tertiary">{t('models.noMatch')}</p>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t('models.catalog.close')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus />}
              loading={adding}
              disabled={!selectedCount}
              onClick={() => void add()}
            >
              {t('models.catalog.addSelected', { count: selectedCount })}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
