import { useEffect, useMemo, type ReactElement } from 'react';
import { Toaster, TooltipProvider, UiStringsProvider, useResolvedTheme, type UiStrings } from '@huaye/ui';
import { api, onEvent } from './lib/api';
import { useApp } from './stores/app';
import { useChat } from './stores/chat';
import { Sidebar } from './features/sidebar/Sidebar';
import { ChatView } from './features/chat/ChatView';
import { RightPanel } from './features/panel/RightPanel';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useUpdateReadyNotice } from './features/settings/use-update-status';
import { Onboarding } from './features/onboarding/Onboarding';
import { CommandMenu } from './features/command/CommandMenu';
import { ShortcutsDialog } from './features/command/ShortcutsDialog';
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
  };
}

function useEventBridge(): void {
  useEffect(() => {
    const offs = [
      onEvent('agent:event', (e) => useChat.getState().handle(e)),
      onEvent('conversation:updated', (c) => useApp.getState().upsertConversation(c)),
    ];
    void useChat.getState().syncActiveRuns();
    return () => offs.forEach((off) => off());
  }, []);
}

export function App(): ReactElement | null {
  const ready = useApp((s) => s.ready);
  const needsOnboarding = useApp((s) => s.ready && !s.settings.onboarded && s.providers.length === 0);
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const panel = useApp((s) => s.panel);
  const t = useT();
  const uiStrings = useMemo(() => buildUiStrings(t), [t]);

  useEffect(() => {
    // 让系统拼写检查、读屏与 CSS :lang() 按界面语言工作
    document.documentElement.lang = t.lang;
  }, [t.lang]);

  useEffect(() => {
    void useApp.getState().init();
  }, []);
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
            <ChatView />
          </main>
          {panel.open && (
            <>
              <ResizeHandle
                side="left"
                onResize={(dx) => useApp.getState().setPanelWidth(useApp.getState().panel.width - dx)}
              />
              <section
                style={{ width: panel.width }}
                className="flex h-full shrink-0 flex-col border-l border-border bg-surface"
              >
                <RightPanel />
              </section>
            </>
          )}
        </div>
        <SettingsDialog />
        <CommandMenu />
        <ShortcutsDialog />
        {needsOnboarding && <Onboarding />}
        <Toaster />
      </TooltipProvider>
    </UiStringsProvider>
  );
}
