import type { AgentEvent, ComputerApp } from '@huaye/shared';

/** 叫停用的全局快捷键，前一个被别的程序占着就换下一个。都不是常用组合，也都不在 AI 能按的键里 */
export const STOP_SHORTCUTS = ['Control+Alt+Escape', 'Control+Alt+F12', 'Control+Alt+Backspace'] as const;

export interface ControlState {
  conversationId: string;
  app: Pick<ComputerApp, 'id' | 'name'>;
  /** 注册上的快捷键；null：都被占用了，只能点「停止」 */
  shortcut: string | null;
}

export interface ComputerControlDeps {
  /** 系统级的快捷键。与 Electron 的 globalShortcut 对应，测试里用替身 */
  shortcuts: { register(accelerator: string, cb: () => void): boolean; unregister(accelerator: string): void };
  /** 停掉这个会话正在进行的运行 */
  stopRun(conversationId: string): void;
  /** 提示条：有人在操作就显示，null 收起 */
  show(state: ControlState | null): void;
  /** 这个会话现在还能不能操作这个程序 */
  allowed(conversationId: string, appId: string): boolean;
}

/**
 * AI 正在操作电脑这件事本身（ADR 0005 §4）：同一时间只有一个会话能操作；
 * 从第一次操作到这一轮结束，屏幕上有提示条、全局快捷键可以叫停。
 * 每一步之间模型要想几秒，期间提示不收：用户看到的应该是「它还没完」。
 */
export class ComputerControl {
  private current: ControlState | null = null;
  private abort = new AbortController();

  constructor(private readonly d: ComputerControlDeps) {}

  state(): ControlState | null {
    return this.current;
  }

  /** 开始（或继续）操作。别的会话正在操作时返回 null；返回的信号在被叫停、授权被撤回时触发 */
  begin(conversationId: string, app: Pick<ComputerApp, 'id' | 'name'>): AbortSignal | null {
    if (this.current && this.current.conversationId !== conversationId) return null;
    if (!this.current) {
      this.abort = new AbortController();
      this.current = { conversationId, app, shortcut: STOP_SHORTCUTS.find((s) => this.d.shortcuts.register(s, () => this.stop())) ?? null };
      this.d.show(this.current);
    } else if (this.current.app.id !== app.id) {
      this.current = { ...this.current, app };
      this.d.show(this.current);
    }
    return this.abort.signal;
  }

  /** 用户叫停：输入立刻断掉，这一轮运行也停下 */
  stop(): void {
    const c = this.current;
    if (!c) return;
    this.d.stopRun(c.conversationId);
    this.release();
  }

  /** 授权有变化：正在操作的那个程序不再允许操作的话，立刻断掉。运行本身不停，让模型知道发生了什么 */
  recheck(conversationId: string): void {
    const c = this.current;
    if (c?.conversationId === conversationId && !this.d.allowed(conversationId, c.app.id)) this.release();
  }

  track(e: AgentEvent & { conversationId: string }): void {
    if (e.type === 'run_end' && e.conversationId === this.current?.conversationId) this.release();
  }

  dispose(): void {
    this.release();
  }

  private release(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    this.abort.abort();
    if (c.shortcut) this.d.shortcuts.unregister(c.shortcut);
    this.d.show(null);
  }
}
