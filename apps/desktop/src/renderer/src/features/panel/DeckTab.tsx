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
import { DeckPreview } from '@huaye/pptx/react';
import type { DeckRecord } from '@huaye/shared';
import { api, assetUrl, onEvent } from '../../lib/api';
import { useApp } from '../../stores/app';
import { ScopeToggle, Toolbar, attempt, errMsg, type Scope } from './shared';

const THEMES = listThemes();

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
      toast.error('无法读取演示文稿', { description: errMsg(e) });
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
      setCurrentError(rec ? null : '这份演示文稿已不存在');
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
    return all.map((d) => ({ value: d.id, label: d.title || '未命名演示' }));
  }, [decks, current]);

  const setTheme = async (themeId: string): Promise<void> => {
    if (!current || !parsed?.ok) return;
    const base = isRecord(current.deck) ? current.deck : parsed.deck;
    const next = { ...base, theme: themeId };
    const prev = current;
    // 乐观更新：主题切换应即时可见，失败再回滚
    setCurrent({ ...current, deck: next });
    const rec = await attempt(() => api.decks.save(current.id, next), '主题保存失败');
    setCurrent(rec ?? prev);
  };

  const exportPptx = async (): Promise<void> => {
    if (!current) return;
    setExporting(true);
    const ok = await attempt(() => api.decks.exportPptx(current.id), '导出失败');
    setExporting(false);
    if (ok) toast.success('已导出 PPTX');
  };

  const toolbar = (
    <Toolbar>
      {options.length > 1 ? (
        <Select
          size="sm"
          variant="ghost"
          aria-label="选择演示文稿"
          options={options}
          value={selectedId}
          onValueChange={(id) => useApp.getState().openPanel('deck', { deckId: id })}
          className="min-w-0 flex-1"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-primary" title={current?.title}>
          {current?.title ?? '演示文稿'}
        </span>
      )}
      {activeId ? <ScopeToggle value={scope} onChange={setScope} /> : null}
      <IconButton label="刷新" size="sm" icon={<RefreshCw />} onClick={() => void reloadList()} />
      {current && parsed?.ok ? (
        <>
          <DropdownMenu>
            <Tooltip content="主题">
              <DropdownMenuTrigger asChild>
                <IconButton label="主题" hideTooltip size="sm" icon={<Palette />} />
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-52">
              <DropdownMenuLabel>演示主题</DropdownMenuLabel>
              {THEMES.map((t) => (
                <DropdownMenuItem key={t.id} onSelect={() => void setTheme(t.id)}>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex shrink-0 overflow-hidden rounded-sm border border-border">
                      {t.swatch.map((c, i) => (
                        // 色块展示的是主题数据本身的颜色，不属于界面 token
                        <span key={i} className="size-3" style={{ backgroundColor: c }} />
                      ))}
                    </span>
                    <span className="truncate">{t.name}</span>
                  </span>
                  {themeIdOf(parsed.deck) === t.id ? <Check className="text-accent!" /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton
            label="导出 PPTX"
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
        title={scope === 'conversation' ? '这个会话还没有演示文稿' : '还没有演示文稿'}
        description="在对话中让 Agent 帮你做 PPT，例如：“做一份介绍产品亮点的 8 页演示”。"
        action={
          scope === 'conversation' ? (
            <Button onClick={() => setScope('all')}>查看全部演示</Button>
          ) : undefined
        }
      />
    );
  } else if (currentError || !current || !parsed) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Presentation />}
        title="无法打开演示文稿"
        description={currentError ?? undefined}
        action={
          deckId ? (
            <Button onClick={() => useApp.getState().openPanel('deck', { deckId: undefined })}>返回最近的演示</Button>
          ) : undefined
        }
      />
    );
  } else if (!parsed.ok) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Presentation />}
        title="演示文稿数据有误"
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
