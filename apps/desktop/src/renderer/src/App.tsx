import { useEffect, useMemo, useSyncExternalStore, type ReactElement } from 'react';
import { Toaster, TooltipProvider, UiStringsProvider, useResolvedTheme, type UiStrings } from '@huaye/ui';
import { api, onEvent } from './lib/api';
import { useApp } from './stores/app';
import { useChat } from './stores/chat';
import { Sidebar } from './features/sidebar/Sidebar';
import { finishDeletes } from './features/sidebar/actions';
import { SplitView } from './features/chat/SplitView';
import { MIN_SPLIT_WIDTH, splitSides } from './lib/split';
import { syncWindowConversation } from './lib/window-scope';
import { PaneStack } from './features/panel/PaneStack';
import { WorksView } from './features/works/WorksView';
import { ScheduledView } from './features/scheduled/ScheduledView';
import { ArchivedView } from './features/sidebar/ArchivedView';
import { useChanges } from './stores/changes';
import { usePlugins } from './stores/plugins';
import { usePr } from './stores/pr';
import { useLoops } from './stores/loops';
import { useSession } from './stores/session';
import { useSideChat } from './stores/side-chat';
import { handleSuggestionEvent } from './stores/suggestions';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useUpdateReadyNotice } from './features/settings/use-update-status';
import { Onboarding } from './features/onboarding/Onboarding';
import { CommandMenu } from './features/command/CommandMenu';
import { ShortcutsDialog } from './features/command/ShortcutsDialog';
import { ConnectRemoteDialog } from './features/remote/ConnectRemoteDialog';
import { useGlobalShortcuts } from './features/command/use-shortcuts';
import { ResizeHandle } from './components/ResizeHandle';
import { useT, type Translator } from './i18n';

function useThemeSync(): void {
  const theme = useApp((s) => s.settings.theme);
  const accent = useApp((s) => s.settings.accent);
  const resolved = useResolvedTheme();
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-accent', accent);
  }, [theme, accent]);
  useEffect(() => {
    void api.system.setTitleBarTheme(resolved);
  }, [resolved]);
}

function buildUiStrings(t: Translator): UiStrings {
  return {
    dialog: t('ui.dialog'),
    close: t('common.close'),
    undo: t('ui.undo'),
    imagePreview: t('ui.imagePreview'),
    progress: t('ui.progress'),
    loading: t('ui.loading'),
    selectPlaceholder: t('ui.selectPlaceholder'),
    copy: t('common.copy'),
    copied: t('common.copied'),
    copyCode: t('ui.copyCode'),
    code: t('ui.code'),
    preview: t('common.preview'),
    expand: t('ui.expand'),
    collapse: t('common.showLess'),
    expandCode: t('ui.expandCode'),
    collapseCode: t('ui.collapseCode'),
    expandAllLines: (lines) => t('ui.expandAllLines', { count: lines }),
    renderingDiagram: t('ui.renderingDiagram'),
    diagramFailed: t('ui.diagramFailed'),
    htmlPreview: t('ui.htmlPreview'),
    svgPreview: t('ui.svgPreview'),
    commandPalette: t('command.title'),
    commandPlaceholder: t('command.placeholder'),
    commandEmpty: t('command.empty'),
    commandSelect: t('command.hint.select'),
    commandRun: t('command.hint.run'),
    diffAddComment: t('review.add'),
    diffCommentPlaceholder: t('review.placeholder'),
    diffCommentSave: t('common.save'),
    diffCommentCancel: t('common.cancel'),
    diffCommentEdit: t('review.edit'),
    diffCommentDelete: t('common.delete'),
    diffCommentOnLine: (line) => t('review.onLine', { line }),
    diffCommentOnOriginal: (line) => t('review.onOriginal', { line }),
    diffUnchangedLines: (lines) => t('review.unchangedLines', { count: lines }),
    chartShowTable: t('chart.showTable'),
    chartShowChart: t('chart.showChart'),
    chartCategory: t('chart.category'),
    chartShare: t('chart.share'),
    chartTotal: t('chart.total'),
    chartNoData: t('chart.noData'),
    chartOther: (items) => t('chart.other', { count: items }),
    chartKeyboardHint: t('chart.keyboardHint'),
    chartAxisUnit: (name, unit) => t('chart.axisUnit', { name, unit }),
    chartSummary: (type, categories) => t(`chart.summary.${type}`, { count: categories }),
    chartExtremes: (highest, lowest) => t('chart.extremes', { highest, lowest }),
    chartCompactUnits: t('chart.compactUnits'),
  };
}

