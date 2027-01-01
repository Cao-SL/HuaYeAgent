import { win32 } from 'node:path';
import type { ComputerApp } from '@huaye/shared';

/** 辅助进程列出来的一个窗口 */
export interface ComputerWindow {
  hwnd: number;
  pid: number;
  /** 所属程序的可执行文件完整路径 */
  path: string;
  /** 程序自己的说明（文件属性里的「文件说明」），可能为空 */
  description: string;
  title: string;
  minimized: boolean;
  /** 控制台窗口（命令行）。看窗口类才知道：窗口算在里面跑的程序头上，文件名可能是 python.exe */
  console?: boolean;
}

/** 一个正在运行、有窗口的程序 */
export interface RunningApp extends Omit<ComputerApp, 'access'> {
  /** 按叠放次序从上到下 */
  windows: ComputerWindow[];
}

/** 程序的身份：可执行文件的完整路径，小写。同名但在别处的另一个程序不算同一个 */
export function appId(path: string): string {
  return path.toLowerCase();
}

export function appOf(w: Pick<ComputerWindow, 'path' | 'description'>): Omit<ComputerApp, 'access'> {
  const exe = win32.basename(w.path);
  return { id: appId(w.path), name: w.description.trim() || exe.replace(/\.exe$/i, ''), exe, path: w.path };
}

/** 窗口按程序归到一起；程序的先后按它最靠上的窗口 */
export function groupApps(windows: readonly ComputerWindow[]): RunningApp[] {
  const byId = new Map<string, RunningApp>();
  for (const w of windows) {
    const id = appId(w.path);
    const app = byId.get(id) ?? { ...appOf(w), windows: [] };
    app.windows.push(w);
    byId.set(id, app);
  }
  return [...byId.values()];
}

export type BlockReason = 'self' | 'password' | 'system';

/** 密码管理器：画面里就是密码 */
const PASSWORD_MANAGERS = new Set([
  '1password.exe',
  'bitwarden.exe',
  'dashlane.exe',
  'enpass.exe',
  'keepass.exe',
  'keepassxc.exe',
  'keeper.exe',
  'keeperpasswordmanager.exe',
  'lastpass.exe',
  'nordpass.exe',
  'protonpass.exe',
  'roboform.exe',
]);

/** 系统的登录、提权、凭据、安全中心界面 */
const SYSTEM_SURFACES = new Set([
  'consent.exe',
  'credentialuibroker.exe',
  'lockapp.exe',
  'logonui.exe',
  'sechealthui.exe',
  'securityhealthhost.exe',
  'windows.warp.jitservice.exe',
]);

/**
 * 不能授权的程序（ADR 0005 §2）。selfPath 是本应用的可执行文件：
 * 让 AI 看自己的窗口没有意义，还能借此看到别的会话。
 */
export function blockReason(path: string, selfPath: string): BlockReason | null {
  if (appId(path) === appId(selfPath)) return 'self';
  const exe = win32.basename(path).toLowerCase();
  if (PASSWORD_MANAGERS.has(exe)) return 'password';
  if (SYSTEM_SURFACES.has(exe)) return 'system';
  return null;
}

/** 终端和命令行：在里面输入等于绕过命令审批 */
const TERMINALS = [
  'alacritty.exe', 'bash.exe', 'cmd.exe', 'conemu.exe', 'conemu64.exe', 'conhost.exe', 'git-bash.exe', 'hyper.exe', 'kitty.exe', 'mintty.exe', 'mobaxterm.exe',
  'openconsole.exe', 'powershell.exe', 'powershell_ise.exe', 'putty.exe', 'pwsh.exe', 'securecrt.exe', 'tabby.exe', 'termius.exe', 'warp.exe', 'wezterm-gui.exe',
  'windowsterminal.exe', 'wsl.exe', 'wt.exe', 'xshell.exe',
];
/** 自带终端的代码编辑器：同样能在里面跑命令，改文件也有专门的工具 */
const EDITORS_WITH_TERMINAL = [
  'antigravity.exe', 'clion64.exe', 'code - insiders.exe', 'code.exe', 'cursor.exe', 'datagrip64.exe', 'devenv.exe', 'goland64.exe', 'idea64.exe', 'phpstorm64.exe', 'pycharm64.exe',
  'rider64.exe', 'rubymine64.exe', 'rustrover64.exe', 'studio64.exe', 'trae.exe', 'vscodium.exe', 'webstorm64.exe', 'windsurf.exe', 'zed.exe',
];
/** 系统管理工具。资源管理器的地址栏和「运行」框能直接启动程序，删改文件也不经过文件权限 */
const SYSTEM_TOOLS = ['explorer.exe', 'mmc.exe', 'msconfig.exe', 'perfmon.exe', 'regedit.exe', 'systemsettings.exe', 'taskmgr.exe'];
/** 浏览器：里面有用户登录着的各种账号；看网页有内置浏览器 */
const BROWSERS = [
  '360chrome.exe', '360chromex.exe', '360se.exe', 'arc.exe', 'brave.exe', 'chrome.exe', 'chromium.exe', 'dia.exe', 'firefox.exe', 'iexplore.exe', 'librewolf.exe', 'msedge.exe',
  'opera.exe', 'qqbrowser.exe', 'sogouexplorer.exe', 'thorium.exe', 'tor.exe', 'vivaldi.exe', 'waterfox.exe', 'zen.exe',
];
const VIEW_ONLY = new Set([...TERMINALS, ...EDITORS_WITH_TERMINAL, ...SYSTEM_TOOLS, ...BROWSERS]);

