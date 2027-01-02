import { z } from 'zod';
import { groupApps, type ComputerWindow, type RunningApp } from './apps';
import type { ComputerHelper } from './helper';

const WindowSchema = z.object({
  hwnd: z.number().int().positive(),
  pid: z.number().int().positive(),
  path: z.string().min(1).max(1024),
  description: z.string().nullish().transform((v) => v ?? ''),
  title: z.string().max(2000),
  minimized: z.boolean(),
  console: z.boolean().optional(),
});
const ListSchema = z.object({ windows: z.array(WindowSchema).max(2000) });
const ShotSchema = z.object({
  png: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  blank: z.boolean().optional(),
  frameW: z.number().int().positive(),
  frameH: z.number().int().positive(),
  regionX: z.number().int(),
  regionY: z.number().int(),
  regionW: z.number().int().positive(),
  regionH: z.number().int().positive(),
});
const ActSchema = z.object({
  error: z.string().nullish().transform((v) => v || null),
  sent: z.number().int().nonnegative(),
  by: z.number().int().nonnegative().optional(),
});

export interface WindowShot {
  /** PNG 的 base64 */
  png: string;
  width: number;
  height: number;
  /** 截出来是全黑的（有的程序独占显卡画面，截不到） */
  blank: boolean;
  /** 截图时窗口可见边框的大小，屏幕上的物理像素 */
  frame: { width: number; height: number };
  /** 画面对应屏幕上的哪一块，相对窗口左上角：有弹出菜单时会比窗口大 */
  region: { x: number; y: number; width: number; height: number };
}

/** 图里的一个点换成相对窗口左上角的物理像素；不在图里返回 null */
export function toWindowPoint(shot: Pick<WindowShot, 'width' | 'height' | 'region'>, x: number, y: number): { dx: number; dy: number } | null {
  if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) return null;
  // 取那个像素的中心：缩小过的图里一个像素对应屏幕上好几个
  const at = (v: number, size: number, from: number, span: number): number => from + Math.min(span - 1, Math.floor(((v + 0.5) * span) / size));
  return { dx: at(x, shot.width, shot.region.x, shot.region.width), dy: at(y, shot.height, shot.region.y, shot.region.height) };
}

export type InputAction =
  | { kind: 'click' | 'double' | 'right'; dx: number; dy: number }
  | { kind: 'scroll'; dx: number; dy: number; amount: number; sideways: boolean }
  | { kind: 'type'; text: string }
  | { kind: 'key'; keys: number[]; amount: number };

export interface ActOutcome {
  /** 没有发（或没发完）的原因；null 是都发出去了 */
  error: string | null;
  /** 发出去多少：输入文字是字符数，按键是次数 */
  sent: number;
  /** 挡在目标上面的窗口的进程号 */
  by?: number;
}

/** 截图最长边的上限：再大模型也是缩小了看，白占上下文 */
export const SHOT_MAX_SIDE = 1568;

/** 电脑操作在主进程里的入口：列出有窗口的程序、截一个窗口、往里面发输入（ADR 0005）。辅助进程的回应按外部输入校验 */
export class ComputerService {
  constructor(private readonly helper: Pick<ComputerHelper, 'request'>) {}

  async windows(): Promise<ComputerWindow[]> {
    return ListSchema.parse(await this.helper.request('list')).windows;
  }

  /** 正在运行、有窗口的程序 */
  async apps(): Promise<RunningApp[]> {
    return groupApps(await this.windows());
  }

  /**
   * 截一个窗口。path 是调用方认定的所属程序：句柄这时已经属于别的程序的话，辅助进程拒绝（HelperError 'changed'）。
   * 先列窗口、再截图是两步，中间窗口可能关掉、句柄被复用，所以这个检查要和截图在同一个请求里。
   */
  async shot(w: Pick<ComputerWindow, 'hwnd' | 'path'>, maxSide = SHOT_MAX_SIDE): Promise<WindowShot> {
    const r = ShotSchema.parse(await this.helper.request('shot', { hwnd: w.hwnd, path: w.path, maxSide }, 20_000));
    return {
      png: r.png,
      width: r.width,
      height: r.height,
      blank: r.blank ?? false,
      frame: { width: r.frameW, height: r.frameH },
      region: { x: r.regionX, y: r.regionY, width: r.regionW, height: r.regionH },
    };
  }

  /**
   * 往一个窗口发一次输入。核对窗口、切到前台、确认前台、发送都在辅助进程的同一个请求里，中间不回到这边：
   * 隔得越久，确认过的事越可能变。signal 取消时立刻断掉。
   */
  async act(w: Pick<ComputerWindow, 'hwnd' | 'path'>, frame: WindowShot['frame'], action: InputAction, signal?: AbortSignal): Promise<ActOutcome> {
    const args = { hwnd: w.hwnd, path: w.path, frameW: frame.width, frameH: frame.height, ...action };
    const r = ActSchema.parse(await this.helper.request('act', args, 45_000, signal));
    return { error: r.error, sent: r.sent, ...(r.by ? { by: r.by } : {}) };
  }
}
