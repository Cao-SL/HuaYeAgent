import { useEffect, useState, type ReactElement } from 'react';
import { Download, Maximize2, Presentation } from 'lucide-react';
import { Button, IconButton, Skeleton, ZoomableImage, cn } from '@huaye/ui';
import { validateDeck, type Deck, type ImageRef } from '@huaye/pptx';
import { SlideView } from '@huaye/pptx/react';
import type { DeckBlock, DisplayBlock, MediaOutputBlock } from '@huaye/shared';
import { ReviewCard } from './ReviewCard';
import { TaskSuggestionCard } from './TaskSuggestionCard';
import { api, assetUrl, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';

export const resolveDeckImage = (ref: ImageRef): string | undefined =>
  'assetId' in ref ? assetUrl(ref.assetId) : 'url' in ref ? ref.url : undefined;

function MediaItem({ b, single }: { b: MediaOutputBlock; single: boolean }): ReactElement {
  const t = useT();
  if (b.kind === 'video') {
    return (
      <div className="group relative overflow-hidden rounded-lg border border-border bg-subtle">
        <video src={assetUrl(b.assetId)} controls preload="metadata" className="block max-h-[420px] w-full bg-overlay-strong" />
      </div>
    );
  }
  return (
    <div className="group relative overflow-hidden rounded-lg border border-border bg-subtle">
      <ZoomableImage
        src={assetUrl(b.assetId)}
        alt={b.prompt ?? t('display.generatedImage')}
        className={cn('block w-full object-cover', single ? 'max-h-[480px] object-contain' : 'aspect-square')}
      />
      <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 has-[:focus-visible]:opacity-100">
        <IconButton
          size="sm"
          variant="secondary"
          label={t('common.saveAs')}
          icon={<Download />}
          onClick={() => void api.assets.saveAs(b.assetId)}
          className="glass"
        />
      </div>
    </div>
  );
}

function DeckCard({ b }: { b: DeckBlock }): ReactElement {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const t = useT();

  useEffect(() => {
    let alive = true;
    void api.decks.get(b.deckId).then((rec) => {
      if (!alive) return;
      const r = rec ? validateDeck(rec.deck) : null;
      if (r?.ok) setDeck(r.deck);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [b.deckId, version]);

  // 后续 update_slide 修改同一份演示文稿时刷新缩略图
  useEffect(
    () =>
      onEvent('agent:event', (e) => {
        if (e.type === 'tool_result' && e.result.display?.some((d) => d.type === 'deck' && d.deckId === b.deckId)) setVersion((v) => v + 1);
      }),
    [b.deckId],
  );

  const open = () => useApp.getState().openPanel('deck', { deckId: b.deckId });

  return (
    <div className="msg-in my-2 w-full max-w-[460px] overflow-hidden rounded-xl border border-border bg-surface">
      <button type="button" onClick={open} className="block w-full bg-subtle text-left" aria-label={t('display.openDeck')}>
        {deck?.slides[0] ? (
          <SlideView slide={deck.slides[0]} theme={deck.theme} width={458} index={0} resolveImageUrl={resolveDeckImage} />
        ) : failed ? (
          <div className="flex aspect-video items-center justify-center text-sm text-tertiary">{t('display.previewFailed')}</div>
        ) : (
          <Skeleton shape="block" className="aspect-video w-full rounded-none" />
        )}
      </button>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Presentation className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-primary" title={deck?.title ?? b.title}>
            {deck?.title ?? b.title}
          </div>
          <div className="text-xs text-tertiary">{deck ? t('display.deckSlides', { count: deck.slides.length }) : t('display.deck')}</div>
        </div>
        <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => void api.decks.exportPptx(b.deckId)}>
          {t('common.export')}
        </Button>
        <Button size="sm" variant="secondary" icon={<Maximize2 className="size-3.5" />} onClick={open}>
          {t('common.preview')}
        </Button>
      </div>
    </div>
  );
}

/** 工具产物：生成的图片 / 视频网格、演示文稿卡片、代码审查结果、建议的任务 */
export function DisplayBlocks({ blocks }: { blocks: DisplayBlock[] }): ReactElement {
  const media = blocks.filter((b): b is MediaOutputBlock => b.type === 'media_output');
  const decks = blocks.filter((b): b is DeckBlock => b.type === 'deck');
  return (
    <div className="pl-7">
      {media.length > 0 && (
        <div className={cn('msg-in my-2 grid max-w-[560px] gap-2', media.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {media.map((b) => (
            <MediaItem key={b.assetId} b={b} single={media.length === 1} />
          ))}
        </div>
      )}
      {decks.map((b) => (
        <DeckCard key={b.deckId} b={b} />
      ))}
      {blocks.map((b, i) => (b.type === 'review' ? <ReviewCard key={i} block={b} /> : b.type === 'task_suggestion' ? <TaskSuggestionCard key={i} block={b} /> : null))}
    </div>
  );
}
