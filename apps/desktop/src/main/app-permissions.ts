import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 主窗口加载的页面：开发时是本机的开发服务器，构建后是一个 HTML 文件 */
export interface AppPage {
  devUrl?: string;
  file: string;
}

/** Electron 权限请求（request）和检查（check）的 details 里用得到的部分 */
export interface PermissionDetails {
  isMainFrame: boolean;
  requestingUrl?: string;
  securityOrigin?: string;
  /** 请求时给出 */
  mediaTypes?: ReadonlyArray<'video' | 'audio'>;
  /** 检查时给出 */
  mediaType?: 'video' | 'audio' | 'unknown';
}

function isAppUrl(url: string, page: AppPage): boolean {
  try {
    if (page.devUrl) return new URL(url).origin === new URL(page.devUrl).origin;
    // 必须是同一个文件，只看 file:// 不够：主窗口允许跳到别的 file:// 地址（见 window.ts 的 will-navigate）。
    // 还原成路径再比，免得受空格、中文转义方式的影响；副窗口地址里的 # 也会一并去掉
    const norm = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
    return norm(fileURLToPath(url)) === norm(page.file);
  } catch {
    return false;
  }
}

function isAppOrigin(origin: string, page: AppPage): boolean {
  try {
    const u = new URL(origin);
    return page.devUrl ? u.origin === new URL(page.devUrl).origin : u.protocol === 'file:';
  } catch {
    // 沙箱 iframe 的来源不透明，给出的是空串或 null
    return false;
  }
}

/**
 * 应用窗口的权限：麦克风只给应用自己的页面，摄像头一律不给。
 * 回复内可视化、HTML 预览都是沙箱 iframe，里面的脚本来自模型或项目文件，不能让它们录音。
 *
 * 其他权限保持没有设置处理函数时的行为（放行），这里有意不收紧：剪贴板、通知、全屏都靠它，要收紧需逐项核对。
 */
export function allowAppPermission(permission: string, details: PermissionDetails, page: AppPage): boolean {
  // Electron 在没有处理函数时唯独拒绝这一项；跟着放行的话，页面脚本就能用 execCommand('paste') 读剪贴板
  if (permission === 'deprecated-sync-clipboard-read') return false;
  if (permission !== 'media') return true;
  const audioOnly = details.mediaTypes ? details.mediaTypes.length > 0 && details.mediaTypes.every((m) => m === 'audio') : details.mediaType === 'audio';
  if (!audioOnly || !details.isMainFrame || !isAppUrl(details.requestingUrl ?? '', page)) return false;
  // iframe 触发的检查里，requestingUrl 和 isMainFrame 给的是主页面的，只有 securityOrigin 是它自己的
  return details.securityOrigin === undefined || isAppOrigin(details.securityOrigin, page);
}
