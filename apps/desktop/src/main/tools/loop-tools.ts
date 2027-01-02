import { defineTool, textResult, type ToolOutput } from '@huaye/agent-core';
import { SCHEDULE_WAKEUP_TOOL, summaryOf, WAKEUP_MAX_SECONDS, WAKEUP_MIN_SECONDS, WakeupInputSchema, type WakeupInput } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { LoopService, WakeResult } from '../loops';
import type { HostTool, HostToolFactory } from './index';

type WakeError = Extract<WakeResult, { ok: false }>['error'];

const ERRORS: Record<WakeError, string> = {
  none: '这个会话没有进行中的循环。循环只能由用户用 /loop 开启；需要稍后再检查时，告诉用户可以这样做。',
  fixed: '这个循环的间隔是用户定的，下一轮由应用按间隔发起，不用安排。事情已经做完、要结束循环时，传 stop: true。',
  replaced: '用户刚刚换成了新的循环，它的第一轮会自动开始，这一轮不用再安排。',
};

const localTime = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * 循环里由 AI 决定多久后回来，或者结束循环。只改应用自己的计时，不碰项目，所以 kind 是 meta，任何权限模式下都不用批准；
 * 到点发起的那一轮仍受权限模式约束。始终在工具列表里：会话中途增减工具在官方端点上会出错。
 */
export function loopTools(loops: Pick<LoopService, 'wake' | 'finish'>): HostToolFactory {
  return ({ conversationId }) => {
    const run = (i: WakeupInput): ToolOutput => {
      if (i.stop) return loops.finish(conversationId) ? textResult('循环已结束。') : textResult(ERRORS.none, true);
      if (i.delaySeconds === undefined) {
        return textResult(`没有说明多久之后回来。传 delaySeconds（${WAKEUP_MIN_SECONDS} 到 ${WAKEUP_MAX_SECONDS} 秒），或者传 stop: true 结束循环。`, true);
      }
      const r = loops.wake(conversationId, i.delaySeconds, i.reason);
      if (!r.ok) return textResult(ERRORS[r.error], true);
      const clamped = r.clamped ? `间隔只能在 ${WAKEUP_MIN_SECONDS} 到 ${WAKEUP_MAX_SECONDS} 秒之间，${i.delaySeconds} 秒已改为 ${r.seconds} 秒。` : '';
      return textResult(`${clamped}已安排 ${r.seconds} 秒后（${localTime(r.nextAt)}）回来。这一轮可以结束了，简短告诉用户现在的情况。`);
    };
    return [
      defineTool<WakeupInput, ToolServices>({
        name: SCHEDULE_WAKEUP_TOOL,
        title: '安排稍后回来',
        description:
          '只在用户用 /loop 开启了循环时可用。两种用法：传 delaySeconds，说明多少秒之后回来做下一轮（只用于间隔由你决定的循环，在这一轮结束前调用）；' +
          '传 stop: true，结束循环。事情已经做完就结束，不要为了保持循环而安排回来。',
        inputSchema: WakeupInputSchema,
        kind: 'meta',
        // 子代理的一轮不是循环的一轮，它安排的时间没有意义
        mainAgentOnly: true,
        describe: (i) => ({ tool: SCHEDULE_WAKEUP_TOOL, kind: 'meta', ...summaryOf(i.stop ? 'action.stopLoop' : 'action.scheduleWakeup', { reason: i.reason }) }),
        execute: (i) => Promise.resolve(run(i)),
      }) as HostTool,
    ];
  };
}
