import { describe, expect, it } from 'vitest';
import { isWakeupTool, LOOP_PROMPT_MAX, LoopStartSchema, parseInterval, parseLoopCommand, WakeupInputSchema } from './loops';

describe('parseInterval', () => {
  it.each([
    ['5m', 300_000],
    ['90s', 90_000],
    ['2h', 7_200_000],
    ['1d', 86_400_000],
    ['1.5h', 5_400_000],
    ['30MIN', 1_800_000],
    ['5分钟', 300_000],
    ['5分', 300_000],
    ['2小时', 7_200_000],
    ['1天', 86_400_000],
    ['每10分钟', 600_000],
    ['45秒', 45_000],
  ])('%s', (token, ms) => expect(parseInterval(token)).toBe(ms));

  it.each(['检查部署', '5', 'm5', '5x', '5 m', '', '5m检查'])('「%s」不是间隔', (token) => expect(parseInterval(token)).toBeNull());
});

describe('parseLoopCommand', () => {
  it('带间隔：固定间隔，后面是要重复的话，中间的空白原样保留', () => {
    expect(parseLoopCommand('  5m 检查部署状态  有问题就说 ')).toEqual({ kind: 'start', intervalMs: 300_000, prompt: '检查部署状态  有问题就说' });
    expect(parseLoopCommand('每2小时 看一下 CI')).toEqual({ kind: 'start', intervalMs: 7_200_000, prompt: '看一下 CI' });
  });

  it('不带间隔：整句都是要重复的话，由 AI 决定间隔', () => {
    expect(parseLoopCommand('检查部署状态')).toEqual({ kind: 'start', intervalMs: null, prompt: '检查部署状态' });
    // 第一个词只是像数字，不是间隔
    expect(parseLoopCommand('5 个文件都检查一遍')).toEqual({ kind: 'start', intervalMs: null, prompt: '5 个文件都检查一遍' });
  });

  it('停止和看状态', () => {
    for (const w of ['stop', 'OFF', '停止', '取消']) expect(parseLoopCommand(w)).toEqual({ kind: 'stop' });
    expect(parseLoopCommand('   ')).toEqual({ kind: 'status' });
    // 后面还有内容就不是停止，而是要重复的话
    expect(parseLoopCommand('停止 之前先保存')).toMatchObject({ kind: 'start', intervalMs: null });
  });

  it('间隔过短、过长、只有间隔没有内容、内容过长时说得出哪里不对', () => {
    expect(parseLoopCommand('30s 检查')).toEqual({ kind: 'error', error: 'too-short' });
    expect(parseLoopCommand('2d 检查')).toEqual({ kind: 'error', error: 'too-long' });
    expect(parseLoopCommand('5m')).toEqual({ kind: 'error', error: 'no-prompt' });
    expect(parseLoopCommand(`5m ${'长'.repeat(LOOP_PROMPT_MAX + 1)}`)).toEqual({ kind: 'error', error: 'prompt-too-long' });
    expect(parseLoopCommand('1m 检查')).toMatchObject({ kind: 'start', intervalMs: 60_000 });
    expect(parseLoopCommand('24h 检查')).toMatchObject({ kind: 'start', intervalMs: 86_400_000 });
  });
});

it('入参校验：间隔超出范围、原因为空都不接受', () => {
  const base = { conversationId: 'c', prompt: '检查' };
  expect(LoopStartSchema.safeParse({ ...base, intervalMs: null }).success).toBe(true);
  expect(LoopStartSchema.safeParse({ ...base, intervalMs: 59_999 }).success).toBe(false);
  expect(LoopStartSchema.safeParse({ ...base, intervalMs: 86_400_001 }).success).toBe(false);
  expect(LoopStartSchema.safeParse({ ...base, prompt: '  ', intervalMs: null }).success).toBe(false);
  expect(WakeupInputSchema.safeParse({ delaySeconds: 300, reason: '等构建' }).success).toBe(true);
  expect(WakeupInputSchema.safeParse({ stop: true, reason: '已经部署好了' }).success).toBe(true);
  expect(WakeupInputSchema.safeParse({ delaySeconds: 300, reason: ' ' }).success).toBe(false);
  expect(WakeupInputSchema.safeParse({ delaySeconds: 0, reason: 'x' }).success).toBe(false);
});

it('CLI 引擎里带前缀的名字也认', () => {
  expect(isWakeupTool('schedule_wakeup')).toBe(true);
  expect(isWakeupTool('mcp__huaye__schedule_wakeup')).toBe(true);
  expect(isWakeupTool('reschedule_wakeup')).toBe(false);
});
