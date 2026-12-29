import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Images, Presentation } from 'lucide-react';
import { Button, EmptyState, ScrollArea, SegmentedControl } from '@huaye/ui';
import type { Asset, DeckRecord } from '@huaye/shared';
import { api, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { Header } from '../chat/Header';
import { useDebouncedCallback } from '../panel/shared';
import { DeckList, DeckListSkeleton } from './DeckList';
import { MediaGrid, MediaGridSkeleton } from './MediaGrid';
import { useDelayedDelete } from './use-delayed-delete';
import { useList } from './use-list';

type Section = 'media' | 'decks';

const fetchAssets = async (): Promise<Asset[]> =>
  (await api.assets.list({ kind: ['image', 'video'] })).sort((a, b) => b.createdAt - a.createdAt);
const fetchDecks = async (): Promise<DeckRecord[]> => (await api.decks.list()).sort((a, b) => b.updatedAt - a.updatedAt);

/** 回到新会话并填好模板；等输入框挂载后再派发，和命令面板里的同名入口一致 */
function composeInNewSession(text: string): void {
  useApp.getState().newConversation();
  setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: text })), 50);
}

function LoadFailed({ title, error, onRetry }: { title: string; error: string; onRetry(): void }): ReactElement {
  const t = useT();
  return <EmptyState title={title} description={error} action={<Button onClick={onRetry}>{t('common.retry')}</Button>} />;
}

/** 「作品」页：所有会话里生成的图片、视频和演示文稿 */
export function WorksView(): ReactElement {
  const t = useT();
  const [section, setSection] = useState<Section>('media');
  const media = useList(fetchAssets, 'works.mediaLoadFailed');
  const decks = useList(fetchDecks, 'deck.loadFailed');
  const { hidden, remove } = useDelayedDelete();

  const reloadMedia = media.reload;
  const reloadDecks = decks.reload;
  // 一轮里可能连续生成多张图，合并成一次刷新
  const mediaSoon = useDebouncedCallback(() => void reloadMedia(), 300);
  const decksSoon = useDebouncedCallback(() => void reloadDecks(), 300);
  useEffect(() => {
    const onFocus = (): void => {
      mediaSoon();
      decksSoon();
    };
    window.addEventListener('focus', onFocus);
    // 停在这一页时，后台会话可能正在生成
    const off = onEvent('agent:event', (e) => {
      if (e.type !== 'tool_result') return;
      if (e.result.display?.some((d) => d.type === 'media_output')) mediaSoon();
      if (e.result.display?.some((d) => d.type === 'deck')) decksSoon();
    });
    return () => {
      window.removeEventListener('focus', onFocus);
      off();
    };
  }, [mediaSoon, decksSoon]);

  const assets = useMemo(() => media.items?.filter((a) => !hidden.has(a.id)) ?? null, [media.items, hidden]);

  let count = '';
  if (section === 'media' && assets?.length) count = t('mediaLib.count', { count: assets.length });
  if (section === 'decks' && decks.items?.length) count = t('works.deckCount', { count: decks.items.length });

  let body: ReactElement;
  if (section === 'media') {
    if (assets === null) {
      body = media.error ? <LoadFailed title={t('works.mediaLoadFailed')} error={media.error} onRetry={media.retry} /> : <MediaGridSkeleton />;
    } else if (assets.length === 0) {
      body = (
        <EmptyState
          icon={<Images />}
          title={t('mediaLib.empty')}
          description={t('works.media.emptyDesc')}
          action={<Button onClick={() => composeInNewSession(t('composer.cmd.image.template'))}>{t('works.makeImage')}</Button>}
        />
      );
    } else {
      body = <MediaGrid assets={assets} onDelete={remove} />;
    }
  } else if (decks.items === null) {
    body = decks.error ? <LoadFailed title={t('deck.loadFailed')} error={decks.error} onRetry={decks.retry} /> : <DeckListSkeleton />;
  } else if (decks.items.length === 0) {
    body = (
      <EmptyState
        icon={<Presentation />}
        title={t('deck.empty')}
        description={t('works.decks.emptyDesc')}
        action={<Button onClick={() => composeInNewSession(t('composer.cmd.ppt.template'))}>{t('works.makeDeck')}</Button>}
      />
    );
  } else {
    body = <DeckList decks={decks.items} />;
  }

  return (
    <>
      <Header title={t('nav.works')} />
      <ScrollArea className="flex-1">
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-4 px-6 pt-2 pb-6">
          <div className="flex items-center justify-between gap-3">
            <SegmentedControl
              aria-label={t('works.section')}
              value={section}
              onValueChange={setSection}
              options={[
                { value: 'media', label: t('works.media') },
                { value: 'decks', label: t('works.decks') },
              ]}
            />
            <span className="shrink-0 text-xs text-tertiary tabular-nums">{count}</span>
          </div>
          {body}
        </div>
      </ScrollArea>
    </>
  );
}