/** 窗口打开（或刷新）之前就在等批准的请求，事件已经错过了，补进来才有地方点批准 */
async function restoreApprovals(): Promise<void> {
  for (const { conversationId, runId, approvals } of await api.chat.activeRuns()) {
    const known = new Set(useChat.getState().runs[conversationId]?.approvals.map((a) => a.id));
    for (const request of approvals ?? []) {
      if (!known.has(request.id)) useChat.getState().handle({ type: 'approval_request', runId, request, conversationId });
    }
  }
}

function useEventBridge(): void {
  useEffect(() => {
    const offs = [
      onEvent('agent:event', (e) => useChat.getState().handle(e)),
      onEvent('queue:returned', ({ conversationId, items }) => useChat.getState().returnInbound(conversationId, items)),
      onEvent('conversation:updated', (c) => useApp.getState().upsertConversation(c)),
      onEvent('conversation:deleted', ({ id }) => useApp.getState().removeConversation(id)),
      onEvent('conversation:undo-lost', () => finishDeletes(false)),
      // 删除独立副本时，用过它的会话也会改指向，所以会话列表一起重新拉取
      onEvent('projects:changed', () => {
        void useApp.getState().refreshProjects();
        void useApp.getState().refreshConversations();
      }),
      onEvent('settings:changed', (settings) => useApp.setState({ settings })),
      // 拉取失败时保留现有内容，不打扰没在操作的这个窗口
      onEvent('providers:changed', () => void useApp.getState().refreshProviders().catch(() => undefined)),
      onEvent('conversation:state-changed', ({ id, part }) => {
        const synced = part === 'messages' ? useChat.getState().reload(id) : useSession.getState().sync(id);
        void synced.catch(() => undefined);
      }),
      // 改动合计跟着文件变化和每轮结束刷新；只管屏幕上的会话，别的会话打开时再算
      onEvent('files:changed', () => {
        const { main, split } = splitSides(useApp.getState());
        for (const id of [main, split]) if (id) useChanges.getState().refresh(id);
      }),
      onEvent('agent:event', (e) => {
        if (e.type === 'run_end' || e.type === 'tool_result') useChanges.getState().refresh(e.conversationId);
      }),
    ];
    offs.push(
      onEvent('side:event', (e) => useSideChat.getState().handle(e)),
      onEvent('agent:event', handleSuggestionEvent),
      onEvent('loops:changed', (change) => useLoops.getState().handle(change)),
      onEvent('plugins:changed', () => usePlugins.getState().refresh()),
      onEvent('pr:autofix-stopped', ({ conversationIds }) => usePr.getState().autoFixStopped(conversationIds)),
      onEvent('pr:autofix-changed', ({ conversationId, enabled }) => usePr.getState().autoFixChanged(conversationId, enabled)),
    );
    void useChat.getState().syncActiveRuns().then(restoreApprovals);
    void useLoops.getState().load();
    void usePlugins.getState().loadCommands();
    return () => offs.forEach((off) => off());
  }, []);
}

/** 右侧面板打开时对话区的最小宽度：低于它输入框工具栏即使收起标签也放不下（DESIGN §2 最小窗口 960） */
const MIN_MAIN_WIDTH = 400;
/** 面板自身的下限，侧栏很宽时宁可压缩对话区也不让面板缩成一条 */
const MIN_PANEL_WIDTH = 280;

