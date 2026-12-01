import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Check, Download, Palette, Presentation, RefreshCw } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  EmptyState,
  IconButton,
  Select,
  Skeleton,
  Tooltip,
  toast,
} from '@huaye/ui';
import { listThemes, validateDeck, type Deck, type ImageRef } from '@huaye/pptx';
import { DeckPreview, type DeckPreviewStrings } from '@huaye/pptx/react';
import type { DeckRecord } from '@huaye/shared';
import { api, assetUrl, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { ScopeToggle, Toolbar, attempt, errMsg, type Scope } from './shared';
import { t as translate } from '../../i18n/core';
import { useT, type MessageKey } from '../../i18n';

const THEMES = listThemes();

// 演示主题名来自 @huaye/pptx 的数据（中文），界面里按 id 换成当前语言；未知主题沿用原名
const THEME_NAME_KEYS: Record<string, MessageKey> = {
  aurora: 'deck.theme.aurora',
  paper: 'deck.theme.paper',
  midnight: 'deck.theme.midnight',
};

function resolveImageUrl(ref: ImageRef): string | undefined {
  if ('assetId' in ref) return assetUrl(ref.assetId);
  if ('url' in ref) return ref.url;
  return undefined;
}

function themeIdOf(deck: Deck): string {
  return typeof deck.theme === 'string' ? deck.theme : deck.theme.base;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function DeckTab({ active }: { active: boolean }): ReactElement {
  const activeId = useApp((s) => s.activeId);
  const t = useT();
  const deckId = useApp((s) => s.panel.deckId);
  const [scopePref, setScope] = useState<Scope>('conversation');
  const scope: Scope = activeId ? scopePref : 'all';
  const [decks, setDecks] = useState<DeckRecord[] | null>(null);
  const [current, setCurrent] = useState<DeckRecord | null>(null);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [slide, setSlide] = useState(0);
  const [exporting, setExporting] = useState(false);

  const reloadList = useCallback(async () => {
    try {
      const list = await api.decks.list(scope === 'conversation' && activeId ? activeId : undefined);
      setDecks([...list].sort((a, b) => b.updatedAt - a.updatedAt));
    } catch (e) {
      toast.error(translate('deck.loadFailed'), { description: errMsg(e) });
      setDecks([]);
    }
  }, [scope, activeId]);

  useEffect(() => {
    if (active) void reloadList();
  }, [active, reloadList]);

  // panel.deckId 是“对话里点了某份演示”的显式选择，优先；否则默认最近更新的一份
  const selectedId = deckId ?? decks?.[0]?.id;

  const loadCurrent = useCallback(async (id: string) => {
    try {
      const rec = await api.decks.get(id);
      setCurrent(rec);
      setCurrentError(rec ? null : translate('deck.gone'));
    } catch (e) {
      setCurrentError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    setSlide(0);
    setCurrent(null);
    setCurrentError(null);
    if (selectedId) void loadCurrent(selectedId);
  }, [selectedId, loadCurrent]);

  // Agent 改了当前演示 → 刷新预览；生成了新演示 → 刷新列表（新演示更新时间最新，会被默认选中）
  useEffect(
    () =>
      onEvent('agent:event', (e) => {
        if (e.type !== 'tool_result') return;
        for (const d of e.result.display ?? []) {
          if (d.type !== 'deck') continue;
          if (d.deckId === selectedId) void loadCurrent(d.deckId);
          void reloadList();
        }
      }),
    [selectedId, loadCurrent, reloadList],
  );

  const parsed = useMemo(() => (current ? validateDeck(current.deck) : null), [current]);

  const options = useMemo(() => {
    const list = decks ?? [];
    const all = current && !list.some((d) => d.id === current.id) ? [current, ...list] : list;
    return all.map((d) => ({ value: d.id, label: d.title || t('deck.untitled') }));
  }, [decks, current, t]);

  const previewStrings = useMemo<DeckPreviewStrings>(
    () => ({
      preview: (title) => t('deck.preview', { title }),
      thumbnails: t('deck.thumbnails'),
      slide: (n) => t('deck.slide', { n }),
      layoutWarning: t('deck.layoutWarning'),
      prev: t('deck.prev'),
      next: t('deck.next'),
      present: t('deck.present'),
      notes: t('deck.notes'),
      presentMode: t('deck.presentMode'),
      exitPresent: t('deck.exitPresent'),
    }),
    [t],
  );

  const setTheme = async (themeId: string): Promise<void> => {
    if (!current || !parsed?.ok) return;
    const base = isRecord(current.deck) ? current.deck : parsed.deck;
    const next = { ...base, theme: themeId };
    const prev = current;
    // 乐观更新：主题切换应即时可见，失败再回滚
    setCurrent({ ...current, deck: next });
    const rec = await attempt(() => api.decks.save(current.id, next), t('deck.themeSaveFailed'));
    setCurrent(rec ?? prev);
  };

  const exportPptx = async (): Promise<void> => {
    if (!current) return;
    setExporting(true);
    const ok = await attempt(() => api.decks.exportPptx(current.id), t('deck.exportFailed'));
    setExporting(false);
    if (ok) toast.success(t('deck.exported'));
  };

  const toolbar = (
    <Toolbar>
      {options.length > 1 ? (
        <Select
          size="sm"
          variant="ghost"
          aria-label={t('deck.select')}
          options={options}
          value={selectedId}
          onValueChange={(id) => useApp.getState().openPanel('deck', { deckId: id })}
          className="min-w-0 flex-1"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-primary" title={current?.title}>
          {current?.title ?? t('deck.deck')}
        </span>
      )}
      {activeId ? <ScopeToggle value={scope} onChange={setScope} /> : null}
      <IconButton label={t('common.refresh')} size="sm" icon={<RefreshCw />} onClick={() => void reloadList()} />
      {current && parsed?.ok ? (
        <>
          <DropdownMenu>
            <Tooltip content={t('general.theme')}>
              <DropdownMenuTrigger asChild>
                <IconButton label={t('general.theme')} hideTooltip size="sm" icon={<Palette />} />
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-52">
              <DropdownMenuLabel>{t('deck.theme')}</DropdownMenuLabel>
              {THEMES.map((theme) => (
                <DropdownMenuItem key={theme.id} onSelect={() => void setTheme(theme.id)}>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex shrink-0 overflow-hidden rounded-sm border border-border">
                      {theme.swatch.map((c, i) => (
                        // 色块展示的是主题数据本身的颜色，不属于界面 token
                        <span key={i} className="size-3" style={{ backgroundColor: c }} />
                      ))}
                    </span>
                    <span className="truncate">{THEME_NAME_KEYS[theme.id] ? t(THEME_NAME_KEYS[theme.id]!) : theme.name}</span>
                  </span>
                  {themeIdOf(parsed.deck) === theme.id ? <Check className="text-accent!" /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton
            label={t('deck.export')}
            size="sm"
            icon={<Download />}
            loading={exporting}
            onClick={() => void exportPptx()}
          />
        </>
      ) : null}
    </Toolbar>
  );

  let body: ReactElement;
  if (decks === null || (selectedId && !current && !currentError)) {
    body = (
      <div className="flex flex-col gap-3 p-3">
        <Skeleton className="aspect-video w-full rounded-lg" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    );
  } else if (!selectedId) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Presentation />}
        title={scope === 'conversation' ? t('deck.emptyInChat') : t('deck.empty')}
        description={t('deck.empty.desc')}
        action={
          scope === 'conversation' ? (
            <Button onClick={() => setScope('all')}>{t('deck.viewAll')}</Button>
          ) : undefined
        }
      />
    );
  } else if (currentError || !current || !parsed) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Presentation />}
        title={t('deck.openFailed')}
        description={currentError ?? undefined}
        action={
          deckId ? (
            <Button onClick={() => useApp.getState().openPanel('deck', { deckId: undefined })}>{t('deck.backToRecent')}</Button>
          ) : undefined
        }
      />
    );
  } else if (!parsed.ok) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Presentation />}
        title={t('deck.invalid')}
        description={
          <span className="selectable block text-left font-mono text-xs whitespace-pre-wrap">
            {parsed.errors.slice(0, 5).join('\n')}
          </span>
        }
      />
    );
  } else {
    body = (
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <DeckPreview
            key={current.id}
            deck={parsed.deck}
            index={slide}
            onSlideChange={setSlide}
            resolveImageUrl={resolveImageUrl}
            className="h-full"
            strings={previewStrings}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbar}
      {body}
    </div>
  );
}
