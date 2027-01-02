import { LOOP_PROMPT_MAX, parseLoopCommand, type LoopState } from '@huaye/shared';
import type { MessageKey, MessageParams } from '../../i18n/core';

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** 间隔：「每 5 分钟」「每 1 小时 30 分」，没有间隔时是「AI 决定间隔」 */
export function formatInterval(t: Translate, intervalMs: number | null): string {
  if (intervalMs === null) return t('loop.auto');
  const total = Math.round(intervalMs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [
    ...(h ? [t('loop.unit.hours', { n: h })] : []),
    ...(m ? [t(h || s ? 'loop.unit.minutes' : 'loop.unit.minutesOnly', { n: m })] : []),
    ...(s ? [t('loop.unit.seconds', { n: s })] : []),
  ];
  return t('loop.every', { time: parts.join(' ') });
}

/** 剩余时间：不到一分钟只写秒，一小时以上不写秒 */
export function formatLeft(t: Translate, ms: number): string {
  // 向上取整，显示 0 的时候才真的到点
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total < 60) return t('loop.unit.seconds', { n: total });
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h) return [t('loop.unit.hours', { n: h }), ...(m ? [t('loop.unit.minutes', { n: m })] : [])].join(' ');
  // 整分时也写「0 秒」，否则数字跳到整分的那一秒文字会忽长忽短
  return `${t('loop.unit.minutes', { n: m })} ${t('loop.unit.seconds', { n: total % 60 })}`;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export type LoopPhase = { kind: 'running' } | { kind: 'scheduled'; at: number; left: number } | { kind: 'waiting' } | { kind: 'starting' };

/** busy：会话正在运行，不管是谁发起的 */
export function loopPhase(loop: Pick<LoopState, 'running' | 'nextAt'>, busy: boolean, now: number): LoopPhase {
  if (loop.running) return { kind: 'running' };
  if (loop.nextAt !== null && loop.nextAt > now) return { kind: 'scheduled', at: loop.nextAt, left: loop.nextAt - now };
  return { kind: busy ? 'waiting' : 'starting' };
}

export type LoopAction =
  | { kind: 'start'; intervalMs: number | null; prompt: string }
  | { kind: 'stop' }
  /** 不能执行，只告诉用户怎么写 */
  | { kind: 'hint'; text: string; detail?: string };

/** `/loop` 后面写的内容对应做什么 */
export function loopAction(t: Translate, arg: string, state: { active: boolean; attachments: boolean }): LoopAction {
  const cmd = parseLoopCommand(arg);
  switch (cmd.kind) {
    case 'start':
      return state.attachments ? { kind: 'hint', text: t('loop.cmd.attachments') } : cmd;
    case 'stop':
      return state.active ? cmd : { kind: 'hint', text: t('loop.cmd.none') };
    case 'status':
      return state.active
        ? { kind: 'hint', text: t('loop.cmd.active'), detail: t('loop.cmd.active.help') }
        : { kind: 'hint', text: t('loop.cmd.usage'), detail: t('loop.cmd.usage.example') };
    case 'error':
      return { kind: 'hint', text: t(`loop.error.${cmd.error}`, { max: LOOP_PROMPT_MAX }) };
  }
}
