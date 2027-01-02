import { createContext, useContext } from 'react';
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
import {
  closeSide,
  dropFromSplit,
  splitFields,
  exitSplit,
  focusSide,
  openInSplit,
  restoreSplit,
  selectInSplit,
  splitSides,
  type SplitSide,
  type SplitState,
} from '../lib/split';
import { isRemoteProject } from '../lib/project-place';
import { initialConversationId, isSecondaryWindow } from '../lib/window-scope';

/** 右侧可以同时打开的面板。数组顺序就是从上到下的排列顺序 */
export type PaneId = 'changes' | 'files' | 'deck' | 'browser' | 'details' | 'tasks' | 'side' | 'terminal';
/** 打开面板时可用的名字：多出的两个是旧页签，git 落到改动面板的 Git 视图，media 落到「作品」页 */
export type PanelTab = PaneId | 'git' | 'media';
/** 主区域显示什么：对话、作品（图片 / 视频 / 演示文稿）、已归档的会话 */
export type MainView = 'chat' | 'works' | 'archived' | 'scheduled';
/** 对话显示方式：普通（工具调用合成摘要）、带思考、详细（每一步都展开） */
export type TranscriptMode = 'normal' | 'thinking' | 'verbose';
export const TRANSCRIPT_MODES: readonly TranscriptMode[] = ['normal', 'thinking', 'verbose'];
export type SidebarGroupBy = 'project' | 'status' | 'date' | 'none';
export type SidebarSortBy = 'updated' | 'created' | 'title';
export type SidebarFilter = 'all' | 'running' | 'waiting' | 'unread';

export interface SidebarPrefs {
  groupBy: SidebarGroupBy;
  sortBy: SidebarSortBy;
  filter: SidebarFilter;
  /** 收起的分组（分组 key） */
  collapsed: string[];
}

/** 全部面板；隐藏着保持挂载的面板按这个顺序渲染 */
export const PANE_ORDER: readonly PaneId[] = ['changes', 'files', 'deck', 'browser', 'details', 'tasks', 'side', 'terminal'];
export type SettingsTab = 'general' | 'models' | 'media' | 'permissions' | 'hooks' | 'memory' | 'skills' | 'plugins' | 'mcp' | 'usage' | 'about';

export interface PanelState {
  /** 至少有一个面板打开（等于 panes.length > 0，单独存一份省得到处算） */
  open: boolean;
  panes: PaneId[];
  /** 各面板占的高度比例，没有记录的按 1 */
  weights: Partial<Record<PaneId, number>>;
  /** 最近操作过的面板，Ctrl+\ 关的就是它 */
  focused?: PaneId;
  /** 收成只剩标题条的面板 */
  minimized: PaneId[];
  /** 整列收起前打开的面板，再按 Ctrl+J 时恢复 */
  lastPanes: PaneId[];
  changesView: 'session' | 'git';
  width: number;
  /** 打开的文件（相对项目根） */
  filePath?: string;
  /** 打开文件后要跳到的行。每次请求都是新对象：连点两次同一处，翻走之后也能再跳回来 */
  fileTarget?: { path: string; line: number };
  deckId?: string;
}

interface AppState extends SplitState {
  ready: boolean;
  settings: AppSettings;
  providers: ProviderRecord[];
  models: ModelRecord[];
  projects: ProjectRecord[];
  conversations: ConversationRecord[];
  /** 当前会话；null 表示新对话草稿（欢迎页）。分屏时是有焦点那一侧的会话，规则见 lib/split.ts */
  activeId: string | null;
  /** 分屏时左侧占的宽度比例 */
  splitRatio: number;
  /** 窗口放不下两侧，只显示着有焦点的一侧。由布局测量后写入 */
  splitSingle: boolean;
  /** 草稿所属项目（新对话会建在这个项目下） */
  draftProjectId: string | null;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  sidebar: SidebarPrefs;
  view: MainView;
  transcript: TranscriptMode;
  panel: PanelState;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  /** 「连接远程文件夹」对话框 */
  connectRemoteOpen: boolean;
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
  /** 在右侧并排打开；没有当前会话时等同于 selectConversation */
  openSplit(conversationId: string): void;
  /** 关掉一侧，默认关有焦点的；留下的会话成为当前会话 */
  closeSplit(side?: SplitSide): void;
  focusSplit(side: SplitSide): void;
  setSplitRatio(ratio: number): void;
  setSplitSingle(single: boolean): void;
  /** 当前上下文的项目：会话所属项目或草稿项目 */
  currentProjectId(): string | null;

