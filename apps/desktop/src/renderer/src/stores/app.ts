import { create } from 'zustand';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type ConversationRecord,
  type ModelRecord,
  type ProjectRecord,
  type ProviderRecord,
} from '@huaye/shared';
import type { SettingsPatch } from '../../../shared/api';
import { api } from '../lib/api';
import { detectLanguage, setLanguage as syncI18nLanguage, type Language } from '../i18n/core';

export type PanelTab = 'files' | 'changes' | 'git' | 'deck' | 'media' | 'terminal';
export type SettingsTab = 'general' | 'models' | 'media' | 'permissions' | 'skills' | 'mcp' | 'usage' | 'about';

export interface PanelState {
  open: boolean;
  tab: PanelTab;
  width: number;
  /** 打开的文件（相对项目根） */
  filePath?: string;
  deckId?: string;
}

interface AppState {
  ready: boolean;
  settings: AppSettings;
  providers: ProviderRecord[];
  models: ModelRecord[];
  projects: ProjectRecord[];
  conversations: ConversationRecord[];
  /** 当前会话；null 表示新对话草稿（欢迎页） */
  activeId: string | null;
  /** 草稿所属项目（新对话会建在这个项目下） */
  draftProjectId: string | null;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  panel: PanelState;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  search: string;

  init(): Promise<void>;
  refreshSettings(): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<void>;
  /** 用户主动选择语言：记下「已选择过」，此后不再按系统语言自动切换 */
  setLanguage(lang: Language): Promise<void>;
  refreshProviders(): Promise<void>;
  refreshProjects(): Promise<void>;
  refreshConversations(): Promise<void>;
  upsertConversation(c: ConversationRecord): void;
  removeConversation(id: string): void;

  selectConversation(id: string | null): void;
  newConversation(projectId?: string | null): void;
  /** 当前上下文的项目：会话所属项目或草稿项目 */
  currentProjectId(): string | null;

  toggleSidebar(): void;
  setSidebarWidth(w: number): void;
  openPanel(tab: PanelTab, extra?: Partial<PanelState>): void;
  togglePanel(tab?: PanelTab): void;
  closePanel(): void;
  setPanelWidth(w: number): void;
  openSettings(tab?: SettingsTab): void;
  closeSettings(): void;
  setCommandOpen(open: boolean): void;
  setShortcutsOpen(open: boolean): void;
  setSearch(q: string): void;
}

