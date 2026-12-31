import { expect, it, vi } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import type { PermissionMode } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { WakeResult } from '../loops';
import { loopTools } from './loop-tools';

const NEXT = new Date(2027, 0, 1, 9, 5, 0).getTime();
const setup = (woken: WakeResult = { ok: true, seconds: 300, clamped: false, nextAt: NEXT }, finished = true) => {
  const wake = vi.fn(() => woken);
  const finish = vi.fn(() => finished);
  const tool = loopTools({ wake, finish })({ conversationId: 'c', projectRoot: null })[0]!;
  /** 与运行时一致：先校验参数再执行 */
  const run = async (input: object) => {
    const r = await tool.execute(tool.inputSchema.parse(input), { runId: 'r1' } as ToolContext<ToolServices>);
    return { isError: !!r.isError, text: r.content.map((b) => (b.type === 'text' ? b.text : '')).join('') };
  };
  return { tool, run, wake, finish };
};

it('任何权限模式下都直接放行；常驻；子代理拿不到；不与同一批的其他调用并发', () => {
  const { tool } = setup();
  expect([tool.name, tool.loading ?? 'eager', !!tool.readOnly, !!tool.mainAgentOnly]).toEqual(['schedule_wakeup', 'eager', false, true]);
  for (const input of [{ delaySeconds: 60, reason: '等部署' }, { stop: true, reason: '部署好了' }]) {
    const action = tool.describe(input, {} as ToolDescribeContext);
    for (const mode of ['ask', 'auto', 'full', 'plan'] satisfies PermissionMode[]) {
      expect(createPermissionChecker().check(action, { mode, projectRoot: null, rules: [] }).verdict).toBe('allow');
    }
  }
});

it('摘要按用法区分，带上原因', () => {
  const { tool } = setup();
  expect(tool.describe({ delaySeconds: 60, reason: '等部署' }, {} as ToolDescribeContext)).toMatchObject({ summary: '安排稍后回来：等部署', summaryRef: { key: 'action.scheduleWakeup' } });
  expect(tool.describe({ stop: true, reason: '部署好了' }, {} as ToolDescribeContext)).toMatchObject({ summary: '结束循环：部署好了', summaryRef: { key: 'action.stopLoop' } });
});

it('安排成功：告诉模型多少秒后、几点回来，这一轮可以结束', async () => {
  const { run, wake } = setup();
  const r = await run({ delaySeconds: 300, reason: ' 等部署 ' });
  expect(wake).toHaveBeenCalledWith('c', 300, '等部署');
  expect(r.isError).toBe(false);
  expect(r.text).toContain('300 秒后（09:05）');
  expect(r.text).toContain('这一轮可以结束了');
  expect(r.text).not.toContain('已改为');
});

it('秒数被改过时说明实际用的值', async () => {
  const r = await setup({ ok: true, seconds: 60, clamped: true, nextAt: NEXT }).run({ delaySeconds: 5, reason: '等' });
  expect(r).toMatchObject({ isError: false, text: expect.stringContaining('5 秒已改为 60 秒') as string });
});

it('结束循环；同时给了秒数时以结束为准', async () => {
  const { run, wake, finish } = setup();
  expect(await run({ stop: true, delaySeconds: 60, reason: '好了' })).toEqual({ isError: false, text: '循环已结束。' });
  expect(finish).toHaveBeenCalledWith('c');
  expect(wake).not.toHaveBeenCalled();
});

it('没有循环、固定间隔、刚被换掉、没给秒数：都报错并说明该怎么做', async () => {
  const noLoop = { isError: true, text: expect.stringContaining('只能由用户用 /loop 开启') as string };
  expect(await setup({ ok: false, error: 'none' }).run({ delaySeconds: 60, reason: '等' })).toEqual(noLoop);
  expect(await setup(undefined, false).run({ stop: true, reason: '好了' })).toEqual(noLoop);
  expect(await setup({ ok: false, error: 'fixed' }).run({ delaySeconds: 60, reason: '等' })).toEqual({ isError: true, text: expect.stringContaining('传 stop: true') as string });
  expect(await setup({ ok: false, error: 'replaced' }).run({ delaySeconds: 60, reason: '等' })).toEqual({ isError: true, text: expect.stringContaining('新的循环') as string });
  const { run, wake } = setup();
  expect(await run({ reason: '等' })).toEqual({ isError: true, text: expect.stringContaining('delaySeconds（60 到 3600 秒）') as string });
  expect(wake).not.toHaveBeenCalled();
});

it('没有原因、秒数不是正整数时在校验阶段报错', () => {
  const { inputSchema } = setup().tool;
  for (const bad of [{ delaySeconds: 60 }, { delaySeconds: 60, reason: '  ' }, { delaySeconds: 0, reason: '等' }, { delaySeconds: 1.5, reason: '等' }]) {
    expect(inputSchema.safeParse(bad).success).toBe(false);
  }
});