  toggleSidebar(): void;
  setSidebarWidth(w: number): void;
  setSidebarPrefs(patch: Partial<SidebarPrefs>): void;
  setView(view: MainView): void;
  setTranscript(mode: TranscriptMode): void;
  /** 普通 → 带思考 → 详细 → 普通 */
  cycleTranscript(): TranscriptMode;
  /** line 和 filePath 一起给：打开文件并跳到那一行 */
  openPanel(tab: PanelTab, extra?: Partial<Pick<PanelState, 'filePath' | 'deckId' | 'changesView'>> & { line?: number }): void;
  /** 给了名字就开关那一个面板；不给则收起 / 恢复整列 */
  togglePanel(tab?: PanelTab): void;
  /** 给了名字只关那一个；不给则全部关掉 */
  closePanel(id?: PaneId): void;
  focusPane(id: PaneId): void;
  /** 拖动排序：把面板挪到第 index 个位置 */
  movePane(id: PaneId, index: number): void;
  toggleMinimizePane(id: PaneId): void;
  setPaneWeights(weights: Partial<Record<PaneId, number>>): void;
  setPanelWidth(w: number): void;
  openSettings(tab?: SettingsTab): void;
  closeSettings(): void;
  setCommandOpen(open: boolean): void;
  setShortcutsOpen(open: boolean): void;
  setConnectRemoteOpen(open: boolean): void;
  setSearch(q: string): void;
}

interface UiPersist {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  panelWidth: number;
  /** 分屏时是左侧的会话 */
  activeId: string | null;
  splitId?: string | null;
  splitRatio?: number;
  panes?: PaneId[];
  minimizedPanes?: PaneId[];
  paneWeights?: Partial<Record<PaneId, number>>;
  changesView?: 'session' | 'git';
  sidebar?: Partial<SidebarPrefs>;
  transcript?: TranscriptMode;
}

const DEFAULT_SIDEBAR: SidebarPrefs = { groupBy: 'project', sortBy: 'updated', filter: 'all', collapsed: [] };

const isPane = (v: unknown): v is PaneId => PANE_ORDER.includes(v as PaneId);

function withPanes(p: PanelState, panes: PaneId[]): PanelState {
  const ordered = [...new Set(panes)].filter(isPane);
  return {
    ...p,
    panes: ordered,
    open: ordered.length > 0,
    minimized: p.minimized.filter((id) => ordered.includes(id)),
    focused: p.focused && ordered.includes(p.focused) ? p.focused : ordered[ordered.length - 1],
  };
}

