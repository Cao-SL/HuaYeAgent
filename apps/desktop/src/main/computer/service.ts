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
});
const ListSchema = z.object({ windows: z.array(WindowSchema).max(2000) });
const ShotSchema = z.object({
  png: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  blank: z.boolean().optional(),
});

export interface WindowShot {
  /** PNG 的 base64 */
  png: string;
  width: number;
  height: number;
  /** 截出来是全黑的（有的程序独占显卡画面，截不到） */
  blank: boolean;
}

/** 截图最长边的上限：再大模型也是缩小了看，白占上下文 */
export const SHOT_MAX_SIDE = 1568;

/** 电脑操作在主进程里的入口：列出有窗口的程序、截一个窗口（ADR 0005）。辅助进程的回应按外部输入校验 */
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
    return { png: r.png, width: r.width, height: r.height, blank: r.blank ?? false };
  }
}
