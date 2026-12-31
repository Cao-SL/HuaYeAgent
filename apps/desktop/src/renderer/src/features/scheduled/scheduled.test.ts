import { afterEach, describe, expect, it } from 'vitest';
import type { ScheduledTask, TaskSchedule } from '@huaye/shared';
import { setLanguage } from '../../i18n/core';
import { describeReason, describeSchedule, formatNext } from './describe';
import { checkDraft, draftSchedule, modelKey, parseModelKey, toDraft } from './draft';

afterEach(() => setLanguage('zh-CN'));

describe('describeSchedule', () => {
  const all: TaskSchedule[] = [
    { kind: 'daily', hour: 9, minute: 0 },
    { kind: 'weekdays', hour: 18, minute: 30 },
    { kind: 'weekly', day: 1, hour: 9, minute: 0 },
    { kind: 'hourly', minute: 5 },
    { kind: 'manual' },
    { kind: 'cron', expr: '0 9 * * 1' },
  ];
  it('中英文', () => {
    expect(all.map(describeSchedule)).toEqual(['每天 09:00', '工作日 18:30', '每周一 09:00', '每小时的第 05 分', '仅手动', 'cron: 0 9 * * 1']);
    setLanguage('en-US');
    expect(all.map(describeSchedule)).toEqual([
      'Every day at 09:00',
      'Weekdays at 18:30',
      'Every Monday at 09:00',
      'Every hour at :05',
      'Manual only',
      'cron: 0 9 * * 1',
    ]);
  });
});

it('formatNext：今天只显示几点，明天写「明天」，再往后带日期，跨年带年份', () => {
  const now = new Date(2026, 11, 29, 10).getTime();
  expect(formatNext(new Date(2026, 11, 29, 18, 5).getTime(), now)).toBe('18:05');
  expect(formatNext(new Date(2026, 11, 30, 9).getTime(), now)).toBe('明天 09:00');
  expect(formatNext(new Date(2026, 11, 31, 9).getTime(), now)).toBe('12/31 09:00');
  expect(formatNext(new Date(2027, 0, 4, 9).getTime(), now)).toBe('2027/1/4 09:00');
});

it('describeReason：固定代码换成文字，错误信息原样', () => {
  expect(describeReason('previous-running')).toBe('上一次还没跑完');
  expect(describeReason('还没有选择模型')).toBe('还没有选择模型');
  expect(describeReason(undefined)).toBe('');
});

describe('draft', () => {
  const task: ScheduledTask = {
    id: 'a',
    name: '日报',
    prompt: '整理',
    projectId: 'p1',
    providerId: 'prv',
    model: 'org/model:1',
    mode: 'plan',
    schedule: { kind: 'weekly', day: 0, hour: 7, minute: 5 },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };

  it('任务 → 表单 → 提交内容，来回不变', () => {
    expect(checkDraft(toDraft(task), () => true)).toEqual({
      input: { name: '日报', prompt: '整理', projectId: 'p1', providerId: 'prv', model: 'org/model:1', mode: 'plan', schedule: task.schedule },
    });
    for (const schedule of [{ kind: 'hourly', minute: 7 }, { kind: 'manual' }, { kind: 'cron', expr: '0 9 1 * *' }] as TaskSchedule[]) {
      expect(draftSchedule(toDraft({ ...task, schedule }))).toEqual({ schedule });
    }
  });

  it('不选文件夹和模型时不带这几个字段', () => {
    const r = checkDraft({ ...toDraft(), name: ' a ', prompt: ' b ' }, () => false);
    expect(r).toEqual({ input: { name: 'a', prompt: 'b', mode: 'auto', schedule: { kind: 'daily', hour: 9, minute: 0 } } });
    expect(parseModelKey(modelKey({ providerId: 'x' }))).toEqual({});
  });

  it('一次给出全部错误', () => {
    const r = checkDraft({ ...toDraft(), name: ' ', prompt: '', projectId: 'gone', kind: 'cron', expr: '*/5 * * * *' }, () => false);
    expect(r).toEqual({
      errors: {
        name: '填写名称',
        prompt: '填写要做的事',
        project: '原来的文件夹已经移除，重新选一个',
        schedule: '间隔太短，最多每小时运行一次',
      },
    });
  });

  it('时间没填、分钟越界、名称过长', () => {
    expect(draftSchedule({ ...toDraft(), time: '' })).toEqual({ error: '填写时间' });
    for (const minute of ['', '60', '-1', '1.5', 'x']) {
      expect(draftSchedule({ ...toDraft(), kind: 'hourly', minute })).toEqual({ error: '填写 0 到 59 之间的整数' });
    }
    expect(checkDraft({ ...toDraft(), name: 'x'.repeat(81), prompt: 'b' }, () => true)).toEqual({ errors: { name: '名称最多 80 个字' } });
  });
});
