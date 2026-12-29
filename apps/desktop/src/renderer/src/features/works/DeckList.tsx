import { useState, type ReactElement } from 'react';
import { Download, Presentation } from 'lucide-react';
import { Button, Skeleton, Tooltip, toast } from '@huaye/ui';
import type { DeckRecord } from '@huaye/shared';
import { api } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { useApp } from '../../stores/app';
import { attempt } from '../panel/shared';
import { useT } from '../../i18n';

/** 列表只要页数，不值得为每一份跑完整校验；结构不对就不显示 */
function slideCount(deck: unknown): number | undefined {
  if (typeof deck !== 'object' || deck === null || !('slides' in deck)) return undefined;
  return Array.isArray(deck.slides) ? deck.slides.length : undefined;
}

function openDeck(d: DeckRecord): void {
  const app = useApp.getState();
  if (d.conversationId && app.conversations.some((c) => c.id === d.conversationId)) app.selectConversation(d.conversationId);
  app.openPanel('deck', { deckId: d.id });
}

export function DeckList({ decks }: { decks: DeckRecord[] }): ReactElement {
  return (
    <ul className="flex flex-col gap-0.5">
      {decks.map((d) => (
        <DeckRow key={d.id} deck={d} />
      ))}
    </ul>
  );
}

export function DeckListSkeleton(): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

function DeckRow({ deck }: { deck: DeckRecord }): ReactElement {
  const t = useT();
  const [exporting, setExporting] = useState(false);
  const title = deck.title || t('deck.untitled');
  const count = slideCount(deck.deck);

  const exportPptx = async (): Promise<void> => {
    setExporting(true);
    const ok = await attempt(() => api.decks.exportPptx(deck.id), t('deck.exportFailed'));
    setExporting(false);
    if (ok) toast.success(t('deck.exported'));
  };

  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md pr-2 transition-colors duration-fast hover:bg-subtle">
      <button
        type="button"
        onClick={() => openDeck(deck)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <Presentation className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
        <span className="flex min-w-0 flex-1 flex-col">
          <Tooltip content={title} align="start">
            <span className="max-w-full self-start truncate text-sm text-primary">{title}</span>
          </Tooltip>
          <span className="truncate text-xs text-tertiary tabular-nums">
            {count === undefined ? null : `${t('works.slideCount', { count })} · `}
            {formatTime(deck.updatedAt)}
          </span>
        </span>
      </button>
      <Button
        variant="ghost"
        size="sm"
        icon={<Download />}
        loading={exporting}
        aria-label={t('works.exportNamed', { title })}
        onClick={() => void exportPptx()}
      >
        {t('deck.export')}
      </Button>
    </li>
  );
}
