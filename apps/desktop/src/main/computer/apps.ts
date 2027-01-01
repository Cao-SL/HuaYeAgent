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
}

/** 一个正在运行、有窗口的程序 */
export interface RunningApp extends ComputerApp {
  /** 按叠放次序从上到下 */
  windows: ComputerWindow[];
}

/** 程序的身份：可执行文件的完整路径，小写。同名但在别处的另一个程序不算同一个 */
export function appId(path: string): string {
  return path.toLowerCase();
}

export function appOf(w: Pick<ComputerWindow, 'path' | 'description'>): ComputerApp {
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