/** 只能看、不能操作的程序（ADR 0005 §2） */
export function isViewOnly(app: Pick<RunningApp, 'path' | 'windows'>): boolean {
  return VIEW_ONLY.has(win32.basename(app.path).toLowerCase()) || app.windows.some((w) => w.console);
}

/** 名字里有没有中日韩文字：这类名字两个字就够具体了，拉丁字母的要三个 */
const HAS_CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/**
 * 模型写的程序名对不对得上这个程序。只看可执行文件名和程序自己的说明，不看窗口标题：
 * 标题是内容（文件名、网页标题），不能让模型靠猜标题来试探正在开着什么。
 */
export function nameMatches(wanted: string, app: Pick<ComputerApp, 'exe' | 'name'>): boolean {
  const want = wanted.trim().toLowerCase().replace(/\.exe$/, '');
  if (!want) return false;
  const exe = app.exe.toLowerCase().replace(/\.exe$/, '');
  const name = app.name.trim().toLowerCase();
  if (want === exe || want === name) return true;
  const specific = (s: string): boolean => s.length >= (HAS_CJK.test(s) ? 2 : 3);
  if (specific(want) && (exe.includes(want) || name.includes(want))) return true;
  // 「Microsoft Excel」对上 excel.exe、「微信电脑版」对上说明是「微信」的程序
  return (specific(exe) && want.includes(exe)) || (specific(name) && want.includes(name));
}

const plain = (s: string): string => s.trim().toLowerCase().replace(/\.exe$/, '');

/**
 * 按名字挑程序。有完全对上的（文件名或说明一字不差）就只要这些：
 * 「powershell」不该因为另一个程序的说明是「PowerShell 7」就把它也带上；否则模型没有办法只指其中一个。
 */
export function pickByName<T extends Pick<ComputerApp, 'exe' | 'name'>>(wanted: string, apps: readonly T[]): T[] {
  const want = plain(wanted);
  const exact = apps.filter((a) => want !== '' && (plain(a.exe) === want || a.name.trim().toLowerCase() === want));
  return exact.length ? exact : apps.filter((a) => nameMatches(wanted, a));
}

export interface AppMatch {
  /** 对上了、可以放到授权卡上的程序 */
  matched: RunningApp[];
  /** 没有可以授权的程序的名字：没对上正在运行的程序，或者对上的都不能授权 */
  unmatched: string[];
  /** 对上了但不能授权的 */
  blocked: Array<{ app: RunningApp; reason: BlockReason }>;
}

export function matchApps(names: readonly string[], running: readonly RunningApp[], selfPath: string): AppMatch {
  const out: AppMatch = { matched: [], unmatched: [], blocked: [] };
  const seen = new Set<string>();
  for (const wanted of names) {
    const hits = pickByName(wanted, running);
    if (hits.every((app) => blockReason(app.path, selfPath))) out.unmatched.push(wanted);
    for (const app of hits) {
      if (seen.has(app.id)) continue;
      seen.add(app.id);
      const reason = blockReason(app.path, selfPath);
      if (reason) out.blocked.push({ app, reason });
      else out.matched.push(app);
    }
  }
  return out;
}
