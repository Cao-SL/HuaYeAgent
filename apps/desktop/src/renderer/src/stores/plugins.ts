import { create } from 'zustand';
import { toast, toastUndo } from '@huaye/ui';
import type { PluginCommand, PluginInfo } from '../../../shared/api';
import { t } from '../i18n/core';
import { api } from '../lib/api';

/** 已装的插件和它们带的斜杠命令。命令输入框一直要用，启动时就读；插件列表只有设置页用，打开时才读 */

interface PluginsStore {
  /** null：还没读到 */
  plugins: PluginInfo[] | null;
  loadFailed: boolean;
  /** 启用的插件带的斜杠命令 */
  commands: PluginCommand[];
  load(): Promise<void>;
  loadCommands(): Promise<void>;
  /** 插件装了、卸了、启停了 */
  refresh(): void;
  setEnabled(name: string, enabled: boolean): Promise<void>;
  /** 卸载并给出「撤销」 */
  uninstall(name: string): Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 每次读取或本地改动加一：在这之前发出的读取可能带着改动前的内容，回来了也不能用 */
let listVersion = 0;
let commandsVersion = 0;

export const usePlugins = create<PluginsStore>((set, get) => {
  const change = (edit: (list: PluginInfo[]) => PluginInfo[]): void => {
    listVersion++;
    const { plugins } = get();
    if (plugins) set({ plugins: edit(plugins) });
  };

  const undo = async (name: string, token: string): Promise<void> => {
    try {
      if (!(await api.plugins.undoUninstall(token))) {
        toast.error(t('plugins.undoFailed', { name }), { description: t('plugins.undoFailed.gone') });
      }
    } catch (e) {
      toast.error(t('plugins.undoFailed', { name }), { description: message(e) });
    }
    await get().load();
  };

  return {
    plugins: null,
    loadFailed: false,
    commands: [],

    async load() {
      const mine = ++listVersion;
      try {
        const plugins = await api.plugins.list();
        if (mine === listVersion) set({ plugins, loadFailed: false });
      } catch {
        // 读过的内容留着：总比换成一片空白有用
        if (mine === listVersion) set({ loadFailed: true });
      }
    },

    async loadCommands() {
      const mine = ++commandsVersion;
      try {
        const commands = await api.plugins.commands();
        if (mine === commandsVersion) set({ commands });
      } catch {
        // 读不到就沿用上一份：插件命令用不了不该影响打字
      }
    },

    refresh() {
      void get().loadCommands();
      // 没打开过插件页就不用读列表
      if (listVersion > 0) void get().load();
    },

    async setEnabled(name, enabled) {
      change((list) => list.map((p) => (p.name === name ? { ...p, enabled } : p)));
      try {
        await api.plugins.setEnabled(name, enabled);
      } catch (e) {
        toast.error(t('common.actionFailed'), { description: message(e) });
      }
      // 失败时也靠它把开关拨回真实的状态
      await get().load();
    },

    async uninstall(name) {
      change((list) => list.filter((p) => p.name !== name));
      try {
        const token = await api.plugins.uninstall(name);
        toastUndo(t('plugins.uninstalled', { name }), () => void undo(name, token));
      } catch (e) {
        toast.error(t('plugins.uninstallFailed'), { description: message(e) });
      }
      await get().load();
    },
  };
});
