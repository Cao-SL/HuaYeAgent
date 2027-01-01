import type { MenuItemConstructorOptions } from 'electron';
import { effectiveBindings, toAccelerator, type KeybindingOverrides, type KeyCommand } from '@huaye/shared';
import type { mt } from './i18n';

export interface AppMenuOptions {
  mt: typeof mt;
  appName: string;
  /** 打包后不显示重新加载和开发者工具 */
  isPackaged: boolean;
  /** 生成点击回调：把命令转发给用户正看着的窗口 */
  cmd: (command: string) => () => void;
  /** 用户改过的快捷键。菜单的加速键先于页面收到按键，所以必须和页面用同一份 */
  keybindings?: KeybindingOverrides;
}

/**
 * macOS 应用菜单的模板。
 * role 项也要写 label：Electron 给 role 的默认文案是写死的英文，既不跟应用语言也不跟系统语言。
 * role 本身必须保留，系统靠它执行动作、提供默认快捷键，并认出「窗口」「帮助」「服务」这几个特殊菜单。
 */
export function appMenuTemplate({ mt, appName, isPackaged, cmd, keybindings }: AppMenuOptions): MenuItemConstructorOptions[] {
  const bindings = effectiveBindings(keybindings);
  /** 命令现在的快捷键；用户把它关掉了就不给加速键，那个组合才能留给别的命令 */
  const key = (command: KeyCommand): { accelerator?: string } => {
    const combo = bindings[command][0];
    return combo ? { accelerator: toAccelerator(combo).replace('CmdOrCtrl', 'Cmd') } : {};
  };
  const devItems: MenuItemConstructorOptions[] = isPackaged
    ? []
    : [
        { type: 'separator' },
        { role: 'reload', label: mt('menu.reload') },
        { role: 'toggleDevTools', label: mt('menu.devTools') },
      ];
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: mt('menu.about') },
        { type: 'separator' },
        { label: mt('menu.settings'), ...key('settings'), click: cmd('settings') },
        { type: 'separator' },
        { role: 'services', label: mt('menu.services') },
        { type: 'separator' },
        { role: 'hide', label: mt('menu.hide', { name: appName }) },
        { role: 'hideOthers', label: mt('menu.hideOthers') },
        { role: 'unhide', label: mt('menu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: mt('menu.quit', { name: appName }) },
      ],
    },
    {
      label: mt('menu.file'),
      submenu: [
        { label: mt('menu.newChat'), ...key('new'), click: cmd('new') },
        { label: mt('menu.openFolder'), ...key('open-folder'), click: cmd('open-folder') },
        { type: 'separator' },
        // close 角色自带 ⌘W，会抢在页面前面把窗口关掉；⌘W 在这里是「关闭会话」
        { label: mt('menu.closeSession'), ...key('close-session'), click: cmd('close-session') },
        { role: 'close', label: mt('menu.closeWindow'), accelerator: 'Cmd+Shift+W' },
      ],
    },
    {
      // 不用 role: 'editMenu'：它自带的子菜单全是英文，没有办法逐项改文案
      label: mt('menu.edit'),
      submenu: [
        { role: 'undo', label: mt('menu.undo') },
        { role: 'redo', label: mt('menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: mt('menu.cut') },
        { role: 'copy', label: mt('menu.copy') },
        { role: 'paste', label: mt('menu.paste') },
        // editMenu 原来就带这一项；去掉的话 ⌥⇧⌘V 会失效
        { role: 'pasteAndMatchStyle', label: mt('menu.pasteAndMatchStyle') },
        { role: 'delete', label: mt('menu.delete') },
        { role: 'selectAll', label: mt('menu.selectAll') },
        // 下面两个子菜单 editMenu 原来也带，macOS 用户在别的应用里用得到，照样留着
        { type: 'separator' },
        {
          label: mt('menu.substitutions'),
          submenu: [
            { role: 'showSubstitutions', label: mt('menu.showSubstitutions') },
            { type: 'separator' },
            { role: 'toggleSmartQuotes', label: mt('menu.smartQuotes') },
            { role: 'toggleSmartDashes', label: mt('menu.smartDashes') },
            { role: 'toggleTextReplacement', label: mt('menu.textReplacement') },
          ],
        },
        {
          label: mt('menu.speech'),
          submenu: [
            { role: 'startSpeaking', label: mt('menu.startSpeaking') },
            { role: 'stopSpeaking', label: mt('menu.stopSpeaking') },
          ],
        },
      ],
    },
    {
      label: mt('menu.view'),
      submenu: [
        { label: mt('menu.palette'), ...key('palette'), click: cmd('palette') },
        { label: mt('menu.sidebar'), ...key('toggle-sidebar'), click: cmd('toggle-sidebar') },
        { label: mt('menu.panel'), ...key('toggle-panel'), click: cmd('toggle-panel') },
        { type: 'separator' },
        { role: 'resetZoom', label: mt('menu.actualSize') },
        { role: 'zoomIn', label: mt('menu.zoomIn') },
        { role: 'zoomOut', label: mt('menu.zoomOut') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: mt('menu.toggleFullScreen') },
        ...devItems,
      ],
    },
    {
      // 用 window 而不是 windowMenu：前者只登记为系统的窗口菜单，子菜单由这里给出
      role: 'window',
      label: mt('menu.window'),
      submenu: [
        { role: 'minimize', label: mt('menu.minimize') },
        { role: 'zoom', label: mt('menu.zoom') },
        { type: 'separator' },
        { role: 'front', label: mt('menu.bringAllToFront') },
      ],
    },
    {
      role: 'help',
      label: mt('menu.help'),
      submenu: [{ label: mt('menu.shortcuts'), ...key('shortcuts'), click: cmd('shortcuts') }],
    },
  ];
}