function onWindowResize(cb: () => void): () => void {
  window.addEventListener('resize', cb);
  return () => window.removeEventListener('resize', cb);
}

/** 对话区要留多宽。分屏时尽量留够两侧；窗口实在放不下就按一个对话区算，由 SplitView 退成只显示一侧，免得白白挤压面板 */
function useMainMinWidth(sidebarWidth: number): number {
  const split = useApp((s) => s.splitId !== null);
  const fits = useSyncExternalStore(onWindowResize, () => window.innerWidth - sidebarWidth - MIN_PANEL_WIDTH >= MIN_SPLIT_WIDTH * 2);
  return split && fits ? MIN_SPLIT_WIDTH * 2 : MIN_MAIN_WIDTH;
}

export function App(): ReactElement | null {
  const ready = useApp((s) => s.ready);
  const needsOnboarding = useApp((s) => s.ready && !s.settings.onboarded && s.providers.length === 0);
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const panelOpen = useApp((s) => s.panel.open);
  const panelWidth = useApp((s) => s.panel.width);
  const view = useApp((s) => s.view);
  const activeId = useApp((s) => s.activeId);
  const mainMinWidth = useMainMinWidth(collapsed ? 0 : sidebarWidth);
  const t = useT();
  const uiStrings = useMemo(() => buildUiStrings(t), [t]);

  useEffect(() => {
    // 让系统拼写检查、读屏与 CSS :lang() 按界面语言工作
    document.documentElement.lang = t.lang;
  }, [t.lang]);

  useEffect(() => {
    void useApp.getState().init();
  }, []);
  useEffect(() => {
    if (ready) syncWindowConversation(activeId);
  }, [ready, activeId]);
  useEffect(() => {
    // 等加载完：要告诉用户的话得有地方显示，文字也要按设置里的语言
    if (ready) finishDeletes(true);
  }, [ready]);
  useThemeSync();
  useEventBridge();
  useGlobalShortcuts();
  useUpdateReadyNotice();

  if (!ready) return null;

  return (
    <UiStringsProvider strings={uiStrings}>
      <TooltipProvider>
        <div className="flex h-full w-full overflow-hidden">
          {!collapsed && (
            <>
              <aside
                style={{ width: sidebarWidth }}
                className="relative flex h-full shrink-0 flex-col bg-sidebar"
              >
                <Sidebar />
              </aside>
              <ResizeHandle
                side="right"
                onResize={(dx) => useApp.getState().setSidebarWidth(useApp.getState().sidebarWidth + dx)}
              />
            </>
          )}
          <main className="relative flex h-full min-w-0 flex-1 flex-col bg-app">
            {view === 'works' ? <WorksView /> : view === 'archived' ? <ArchivedView /> : view === 'scheduled' ? <ScheduledView /> : <SplitView />}
          </main>
          {panelOpen && (
            <ResizeHandle
              side="left"
              onResize={(dx) => useApp.getState().setPanelWidth(useApp.getState().panel.width - dx)}
            />
          )}
          {/* 整列收起时只是隐藏：终端会话和文件树的状态要留着 */}
          <section
            hidden={!panelOpen}
            // 窗口变窄时面板让出空间，保证对话区至少 mainMinWidth；不写回 store，窗口变宽后恢复用户设定的宽度
            style={{
              width: panelWidth,
              minWidth: MIN_PANEL_WIDTH,
              maxWidth: `calc(100% - ${collapsed ? 0 : sidebarWidth}px - ${mainMinWidth}px)`,
            }}
            className={panelOpen ? 'flex h-full shrink-0 flex-col border-l border-border bg-surface' : 'hidden'}
          >
            <PaneStack />
          </section>
        </div>
        <SettingsDialog />
        <CommandMenu />
        <ShortcutsDialog />
        <ConnectRemoteDialog />
        {needsOnboarding && <Onboarding />}
        <Toaster />
      </TooltipProvider>
    </UiStringsProvider>
  );
}