interface UiPersist {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  panelWidth: number;
  activeId: string | null;
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
function persistUi(s: AppState): void {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const ui: UiPersist = {
      sidebarCollapsed: s.sidebarCollapsed,
      sidebarWidth: s.sidebarWidth,
      panelWidth: s.panel.width,
      activeId: s.activeId,
    };
    void api.settings.setKv('ui.layout', ui);
  }, 400);
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  providers: [],
  models: [],
  projects: [],
  conversations: [],
  activeId: null,
  draftProjectId: null,
  sidebarCollapsed: false,
  sidebarWidth: 248,
  panel: { open: false, tab: 'files', width: 440 },
  settingsOpen: false,
  settingsTab: 'general',
  commandOpen: false,
  shortcutsOpen: false,
  search: '',

  async init() {
    const [loaded, providers, models, projects, conversations, ui, languageChosen] = await Promise.all([
      api.settings.get(),
      api.providers.list(),
      api.providers.models(),
      api.projects.list(),
      api.conversations.list(),
      api.settings.getKv<UiPersist>('ui.layout'),
      api.settings.getKv<boolean>('ui.languageChosen'),
    ]);
    let settings = loaded;
    // 首次启动（还没走完向导、也没手动选过语言）时按系统语言决定默认界面语言：
    // 非中文系统默认英文，避免外语用户一打开就面对看不懂的向导。之后只听用户的选择。
    if (!settings.onboarded && !languageChosen) {
      const detected = detectLanguage(navigator.language);
      if (detected !== settings.language) settings = await api.settings.update({ language: detected });
    }
    const activeId = ui?.activeId && conversations.some((c) => c.id === ui.activeId) ? ui.activeId : null;
    set({
      ready: true,
      settings,
      providers,
      models,
      projects,
      conversations,
      activeId,
      sidebarCollapsed: ui?.sidebarCollapsed ?? false,
      sidebarWidth: ui?.sidebarWidth ?? 248,
      panel: { ...get().panel, width: ui?.panelWidth ?? 440 },
    });
  },

  async refreshSettings() {
    set({ settings: await api.settings.get() });
  },
  async updateSettings(patch) {
    // 乐观更新，保证开关类控件即时响应
    const { compactMaxTokens, ...rest } = patch;
    const local: AppSettings = { ...get().settings, ...rest };
    if (compactMaxTokens !== undefined) local.compactMaxTokens = compactMaxTokens ?? undefined;
    set({ settings: local });
    set({ settings: await api.settings.update(patch) });
  },
  async setLanguage(lang) {
    void api.settings.setKv('ui.languageChosen', true);
    await get().updateSettings({ language: lang });
  },
  async refreshProviders() {
    const [providers, models] = await Promise.all([api.providers.list(), api.providers.models()]);
    set({ providers, models });
  },
  async refreshProjects() {
    set({ projects: await api.projects.list() });
  },
  async refreshConversations() {
    set({ conversations: await api.conversations.list() });
  },
  upsertConversation(c) {
    const list = get().conversations.filter((x) => x.id !== c.id);
    list.push(c);
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    set({ conversations: list });
  },
  removeConversation(id) {
    set({
      conversations: get().conversations.filter((c) => c.id !== id),
      activeId: get().activeId === id ? null : get().activeId,
    });
    persistUi(get());
  },

  selectConversation(id) {
    const conv = id ? get().conversations.find((c) => c.id === id) : undefined;
    set({ activeId: id, draftProjectId: conv?.projectId ?? get().draftProjectId });
    persistUi(get());
  },
  newConversation(projectId) {
    set({ activeId: null, draftProjectId: projectId === undefined ? get().currentProjectId() : projectId });
    persistUi(get());
  },
  currentProjectId() {
    const { activeId, conversations, draftProjectId } = get();
    if (activeId) return conversations.find((c) => c.id === activeId)?.projectId ?? null;
    return draftProjectId;
  },

  toggleSidebar() {
    set({ sidebarCollapsed: !get().sidebarCollapsed });
    persistUi(get());
  },
  setSidebarWidth(w) {
    set({ sidebarWidth: clamp(w, 200, 360) });
    persistUi(get());
  },
  openPanel(tab, extra) {
    set({ panel: { ...get().panel, ...extra, open: true, tab } });
  },
  togglePanel(tab) {
    const p = get().panel;
    if (tab && (!p.open || p.tab !== tab)) set({ panel: { ...p, open: true, tab } });
    else set({ panel: { ...p, open: !p.open } });
  },
  closePanel() {
    set({ panel: { ...get().panel, open: false } });
  },
  setPanelWidth(w) {
    set({ panel: { ...get().panel, width: clamp(w, 320, 1100) } });
    persistUi(get());
  },
  openSettings(tab) {
    set({ settingsOpen: true, settingsTab: tab ?? get().settingsTab, commandOpen: false });
  },
  closeSettings() {
    set({ settingsOpen: false });
  },
  setCommandOpen(open) {
    set({ commandOpen: open });
  },
  setShortcutsOpen(open) {
    set({ shortcutsOpen: open });
  },
  setSearch(q) {
    set({ search: q });
  },
}));

// 非 React 代码（toast、格式化函数）用的 t() 读模块级语言，这里保持它与设置同步
syncI18nLanguage(useApp.getState().settings.language);
useApp.subscribe((s) => syncI18nLanguage(s.settings.language));

/** 当前会话记录 */
export function useActiveConversation(): ConversationRecord | undefined {
  return useApp((s) => (s.activeId ? s.conversations.find((c) => c.id === s.activeId) : undefined));
}

export function useCurrentProject(): ProjectRecord | undefined {
  return useApp((s) => {
    const pid = s.activeId ? s.conversations.find((c) => c.id === s.activeId)?.projectId : s.draftProjectId;
    return pid ? s.projects.find((p) => p.id === pid) : undefined;
  });
}