/** 新面板放在哪：终端习惯待在最下面，其他面板插在它上方；用户拖动过的顺序不动 */
function insertPane(panes: PaneId[], id: PaneId): PaneId[] {
  if (panes.includes(id)) return panes;
  const last = panes[panes.length - 1];
  return id !== 'terminal' && last === 'terminal' ? [...panes.slice(0, -1), id, 'terminal'] : [...panes, id];
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let pendingUi: (() => void) | undefined;
function persistUi(s: AppState): void {
  if (isSecondaryWindow) return;
  clearTimeout(persistTimer);
  pendingUi = () => {
    pendingUi = undefined;
    const ui: UiPersist = {
      sidebarCollapsed: s.sidebarCollapsed,
      sidebarWidth: s.sidebarWidth,
      panelWidth: s.panel.width,
      activeId: splitSides(s).main,
      splitId: s.splitId,
      splitRatio: s.splitRatio,
      panes: s.panel.panes,
      minimizedPanes: s.panel.minimized,
      paneWeights: s.panel.weights,
      changesView: s.panel.changesView,
      sidebar: s.sidebar,
      transcript: s.transcript,
    };
    void api.settings.setKv('ui.layout', ui);
  };
  persistTimer = setTimeout(() => pendingUi?.(), 400);
}
// 刚改完布局就关窗口或重新加载时，等不到定时器；离开页面前把最后一次改动存下来
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => pendingUi?.());

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 当前会话变了，草稿项目跟着走：之后新建会话时留在同一个项目里 */
function withProject(s: AppState, next: SplitState): SplitState & Pick<AppState, 'draftProjectId'> {
  const projectId = next.activeId ? s.conversations.find((c) => c.id === next.activeId)?.projectId : undefined;
  return { ...splitFields(next), draftProjectId: projectId ?? s.draftProjectId };
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  providers: [],
  models: [],
  projects: [],
  conversations: [],
  activeId: null,
  mainId: null,
  splitId: null,
  splitFocus: 'main',
  mainSlot: 0,
  splitRatio: 0.5,
  splitSingle: false,
  draftProjectId: null,
  sidebarCollapsed: false,
  sidebarWidth: 248,
  sidebar: DEFAULT_SIDEBAR,
  view: 'chat',
  transcript: 'normal',
  panel: { open: false, panes: [], weights: {}, minimized: [], lastPanes: [], changesView: 'session', width: 440 },
  settingsOpen: false,
  settingsTab: 'general',
  commandOpen: false,
  shortcutsOpen: false,
  connectRemoteOpen: false,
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
    const exists = (id: string): boolean => conversations.some((c) => c.id === id);
    // 副窗口只看它被打开时指定的那个会话，其余布局从简
    const split = isSecondaryWindow ? restoreSplit(exists, initialConversationId) : restoreSplit(exists, ui?.activeId, ui?.splitId);
    set({
      ready: true,
      settings,
      providers,
      models,
      projects,
      conversations,
      ...split,
      splitRatio: ui?.splitRatio ?? 0.5,
      sidebarCollapsed: isSecondaryWindow || (ui?.sidebarCollapsed ?? false),
      sidebarWidth: ui?.sidebarWidth ?? 248,
      sidebar: { ...DEFAULT_SIDEBAR, ...ui?.sidebar },
      transcript: TRANSCRIPT_MODES.includes(ui?.transcript as TranscriptMode) ? (ui?.transcript as TranscriptMode) : 'normal',
      panel: withPanes(
        {
          ...get().panel,
          width: ui?.panelWidth ?? 440,
          weights: ui?.paneWeights ?? {},
          minimized: (ui?.minimizedPanes ?? []).filter(isPane),
          changesView: ui?.changesView === 'git' ? 'git' : 'session',
        },
        isSecondaryWindow ? [] : (ui?.panes ?? []).filter(isPane),
      ),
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
    const before = get().conversations.find((x) => x.id === c.id);
    const list = get().conversations.filter((x) => x.id !== c.id);
    list.push(c);
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    set({ conversations: list });
    // 分屏里的会话刚被归档（可能是在别的窗口里）：关掉那一侧。本来就归档着、打开来看的不算
    if (get().splitId && before && !before.archivedAt && c.archivedAt) {
      set((s) => withProject(s, dropFromSplit(s, c.id)));
      persistUi(get());
    }
  },
  removeConversation(id) {
    set((s) => {
      const next = withProject(s, dropFromSplit(s, id));
      // 理由同 newConversation：草稿不留在独立副本里。这个副本可能随会话一起被清理，留着会在已删掉的文件夹里开新会话
      const parent = s.projects.find((p) => p.id === next.draftProjectId)?.parentId;
      return { ...next, ...(parent ? { draftProjectId: parent } : {}), conversations: s.conversations.filter((c) => c.id !== id) };
    });
    persistUi(get());
  },

  selectConversation(id) {
    set((s) => ({ ...withProject(s, selectInSplit(s, id)), view: 'chat' }));
    persistUi(get());
  },
  openSplit(id) {
    set((s) => ({ ...withProject(s, openInSplit(s, id)), view: 'chat' }));
    persistUi(get());
  },
  closeSplit(side) {
    if (!get().splitId) return;
    set((s) => withProject(s, closeSide(s, side)));
    persistUi(get());
  },
  focusSplit(side) {
    if (get().splitId && get().splitFocus !== side) set((s) => withProject(s, focusSide(s, side)));
  },
  setSplitRatio(ratio) {
    set({ splitRatio: ratio });
    persistUi(get());
  },
  setSplitSingle(single) {
    if (get().splitSingle !== single) set({ splitSingle: single });
  },
  newConversation(projectId) {
    // 在独立副本里开新会话时回到原项目：副本属于那一个会话，新会话要不要副本由输入框下的开关决定
    const pid = projectId === undefined ? get().currentProjectId() : projectId;
    const parent = pid ? get().projects.find((p) => p.id === pid)?.parentId : undefined;
    set((s) => ({ ...exitSplit(s, null), view: 'chat', draftProjectId: parent ?? pid }));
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
  setSidebarPrefs(patch) {
    set({ sidebar: { ...get().sidebar, ...patch } });
    persistUi(get());
  },
  setView(view) {
    // 离开对话就退出分屏，回来时只剩有焦点的那个会话
    set((s) => (view === 'chat' ? { view } : { ...exitSplit(s), view }));
    persistUi(get());
  },
  setTranscript(mode) {
    set({ transcript: mode });
    persistUi(get());
  },
  cycleTranscript() {
    const next = TRANSCRIPT_MODES[(TRANSCRIPT_MODES.indexOf(get().transcript) + 1) % TRANSCRIPT_MODES.length]!;
    get().setTranscript(next);
    return next;
  },
  openPanel(tab, extra) {
    if (tab === 'media') {
      get().setView('works');
      return;
    }
    const id: PaneId = tab === 'git' ? 'changes' : tab;
    const p = get().panel;
    const { line, ...patch } = extra ?? {};
    // 从别的入口打开文件时要清掉上次的目标，否则重新打开同一个文件又会跳过去
    const target = 'filePath' in patch ? { fileTarget: patch.filePath && line ? { path: patch.filePath, line } : undefined } : {};
    const next = withPanes({ ...p, ...patch, ...target, ...(tab === 'git' ? { changesView: 'git' as const } : {}) }, insertPane(p.panes, id));
    // 主动打开一个最小化着的面板，就是想看它
    set({ panel: { ...next, focused: id, minimized: next.minimized.filter((x) => x !== id) } });
    persistUi(get());
  },
  togglePanel(tab) {
    const p = get().panel;
    if (tab === undefined) {
      if (p.open) set({ panel: withPanes({ ...p, lastPanes: p.panes }, []) });
      else set({ panel: withPanes(p, p.lastPanes.length ? p.lastPanes : ['files']) });
      persistUi(get());
      return;
    }
    if (tab === 'media') {
      get().setView(get().view === 'works' ? 'chat' : 'works');
      return;
    }
    const id: PaneId = tab === 'git' ? 'changes' : tab;
    if (p.panes.includes(id)) get().closePanel(id);
    else get().openPanel(tab);
  },
  closePanel(id) {
    const p = get().panel;
    set({ panel: withPanes(id ? p : { ...p, lastPanes: p.panes }, id ? p.panes.filter((x) => x !== id) : []) });
    persistUi(get());
  },
  focusPane(id) {
    const p = get().panel;
    if (p.focused !== id && p.panes.includes(id)) set({ panel: { ...p, focused: id } });
  },
  movePane(id, index) {
    const p = get().panel;
    const rest = p.panes.filter((x) => x !== id);
    if (rest.length === p.panes.length) return;
    rest.splice(clamp(index, 0, rest.length), 0, id);
    set({ panel: withPanes(p, rest) });
    persistUi(get());
  },
  toggleMinimizePane(id) {
    const p = get().panel;
    if (!p.panes.includes(id)) return;
    set({ panel: { ...p, minimized: p.minimized.includes(id) ? p.minimized.filter((x) => x !== id) : [...p.minimized, id] } });
    persistUi(get());
  },
  setPaneWeights(weights) {
    const p = get().panel;
    set({ panel: { ...p, weights: { ...p.weights, ...weights } } });
    persistUi(get());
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
  setConnectRemoteOpen(open) {
    set({ connectRemoteOpen: open });
  },
  setSearch(q) {
    set({ search: q });
  },
}));

// 非 React 代码（toast、格式化函数）用的 t() 读模块级语言，这里保持它与设置同步
syncI18nLanguage(useApp.getState().settings.language);
useApp.subscribe((s) => syncI18nLanguage(s.settings.language));

/**
 * 对话区所属的会话。分屏时左右两个对话区各包一层 Provider，里面的组件拿到的就是自己那一侧的会话；
 * 没有 Provider（单个对话区、面板、侧栏）时用全局的当前会话。
 */
export const ConversationScope = createContext<string | null | undefined>(undefined);

export function useScopedConversationId(): string | null {
  const scoped = useContext(ConversationScope);
  const active = useApp((s) => s.activeId);
  return scoped === undefined ? active : scoped;
}

/** 这个组件所在的对话区有没有焦点。没有分屏时总是有；全局快捷键、命令面板发来的事件只该由有焦点的一侧处理 */
export function useIsFocusedSide(): boolean {
  const id = useScopedConversationId();
  // 两侧的会话一定不同，比会话 id 就够了
  return useApp((s) => s.activeId === id);
}

/** 当前会话记录 */
export function useActiveConversation(): ConversationRecord | undefined {
  const id = useScopedConversationId();
  return useApp((s) => (id ? s.conversations.find((c) => c.id === id) : undefined));
}

/** 发请求之前用它判断：独立副本、项目里的技能等接口在主进程里会对远程项目报「暂不支持」，不要去调 */
export function isRemoteProjectId(projectId: string | null | undefined): boolean {
  return !!projectId && isRemoteProject(useApp.getState().projects.find((p) => p.id === projectId));
}

/** 同上，组件里用 */
export function useIsRemoteProject(projectId: string | undefined): boolean {
  return useApp((s) => isRemoteProject(s.projects.find((p) => p.id === projectId)));
}

export function useCurrentProject(): ProjectRecord | undefined {
  const id = useScopedConversationId();
  return useApp((s) => {
    const pid = id ? s.conversations.find((c) => c.id === id)?.projectId : s.draftProjectId;
    return pid ? s.projects.find((p) => p.id === pid) : undefined;
  });
}
