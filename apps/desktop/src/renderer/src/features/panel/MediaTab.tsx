import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Copy, Download, Images, RefreshCw, Trash } from 'lucide-react';
import { Button, EmptyState, IconButton, ScrollArea, Skeleton, ZoomableImage, copyText, toast } from '@huaye/ui';
import type { Asset } from '@huaye/shared';
import { api, assetUrl, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { ScopeToggle, Toolbar, attempt, errMsg, formatTime, useDebouncedCallback, type Scope } from './shared';
import { useT } from '../../i18n';

export function MediaTab({ active }: { active: boolean }): ReactElement {
  const activeId = useApp((s) => s.activeId);
  const t = useT();
  const [scopePref, setScope] = useState<Scope>('conversation');
  const scope: Scope = activeId ? scopePref : 'all';
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await api.assets.list({
        kind: ['image', 'video'],
        conversationId: scope === 'conversation' && activeId ? activeId : undefined,
      });
      setAssets([...list].sort((a, b) => b.createdAt - a.createdAt));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
      setAssets([]);
    }
  }, [scope, activeId]);

  useEffect(() => {
    setAssets(null);
  }, [reload]);

  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  // 一轮里可能连续生成多张图，合并成一次刷新
  const reloadSoon = useDebouncedCallback(() => void reload(), 300);
  useEffect(
    () =>
      onEvent('agent:event', (e) => {
        if (e.type === 'tool_result' && e.result.display?.some((d) => d.type === 'media_output')) reloadSoon();
      }),
    [reloadSoon],
  );

  const remove = async (a: Asset): Promise<void> => {
    setAssets((list) => list?.filter((x) => x.id !== a.id) ?? null);
    const ok = await attempt(async () => {
      await api.assets.delete(a.id);
      return true;
    }, t('common.deleteFailed'));
    if (ok) toast.success(a.kind === 'video' ? t('mediaLib.videoDeleted') : t('mediaLib.imageDeleted'));
    else void reload();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-tertiary">
          {assets && assets.length > 0 ? t('mediaLib.count', { count: assets.length }) : t('mediaLib.title')}
        </span>
        {activeId ? <ScopeToggle value={scope} onChange={setScope} /> : null}
        <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} onClick={() => void reload()} />
      </Toolbar>
      <ScrollArea className="flex-1 p-2">
        {assets === null ? (
          <div className="grid grid-cols-2 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="aspect-square w-full rounded-md" />
            ))}
          </div>
        ) : error ? (
          <EmptyState
            title={t('mediaLib.loadFailed')}
            description={error}
            action={<Button onClick={() => void reload()}>{t('common.retry')}</Button>}
          />
        ) : assets.length === 0 ? (
          <EmptyState
            icon={<Images />}
            title={scope === 'conversation' ? t('mediaLib.emptyInChat') : t('mediaLib.empty')}
            description={t('mediaLib.empty.desc')}
            action={scope === 'conversation' ? <Button onClick={() => setScope('all')}>{t('panel.viewAll')}</Button> : undefined}
          />
        ) : (
          // CSS 多列实现瀑布流：图片保持原始比例，不需要预先知道尺寸
          <div className="columns-2 gap-2">
            {assets.map((a) => (
              <MediaCard key={a.id} asset={a} onDelete={() => void remove(a)} />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

function MediaCard({ asset, onDelete }: { asset: Asset; onDelete: () => void }): ReactElement {
  const t = useT();
  const src = assetUrl(asset.id);
  const caption = asset.prompt ?? asset.name;
  return (
    <figure className="group relative mb-2 break-inside-avoid overflow-hidden rounded-md border border-border bg-subtle">
      {asset.kind === 'video' ? (
        <video src={src} controls preload="metadata" className="block w-full" />
      ) : (
        <ZoomableImage src={src} alt={caption ?? ''} draggable={false} className="block h-auto min-h-16 w-full object-cover" />
      )}
      <div
        className={
          'pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-glass-border bg-popover p-0.5 opacity-0 shadow-sm backdrop-blur-md ' +
          'transition-opacity duration-fast group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'
        }
      >
        <IconButton
          label={t('common.saveAs')}
          size="sm"
          icon={<Download />}
          onClick={() => void attempt(() => api.assets.saveAs(asset.id), t('common.saveFailed')).then((ok) => ok && toast.success(t('common.saved')))}
        />
        {asset.prompt ? (
          <IconButton
            label={t('mediaLib.copyPrompt')}
            size="sm"
            icon={<Copy />}
            onClick={() => {
              const prompt = asset.prompt ?? '';
              void copyText(prompt).then((ok) => (ok ? toast.success(t('mediaLib.promptCopied')) : toast.error(t('common.copyFailed'))));
            }}
          />
        ) : null}
        <IconButton label={t('common.delete')} size="sm" icon={<Trash />} className="hover:text-danger" onClick={onDelete} />
      </div>
      {caption ? (
        <figcaption className="flex flex-col gap-0.5 px-2 py-1.5" title={caption}>
          <span className="selectable line-clamp-2 text-xs text-secondary">{caption}</span>
          <span className="text-xs text-tertiary">{formatTime(asset.createdAt)}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}
