import { useRef, type ReactElement } from 'react';
import { Copy, Download, Maximize2, MessageSquare, Trash2 } from 'lucide-react';
import { IconButton, Skeleton, Tooltip, ZoomableImage, copyText, toast } from '@huaye/ui';
import type { Asset } from '@huaye/shared';
import { api, assetUrl } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { useApp } from '../../stores/app';
import { attempt } from '../panel/shared';
import { useT } from '../../i18n';

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3';

export function MediaGrid({ assets, onDelete }: { assets: Asset[]; onDelete(asset: Asset): void }): ReactElement {
  return (
    <ul className={GRID}>
      {assets.map((a) => (
        <MediaCard key={a.id} asset={a} onDelete={() => onDelete(a)} />
      ))}
    </ul>
  );
}

export function MediaGridSkeleton(): ReactElement {
  return (
    <div className={GRID}>
      {Array.from({ length: 8 }, (_, i) => (
        <Skeleton key={i} className="aspect-square w-full" />
      ))}
    </div>
  );
}

function MediaCard({ asset, onDelete }: { asset: Asset; onDelete(): void }): ReactElement {
  const t = useT();
  const image = useRef<HTMLImageElement>(null);
  const conversationId = useApp((s) => s.conversations.find((c) => c.id === asset.conversationId)?.id);
  const src = assetUrl(asset.id);
  const prompt = asset.prompt;
  const caption = prompt ?? asset.name;

  const saveAs = async (): Promise<void> => {
    if (await attempt(() => api.assets.saveAs(asset.id), t('common.saveFailed'))) toast.success(t('common.saved'));
  };
  const copyPrompt = async (text: string): Promise<void> => {
    if (await copyText(text)) toast.success(t('mediaLib.promptCopied'));
    else toast.error(t('common.copyFailed'));
  };

  return (
    <li className="group flex min-w-0 flex-col gap-1.5">
      <div className="relative aspect-square overflow-hidden rounded-lg border border-border bg-subtle">
        {asset.kind === 'video' ? (
          // 视频就地播放，裁成方形会丢画面，所以完整显示；全屏用播放器自带的按钮
          <video src={src} controls preload="metadata" aria-label={caption} className="size-full object-contain" />
        ) : (
          <ZoomableImage ref={image} src={src} alt={caption ?? ''} draggable={false} className="size-full object-cover" />
        )}
        <div
          className={
            'pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-glass-border bg-popover p-0.5 opacity-0 shadow-sm backdrop-blur-md ' +
            'transition-opacity duration-fast group-hover:pointer-events-auto group-hover:opacity-100 ' +
            // 用 focus-visible：鼠标点过按钮后焦点还在，用 focus-within 操作条会一直不消失
            'group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100'
          }
        >
          {asset.kind === 'image' ? (
            // 大图由 ZoomableImage 管理，这里借它的点击打开，让键盘也能预览
            <IconButton label={t('common.preview')} size="sm" icon={<Maximize2 />} onClick={() => image.current?.click()} />
          ) : null}
          <IconButton label={t('common.saveAs')} size="sm" icon={<Download />} onClick={() => void saveAs()} />
          {prompt ? <IconButton label={t('mediaLib.copyPrompt')} size="sm" icon={<Copy />} onClick={() => void copyPrompt(prompt)} /> : null}
          {conversationId ? (
            <IconButton
              label={t('works.openSession')}
              size="sm"
              icon={<MessageSquare />}
              onClick={() => useApp.getState().selectConversation(conversationId)}
            />
          ) : null}
          <IconButton label={t('common.delete')} size="sm" icon={<Trash2 />} className="hover:text-danger" onClick={onDelete} />
        </div>
      </div>
      <div className="flex min-w-0 items-baseline gap-2 px-0.5 text-xs">
        {caption ? (
          <Tooltip content={caption} side="bottom">
            <span className="min-w-0 flex-1 truncate text-secondary">{caption}</span>
          </Tooltip>
        ) : null}
        <span className="shrink-0 text-tertiary tabular-nums">{formatTime(asset.createdAt)}</span>
      </div>
    </li>
  );
}
