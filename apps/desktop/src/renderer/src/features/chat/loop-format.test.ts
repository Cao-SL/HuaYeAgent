import { describe, expect, it } from 'vitest';
import { translate, type MessageKey, type MessageParams } from '../../i18n/core';
import { formatInterval, formatLeft, loopAction, loopPhase } from './loop-format';

const zh = (key: MessageKey, params?: MessageParams): string => translate('zh-CN', key, params);
const en = (key: MessageKey, params?: MessageParams): string => translate('en-US', key, params);
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('间隔', () => {
  it.each([
    [5 * MIN, '每 5 分钟', 'Every 5 min'],
    [90_000, '每 1 分 30 秒', 'Every 1 min 30 s'],
    [2 * HOUR, '每 2 小时', 'Every 2 h'],
    [1.5 * HOUR, '每 1 小时 30 分', 'Every 1 h 30 min'],
    [24 * HOUR, '每 24 小时', 'Every 24 h'],
    [null, 'AI 决定间隔', 'AI sets the interval'],
  ])('%s', (ms, a, b) => {
    expect(formatInterval(zh, ms)).toBe(a);
    expect(formatInterval(en, ms)).toBe(b);
  });
});

describe('倒计时', () => {
  it.each([
    [500, '1 秒', '1 s'],
    [59_000, '59 秒', '59 s'],
    [59_400, '1 分 0 秒', '1 min 0 s'],
    [151_000, '2 分 31 秒', '2 min 31 s'],
    [65 * MIN + 20_000, '1 小时 5 分', '1 h 5 min'],
    [2 * HOUR, '2 小时', '2 h'],
    [-5, '0 秒', '0 s'],
  ])('%s', (ms, a, b) => {
    expect(formatLeft(zh, ms)).toBe(a);
    expect(formatLeft(en, ms)).toBe(b);
  });
});

describe('循环现在在做什么', () => {
  it('运行中 / 等时间 / 到点了等会话空下来 / 马上开始', () => {
    expect(loopPhase({ running: true, nextAt: 50 }, true, 100)).toEqual({ kind: 'running' });
    expect(loopPhase({ running: false, nextAt: 150 }, true, 100)).toEqual({ kind: 'scheduled', at: 150, left: 50 });
    expect(loopPhase({ running: false, nextAt: 100 }, true, 100)).toEqual({ kind: 'waiting' });
    expect(loopPhase({ running: false, nextAt: null }, true, 100)).toEqual({ kind: 'waiting' });
    expect(loopPhase({ running: false, nextAt: 100 }, false, 100)).toEqual({ kind: 'starting' });
  });
});

describe('/loop 后面写的内容', () => {
  const act = (arg: string, active = false, attachments = false) => loopAction(zh, arg, { active, attachments });

  it('开始和停止', () => {
    expect(act('5m 检查部署')).toEqual({ kind: 'start', intervalMs: 5 * MIN, prompt: '检查部署' });
    expect(act('检查部署')).toEqual({ kind: 'start', intervalMs: null, prompt: '检查部署' });
    expect(act('stop', true)).toEqual({ kind: 'stop' });
  });

  it('不能执行的都说明原因', () => {
    expect(act('stop')).toEqual({ kind: 'hint', text: '这个会话没有循环' });
    expect(act('')).toMatchObject({ kind: 'hint', text: '输入要重复的话' });
    expect(act('', true)).toMatchObject({ kind: 'hint', text: '正在循环' });
    expect(act('30s 检查')).toEqual({ kind: 'hint', text: '间隔最短 1 分钟' });
    expect(act('2d 检查')).toEqual({ kind: 'hint', text: '间隔最长 24 小时' });
    expect(act('5m')).toEqual({ kind: 'hint', text: '间隔后面写上要重复的话' });
    expect(act('长'.repeat(4001))).toEqual({ kind: 'hint', text: '内容太长，最多 4000 字' });
    expect(act('5m 看图', false, true)).toEqual({ kind: 'hint', text: '循环不能带附件，先移除附件' });
  });
});
