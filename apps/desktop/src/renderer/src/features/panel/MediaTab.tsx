import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Copy, Download, Images, RefreshCw, Trash } from 'lucide-react';
import { Button, EmptyState, IconButton, ScrollArea, Skeleton, ZoomableImage, copyText, toast } from '@huaye/ui';
import type { Asset } from '@huaye/shared';
import { api, assetUrl, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { ScopeToggle, Toolbar, attempt, errMsg, formatTime, useDebouncedCallback, type Scope } from './shared';

export function MediaTab({ active }: { active: boolean }): ReactElement {
  const activeId = useApp((s) => s.activeId);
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
    }, '删除失败');
    if (ok) toast.success(a.kind === 'video' ? '已删除视频' : '已删除图片');
    else void reload();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-tertiary">
          {assets && assets.length > 0 ? `${assets.length} 项` : '媒体库'}
        </span>
        {activeId ? <ScopeToggle value={scope} onChange={setScope} /> : null}
        <IconButton label="刷新" size="sm" icon={<RefreshCw />} onClick={() => void reload()} />
      </Toolbar>
      <ScrollArea className="flex-1 p-2">
        {assets === null ? (
          <div className="grid grid-cols-2 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="aspect-square w-full rounded-md" />
            ))}
          </div>
        ) : error ? (
          <EmptyState title="无法读取媒体库" description={error} action={<Button onClick={() => void reload()}>重试</Button>} />
        ) : assets.length === 0 ? (
          <EmptyState
            icon={<Images />}
            title={scope === 'conversation' ? '这个会话还没有图片或视频' : '还没有图片或视频'}
            description="在对话中让 Agent 生成图片或视频，产物会自动收集到这里。"
            action={scope === 'conversation' ? <Button onClick={() => setScope('all')}>查看全部</Button> : undefined}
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
          label="另存为"
          size="sm"
          icon={<Download />}
          onClick={() => void attempt(() => api.assets.saveAs(asset.id), '保存失败').then((ok) => ok && toast.success('已保存'))}
        />
        {asset.prompt ? (
          <IconButton
            label="复制提示词"
            size="sm"
            icon={<Copy />}
            onClick={() => {
              const prompt = asset.prompt ?? '';
              void copyText(prompt).then((ok) => (ok ? toast.success('已复制提示词') : toast.error('复制失败')));
            }}
          />
        ) : null}
        <IconButton label="删除" size="sm" icon={<Trash />} className="hover:text-danger" onClick={onDelete} />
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
