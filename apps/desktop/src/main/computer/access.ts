import type { ComputerAccessAnswer, ComputerAccessRequest, ComputerApp } from '@huaye/shared';

interface Pending {
  request: ComputerAccessRequest;
  resolve(allowed: ComputerApp[]): void;
  reject(e: Error): void;
}

/** 与循环里取消时用的错误同名，上层据此当作「被停止」而不是「出错」 */
function cancelled(): Error {
  return Object.assign(new Error('cancelled'), { name: 'AbortError' });
}

/**
 * 电脑操作的授权：哪个会话可以看、可以操作哪些程序（ADR 0005）。
 *
 * 只存在内存里：换会话、重启应用都要重新授权。授权只能由用户在界面上点出来（answer），
 * 这里没有任何「按规则自动同意」的入口，权限模式管不到它。
 */
export class ComputerAccess {
  private readonly granted = new Map<string, Map<string, ComputerApp>>();
  private readonly pending = new Map<string, Pending>();

  /** onChange：某个会话的申请或授权变了，通知界面；onWaiting：停下来等用户时调用，用来发系统通知 */
  constructor(
    private readonly onChange: (conversationId: string) => void = () => undefined,
    private readonly onWaiting?: (conversationId: string, request: ComputerAccessRequest) => void,
  ) {}

  /** 这个会话已经授权的程序 */
  grants(conversationId: string): ComputerApp[] {
    return [...(this.granted.get(conversationId)?.values() ?? [])];
  }

  /** access 写 control 时，只给了查看的不算 */
  isGranted(conversationId: string, appId: string, access: ComputerApp['access'] = 'view'): boolean {
    const app = this.granted.get(conversationId)?.get(appId);
    return !!app && (access === 'view' || app.access === 'control');
  }

  /** 这个会话正在等用户决定的申请 */
  current(conversationId: string): ComputerAccessRequest | null {
    return this.pending.get(conversationId)?.request ?? null;
  }

  /**
   * 提出申请并等用户决定。返回用户同意的程序（一个都没同意是空数组）。
   * 一个会话同一时间只有一张卡；运行被停止时以 AbortError 结束。
   */
  request(conversationId: string, request: ComputerAccessRequest, signal: AbortSignal): Promise<ComputerApp[]> {
    if (this.pending.has(conversationId)) return Promise.reject(new Error('已经有一个授权申请在等用户决定'));
    if (signal.aborted) return Promise.reject(cancelled());
    return new Promise<ComputerApp[]>((resolve, reject) => {
      const done = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.pending.delete(conversationId);
        this.onChange(conversationId);
      };
      const onAbort = (): void => {
        done();
        reject(cancelled());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(conversationId, {
        request,
        resolve: (allowed) => {
          done();
          resolve(allowed);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      this.onChange(conversationId);
      this.onWaiting?.(conversationId, request);
    });
  }

  /** 用户的决定。对不上当前的申请（已经过期、点了两次）返回 false */
  answer(a: ComputerAccessAnswer): boolean {
    const p = this.pending.get(a.conversationId);
    if (!p || p.request.callId !== a.callId) return false;
    // 只能同意卡上列出的程序：界面传来的 ID 不在申请里的一律不算
    const wanted = a.appIds ? new Set(a.appIds) : null;
    const allowed = a.allow ? p.request.apps.filter((app) => !wanted || wanted.has(app.id)) : [];
    if (allowed.length > 0) {
      const set = this.granted.get(a.conversationId) ?? new Map<string, ComputerApp>();
      for (const app of allowed) set.set(app.id, app);
      this.granted.set(a.conversationId, set);
    }
    p.resolve(allowed);
    return true;
  }

  /** 撤回一个程序的授权 */
  revoke(conversationId: string, appId: string): void {
    const set = this.granted.get(conversationId);
    if (!set?.delete(appId)) return;
    if (set.size === 0) this.granted.delete(conversationId);
    this.onChange(conversationId);
  }

  /** 会话删除、总开关关掉时：授权全部作废，等着的申请按拒绝处理 */
  clear(conversationId?: string): void {
    const ids = conversationId ? [conversationId] : [...new Set([...this.granted.keys(), ...this.pending.keys()])];
    for (const id of ids) {
      const had = this.granted.delete(id);
      const p = this.pending.get(id);
      if (p) p.resolve([]);
      else if (had) this.onChange(id);
    }
  }
}
