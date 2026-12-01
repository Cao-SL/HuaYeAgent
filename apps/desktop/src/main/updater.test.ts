import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdater } from 'electron-updater';
import type { UpdateStatus } from '../shared/api';
import { initMainI18n } from './i18n';
import { CHECK_INTERVAL_MS, describeUpdateError, FIRST_CHECK_DELAY_MS, UpdateService } from './updater';

type CheckImpl = (u: FakeUpdater) => Promise<unknown>;

class FakeUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = true;
  feed: unknown = null;
  installed: unknown[] | null = null;
  checks = 0;
  constructor(private readonly impl: CheckImpl) {
    super();
  }
  setFeedURL(opts: unknown): void {
    this.feed = opts;
  }
  checkForUpdates(): Promise<unknown> {
    this.checks++;
    return this.impl(this);
  }
  quitAndInstall(...args: unknown[]): void {
    this.installed = args;
  }
}

function setup(impl: CheckImpl, opts: { enabled?: boolean; feedUrl?: string } = {}) {
  const fake = new FakeUpdater(impl);
  const events: UpdateStatus[] = [];
  const svc = new UpdateService({
    enabled: opts.enabled ?? true,
    feedUrl: opts.feedUrl,
    load: async () => fake as unknown as AppUpdater,
    emit: (s) => events.push(s),
  });
  return { fake, events, svc };
}

const info = (version: string) => ({ version, files: [], path: '', sha512: '', releaseDate: '' });

afterEach(() => {
  vi.useRealTimers();
});

describe('UpdateService', () => {
  it('开发版本处于 disabled，不加载 electron-updater', async () => {
    const load = vi.fn();
    const svc = new UpdateService({ enabled: false, load, emit: () => undefined });
    expect(await svc.check()).toEqual({ state: 'disabled', reason: '开发版本不检查更新' });
    svc.start();
    expect(load).not.toHaveBeenCalled();
  });

  it('禁用原因在读取时按当前语言翻译（启动后切换语言也生效）', async () => {
    let lang: 'zh-CN' | 'en-US' = 'zh-CN';
    initMainI18n(() => lang);
    try {
      const svc = new UpdateService({ enabled: false, load: vi.fn(), emit: () => undefined });
      lang = 'en-US';
      expect(svc.getStatus()).toEqual({ state: 'disabled', reason: 'Development builds don’t check for updates' });
      expect(await svc.check()).toEqual({ state: 'disabled', reason: 'Development builds don’t check for updates' });
    } finally {
      initMainI18n(() => 'zh-CN');
    }
  });

  it('没有新版本时进入 latest，并按配置关闭退出时自动安装', async () => {
    const { fake, svc } = setup(async (u) => {
      u.emit('checking-for-update');
      u.emit('update-not-available', info('0.1.0'));
      return { isUpdateAvailable: false, updateInfo: info('0.1.0') };
    }, { feedUrl: 'http://127.0.0.1:1/feed' });
    const s = await svc.check();
    expect(s.state).toBe('latest');
    expect(fake.autoDownload).toBe(true);
    expect(fake.autoInstallOnAppQuit).toBe(false);
    expect(fake.feed).toEqual({ provider: 'generic', url: 'http://127.0.0.1:1/feed' });
  });

  it('有新版本：下载进度 → 就绪，用户确认后才 quitAndInstall', async () => {
    const { fake, events, svc } = setup(async (u) => {
      u.emit('update-available', info('0.2.0'));
      u.emit('download-progress', { percent: 41.6, bytesPerSecond: 1, total: 100, transferred: 41, delta: 1 });
      u.emit('update-downloaded', info('0.2.0'));
      return { isUpdateAvailable: true, updateInfo: info('0.2.0'), downloadPromise: Promise.resolve([]) };
    });
    await expect(svc.install()).rejects.toThrow('更新尚未下载完成');
    const s = await svc.check();
    expect(s).toEqual({ state: 'ready', version: '0.2.0' });
    expect(events).toContainEqual({ state: 'downloading', version: '0.2.0', percent: 42 });
    expect(fake.installed).toBeNull();

    // 就绪后再检查不会重新下载
    await svc.check();
    expect(fake.checks).toBe(1);

    await svc.install();
    await new Promise((r) => setImmediate(r));
    expect(fake.installed).toEqual([true, true]);
  });

  it('检查失败落到 error 状态而不是抛出，下载失败的 rejection 被吞掉', async () => {
    const { svc } = setup(async (u) => {
      const err = new Error('net::ERR_NAME_NOT_RESOLVED');
      u.emit('error', err);
      throw err;
    });
    expect(await svc.check()).toEqual({ state: 'error', message: '无法连接更新服务器，请检查网络后重试' });

    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const { svc: svc2 } = setup(async (u) => {
      u.emit('update-available', info('0.3.0'));
      u.emit('error', new Error('sha512 checksum mismatch'));
      return { isUpdateAvailable: true, updateInfo: info('0.3.0'), downloadPromise: Promise.reject(new Error('sha512 checksum mismatch')) };
    });
    expect(await svc2.check()).toEqual({ state: 'error', message: '更新包校验失败，请稍后重试' });
    await new Promise((r) => setTimeout(r, 10));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('并发检查只发一次请求；启动后延迟检查并定期复查', async () => {
    vi.useFakeTimers();
    const { fake, svc } = setup(async (u) => {
      u.emit('update-not-available', info('0.1.0'));
      return { isUpdateAvailable: false, updateInfo: info('0.1.0') };
    });
    await Promise.all([svc.check(), svc.check()]);
    expect(fake.checks).toBe(1);

    svc.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(fake.checks).toBe(2);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(fake.checks).toBe(3);
    svc.stop();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(fake.checks).toBe(3);
  });
});

describe('describeUpdateError', () => {
  it('把常见错误翻译成可理解的提示', () => {
    expect(describeUpdateError(new Error("ENOENT: no such file or directory, open 'C:\\x\\resources\\app-update.yml'"))).toBe('此安装包没有配置更新源');
    expect(describeUpdateError(new Error('HttpError: 404 Not Found'))).toBe('更新服务器上没有找到版本信息');
    expect(describeUpdateError('something\nstack')).toBe('something');
  });
});
