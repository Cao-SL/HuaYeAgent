import { z } from 'zod';

export const SCHEDULE_WAKEUP_TOOL = 'schedule_wakeup';

/** CLI 引擎里自有工具的名字带 mcp__huaye__ 前缀 */
export const isWakeupTool = (name: string): boolean => name === SCHEDULE_WAKEUP_TOOL || name.endsWith(`__${SCHEDULE_WAKEUP_TOOL}`);

export const LOOP_MIN_INTERVAL_MS = 60_000;
export const LOOP_MAX_INTERVAL_MS = 24 * 3600_000;
/** AI 自己定间隔时的范围：太短等于连续运行，太长用户会以为循环已经停了 */
export const WAKEUP_MIN_SECONDS = 60;
export const WAKEUP_MAX_SECONDS = 3600;
/** 循环最长运行这么久，到期自动停止：没人看管的循环不该无限花钱 */
export const LOOP_MAX_AGE_MS = 7 * 24 * 3600_000;
export const LOOP_PROMPT_MAX = 4000;
export const WAKEUP_REASON_MAX = 200;

/** 一个会话的循环。只存在主进程的内存里，应用退出就没有了 */
export interface LoopState {
  conversationId: string;
  /** 每一轮替用户发出的那句话 */
  prompt: string;
  /** 固定间隔（毫秒）；null 表示由 AI 每轮决定 */
  intervalMs: number | null;
  startedAt: number;
  /** 已经发起了几轮 */
  rounds: number;
  /** 循环发起的那一轮正在运行 */
  running: boolean;
  /** 下一轮的时间。AI 决定间隔、而这一轮还没说多久后回来时是 null */
  nextAt: number | null;
  /** AI 说明的等待原因（只有 AI 决定间隔时有） */
  reason?: string;
}

/**
 * 循环为什么结束：
 * user 用户停止；finished AI 结束（明确结束，或这一轮没说多久后回来）；cancelled 用户对循环发起的那一轮点了停止生成；
 * error 那一轮出错；expired 到期；removed 会话被删除或归档；replaced 被新开的循环替换。
 */
export type LoopEndReason = 'user' | 'finished' | 'cancelled' | 'error' | 'expired' | 'removed' | 'replaced';

/** loops:changed 事件：state 为 null 表示这个会话的循环结束了，ended 说明原因 */
export interface LoopChange {
  conversationId: string;
  state: LoopState | null;
  ended?: LoopEndReason;
}

export const LoopStartSchema = z.object({
  conversationId: z.string().min(1),
  prompt: z.string().trim().min(1).max(LOOP_PROMPT_MAX),
  intervalMs: z.number().int().min(LOOP_MIN_INTERVAL_MS).max(LOOP_MAX_INTERVAL_MS).nullable(),
  /** 每一轮按开启时的思考设置发送 */
  thinking: z.boolean().optional(),
  thinkingEffort: z.enum(['low', 'medium', 'high']).optional(),
});
export type LoopStartInput = z.infer<typeof LoopStartSchema>;

export const WakeupInputSchema = z.object({
  delaySeconds: z.number().int().positive().optional().describe(`多少秒之后回来，${WAKEUP_MIN_SECONDS} 到 ${WAKEUP_MAX_SECONDS}。按要等的事情实际多久会有变化来定`),
  reason: z.string().trim().min(1, '说明原因').max(WAKEUP_REASON_MAX).describe('一句话：在等什么，或者为什么结束。显示给用户'),
  stop: z.boolean().optional().describe('true 表示结束循环：事情已经做完，或者不需要再检查了'),
});
export type WakeupInput = z.infer<typeof WakeupInputSchema>;

export type LoopCommand =
  | { kind: 'start'; intervalMs: number | null; prompt: string }
  | { kind: 'stop' }
  /** 只输入了 /loop：有循环时等于看状态，没有时提示用法 */
  | { kind: 'status' }
  | { kind: 'error'; error: 'too-short' | 'too-long' | 'no-prompt' | 'prompt-too-long' };

const UNIT_MS: Record<string, number> = {
  s: 1000, sec: 1000, secs: 1000, 秒: 1000,
  m: 60_000, min: 60_000, mins: 60_000, 分: 60_000, 分钟: 60_000,
  h: 3600_000, hr: 3600_000, hrs: 3600_000, 小时: 3600_000,
  d: 86_400_000, 天: 86_400_000,
};
const INTERVAL_RE = new RegExp(`^每?(\\d+(?:\\.\\d+)?)(${Object.keys(UNIT_MS).sort((a, b) => b.length - a.length).join('|')})$`, 'i');
const STOP_WORDS = new Set(['stop', 'off', 'cancel', '停止', '停', '结束', '取消']);

/** 间隔的写法：30m、2h、1d、90s、5分钟、2小时、1天，前面可以带「每」。不是间隔时返回 null */
export function parseInterval(token: string): number | null {
  const m = INTERVAL_RE.exec(token.trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * UNIT_MS[m[2]!.toLowerCase()]!);
}

/** 解析 /loop 后面的内容（不含 /loop 本身） */
export function parseLoopCommand(args: string): LoopCommand {
  const text = args.trim();
  if (!text) return { kind: 'status' };
  if (STOP_WORDS.has(text.toLowerCase())) return { kind: 'stop' };
  const [first = '', ...rest] = text.split(/\s+/);
  const intervalMs = parseInterval(first);
  // 第一个词不是间隔：整句都是要重复的话，由 AI 决定间隔
  const prompt = intervalMs === null ? text : text.slice(first.length).trim();
  if (intervalMs !== null) {
    if (intervalMs < LOOP_MIN_INTERVAL_MS) return { kind: 'error', error: 'too-short' };
    if (intervalMs > LOOP_MAX_INTERVAL_MS) return { kind: 'error', error: 'too-long' };
    if (!rest.length) return { kind: 'error', error: 'no-prompt' };
  }
  if (prompt.length > LOOP_PROMPT_MAX) return { kind: 'error', error: 'prompt-too-long' };
  return { kind: 'start', intervalMs, prompt };
}
