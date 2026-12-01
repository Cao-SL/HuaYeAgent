import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater';
import type { UpdateStatus } from '../shared/api';
import { mt } from './i18n';

/** 启动后稍等再检查：避开冷启动高峰，也让用户先进入工作状态 */
export const FIRST_CHECK_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UpdateServiceOptions {
  /** 只有安装包（app.isPackaged）才检查；开发版没有 app-update.yml，也不该自我覆盖 */
  enabled: boolean;
  /** 延迟加载 electron-updater，开发模式下完全不触碰它 */
  load: () => Promise<AppUpdater>;
  emit: (status: UpdateStatus) => void;
  /** 运行时覆盖更新源（HUAYE_UPDATE_URL），用于联调本地更新服务器 */
  feedUrl?: string;
}

/**
 * 自动更新：后台检查并下载，下载完成只通知渲染进程，绝不在用户工作中途自行安装。
 * 任何失败（无更新源、断网、404、校验失败）都落到 error 状态，不抛到主进程顶层。
 */
export class UpdateService {
  private status: UpdateStatus;
  private updater: Promise<AppUpdater> | null = null;
  private inflight: Promise<UpdateStatus> | null = null;
  private timers: Array<ReturnType<typeof setTimeout>> = [];

  constructor(private readonly o: UpdateServiceOptions) {
    this.status = o.enabled ? { state: 'idle' } : { state: 'disabled', reason: mt('update.devBuild') };
  }

  getStatus(): UpdateStatus {
    // 禁用原因在读取时才翻译：构造发生在启动时，之后用户可能切换了语言
    return this.status.state === 'disabled' ? { state: 'disabled', reason: mt('update.devBuild') } : this.status;
  }

  start(): void {
    if (!this.o.enabled || this.timers.length) return;
    const first = setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS);
    const every = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    // 定时器不应阻止应用退出
    first.unref?.();
    every.unref?.();
    this.timers.push(first, every);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  check(): Promise<UpdateStatus> {
    if (!this.o.enabled) return Promise.resolve(this.getStatus());
    // 下载中 / 已就绪时再检查会重新触发下载，没有意义
    if (this.status.state === 'downloading' || this.status.state === 'ready') return Promise.resolve(this.status);
    this.inflight ??= this.runCheck().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async install(): Promise<void> {
    if (this.status.state !== 'ready' || !this.updater) throw new Error(mt('update.notDownloaded'));
    const u = await this.updater;
    // 先让 IPC 应答返回渲染进程，再退出；静默安装后自动重新打开应用，等同于「重启并更新」
    setImmediate(() => u.quitAndInstall(true, true));
  }

  private async runCheck(): Promise<UpdateStatus> {
    this.set({ state: 'checking' });
    try {
      const u = await this.getUpdater();
      const result = await u.checkForUpdates();
      // 下载失败会同时触发 error 事件（已处理）和 downloadPromise 拒绝，这里吞掉后者避免未处理的 rejection
      result?.downloadPromise?.catch(() => undefined);
      // 正常情况下事件已推进状态；兜底处理未发出事件的情况（例如 updater 判定自身未激活返回 null）
      if (this.status.state === 'checking') {
        this.set(result?.isUpdateAvailable ? { state: 'downloading', version: result.updateInfo.version, percent: 0 } : { state: 'latest', checkedAt: Date.now() });
      }
    } catch (e) {
      this.set({ state: 'error', message: describeUpdateError(e) });
    }
    return this.status;
  }

  private getUpdater(): Promise<AppUpdater> {
    this.updater ??= this.o.load().then((u) => {
      u.autoDownload = true;
      // 不在退出时偷偷安装：是否、何时更新由用户点「重启并更新」决定
      u.autoInstallOnAppQuit = false;
      // 只发布完整 NSIS 安装包，不用 web installer
      u.disableWebInstaller = true;
      if (this.o.feedUrl) u.setFeedURL({ provider: 'generic', url: this.o.feedUrl });
      u.on('checking-for-update', () => this.set({ state: 'checking' }));
      u.on('update-not-available', () => this.set({ state: 'latest', checkedAt: Date.now() }));
      u.on('update-available', (info: UpdateInfo) => this.set({ state: 'downloading', version: info.version, percent: 0 }));
      u.on('download-progress', (p: ProgressInfo) => {
        const version = this.status.state === 'downloading' ? this.status.version : '';
        this.set({ state: 'downloading', version, percent: clampPercent(p.percent) });
      });
      u.on('update-downloaded', (info: UpdateInfo) => this.set({ state: 'ready', version: info.version }));
      // 必须监听 error：EventEmitter 没有 error 监听器时会直接抛出
      u.on('error', (err: Error) => {
        if (this.status.state !== 'ready') this.set({ state: 'error', message: describeUpdateError(err) });
      });
      return u;
    });
    // 加载失败时允许下次重试
    this.updater.catch(() => {
      this.updater = null;
    });
    return this.updater;
  }

  private set(s: UpdateStatus): void {
    // 主动设置与 electron-updater 事件会报告同一状态（checking、error 各两次），重复的不再推给界面
    if (JSON.stringify(s) === JSON.stringify(this.status)) return;
    this.status = s;
    this.o.emit(s);
  }
}

function clampPercent(p: number): number {
  return Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : 0;
}

/** 把 electron-updater / 网络层的报错翻成用户看得懂、能行动的话 */
export function describeUpdateError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/app-update\.yml/i.test(msg)) return mt('update.noFeed');
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_|ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_|ERR_TIMED_OUT|ERR_PROXY_/i.test(msg)) {
    return mt('update.network');
  }
  if (/\b404\b/.test(msg)) return mt('update.notFound');
  if (/sha512 checksum mismatch/i.test(msg)) return mt('update.checksum');
  if (/not signed|publisherName|signature/i.test(msg)) return mt('update.signature');
  const first = msg.split('\n')[0]?.trim() || mt('update.unknown');
  return first.length > 160 ? `${first.slice(0, 160)}…` : first;
}
