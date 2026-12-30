import { create } from 'zustand';
import { toast } from '@huaye/ui';
import { CLI_CHANGELOG_URL, type CliInfo, type CliUpdateState } from '../../../shared/api';
import { t, type MessageKey } from '../i18n/core';
import { api, onEvent } from '../lib/api';
import { useApp } from './app';

/** 本机的 Claude CLI：版本、最新版本、更新进展。设置的两页和命令面板共用一份 */

interface CliStore {
  /** null：还没读到 */
  info: CliInfo | null;
  loadFailed: boolean;
  /** 用户点的检查正在进行。打开页面时的自动检查不算，免得按钮自己转起来 */
  checking: boolean;
  updating: boolean;
  /** 用户刚手动检查过：只有这时才说「已是最新」，平时不占地方 */
  justChecked: boolean;
  load(refresh?: boolean): Promise<CliInfo>;
  checkLatest(force?: boolean): Promise<CliInfo>;
  update(): Promise<CliInfo>;
}

let updateInFlight: Promise<CliInfo> | null = null;

export const useCli = create<CliStore>((set) => ({
  info: null,
  loadFailed: false,
  checking: false,
  updating: false,
  justChecked: false,

  async load(refresh) {
    try {
      const info = await api.cli.info(refresh);
      set({ info, loadFailed: false });
      return info;
    } catch (e) {
      set({ loadFailed: true });
      throw e;
    }
  },

  async checkLatest(force) {
    const info = await api.cli.checkLatest(force);
    set({ info, loadFailed: false });
    return info;
  },

  update() {
    if (updateInFlight) return updateInFlight;
    set({ updating: true });
    updateInFlight = api.cli
      .update()
      .then((info) => {
        set({ info });
        return info;
      })
      .finally(() => {
        updateInFlight = null;
        set({ updating: false });
      });
    return updateInFlight;
  },
}));

// 别的窗口发起的更新、会话开始或结束带来的忙闲变化，也要反映到这个窗口
onEvent('cli:changed', (info) => useCli.setState({ info, loadFailed: false }));

/* ---------- 从 CliInfo 推出界面状态 ---------- */

/** 找到了能识别版本的 CLI（可用或版本过低） */
export function cliFound(info: CliInfo): boolean {
  return info.state === 'ok' || info.state === 'too_old';
}

function parseVersion(v: string | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** 查到的最新版本比本机高。任何一边的版本号认不出来都不算，宁可不提示也不误报 */
export function updateAvailable(info: CliInfo): boolean {
  if (info.latest.state !== 'ok') return false;
  const latest = parseVersion(info.latest.version);
  const local = parseVersion(info.version);
  if (!latest || !local) return false;
  for (const i of [0, 1, 2] as const) {
    if (latest[i] !== local[i]) return latest[i] > local[i];
  }
  return false;
}

/** 能不能由应用来更新。Homebrew / WinGet 装的要用它们自己的命令 */
export function canUpdateInApp(info: CliInfo): boolean {
  return cliFound(info) && info.installMethod !== 'homebrew' && info.installMethod !== 'winget';
}

/** 现在不能更新的原因；null 表示没有障碍 */
export function updateBlockedReason(info: CliInfo): MessageKey | null {
  if (info.installMethod === 'homebrew') return 'cli.blocked.homebrew';
  if (info.installMethod === 'winget') return 'cli.blocked.winget';
  if (info.update.state === 'running') return 'cli.update.running';
  return info.busy ? 'cli.blocked.busy' : null;
}

/* ---------- 用户发起的操作（带提示） ---------- */

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function openCliChangelog(): void {
  api.system.openExternal(CLI_CHANGELOG_URL).catch((e: unknown) => toast.error(t('common.actionFailed'), { description: message(e) }));
}

async function checking(run: () => Promise<void>): Promise<void> {
  const { checking: busy, updating, info } = useCli.getState();
  // 更新中途可执行文件正在被替换，这时去检测会误报「无法运行」
  if (busy || updating || info?.update.state === 'running') return;
  useCli.setState({ checking: true, justChecked: false });
  try {
    await run();
  } finally {
    useCli.setState({ checking: false });
  }
}

/** 「检查更新」：先重新检测本机版本再查最新，用户在终端里自己更新过也能得到对的结果 */
export function checkCliUpdates(): Promise<void> {
  return checking(async () => {
    try {
      if (!cliFound(await useCli.getState().load(true))) {
        // 从命令面板进来时，模型服务页上可能没有 CLI 那一行，不说一声就像什么都没发生
        toast(t('cli.check.notFound'));
        return;
      }
    } catch (e) {
      toast.error(t('cli.load.failed'), { description: message(e) });
      return;
    }
    try {
      const { latest } = await useCli.getState().checkLatest(true);
      if (latest.state === 'error') toast.error(t('cli.check.failed'), { description: latest.message });
      else if (latest.state === 'ok') useCli.setState({ justChecked: true });
    } catch (e) {
      toast.error(t('cli.check.failed'), { description: message(e) });
    }
  });
}

/** 「重新检测」：没装好时用。装好之后顺带查一次最新，查不到不提示，因为用户问的不是这个 */
export function recheckCli(): Promise<void> {
  return checking(async () => {
    try {
      if (!cliFound(await useCli.getState().load(true))) return;
    } catch (e) {
      toast.error(t('cli.load.failed'), { description: message(e) });
      return;
    }
    await useCli.getState().checkLatest().catch(() => undefined);
  });
}

const finishedAt = (u: CliUpdateState | undefined): number | undefined => (u?.state === 'done' || u?.state === 'failed' ? u.finishedAt : undefined);

/** 「更新」。放在组件外：用户关掉设置后更新仍在进行，结束时照样要告诉他结果 */
export async function startCliUpdate(): Promise<void> {
  const { updating, info: before, update } = useCli.getState();
  if (updating) return;
  let info: CliInfo;
  try {
    info = await update();
  } catch (e) {
    toast.error(t('cli.update.failed'), { description: message(e) });
    return;
  }
  const result = info.update;
  // 主进程没有执行（刚好有会话开始运行，或别的窗口已经在更新）时返回的是上一次的结果，不能当成这次的
  if (finishedAt(result) === finishedAt(before?.update)) {
    if (info.busy) toast(t('cli.blocked.busy'));
    return;
  }
  if (result.state === 'done') {
    if (!result.changed) {
      // 最新版本号来自 npm，CLI 自己的发布通道可能慢一步。这时页面仍写着「可更新」，不能说已是最新
      if (updateAvailable(info) && info.latest.state === 'ok') {
        toast(t('cli.update.notInstalled', { version: info.version ?? '' }), {
          description: t('cli.update.notInstalled.desc', { latest: info.latest.version }),
        });
      } else toast.success(t('cli.update.noChange'));
      return;
    }
    const version = result.to ?? info.version;
    toast.success(version ? t('cli.update.done', { version }) : t('cli.update.doneNoVersion'), {
      action: { label: t('cli.changelog'), onClick: openCliChangelog },
    });
    return;
  }
  // 失败的详情写在模型服务页里；用户已经离开那一页时，给一个回去看的入口
  const { settingsOpen, settingsTab, openSettings } = useApp.getState();
  if (result.state === 'failed' && !(settingsOpen && settingsTab === 'models')) {
    toast.error(t('cli.update.failed'), {
      description: result.message,
      action: { label: t('cli.update.view'), onClick: () => openSettings('models') },
    });
  }
}
