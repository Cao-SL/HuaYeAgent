/** 提示条窗口（AI 正在操作电脑时始终在最上面的那条）和主进程之间的约定。它不走应用窗口的 IPC：只能收状态、叫停 */
export const CONTROL_BAR_STATE = 'huaye:control-bar-state';
export const CONTROL_BAR_STOP = 'huaye:control-bar-stop';

export interface ControlBarState {
  /** 已经按界面语言写好的文字 */
  text: string;
  stop: string;
  /** 叫停的快捷键，如 ['Ctrl', 'Alt', 'Esc']；没注册上时为空 */
  keys: string[];
  lang: string;
}

export interface ControlBarBridge {
  onState(cb: (state: ControlBarState) => void): void;
  stop(): void;
}
