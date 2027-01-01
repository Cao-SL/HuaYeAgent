import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { KeepAwake } from './keep-awake';

type Ev = AgentEvent & { conversationId: string };

function setup(initial: { enabled?: boolean } = {}) {
  const log: string[] = [];
  const state = { enabled: initial.enabled ?? true, waiting: new Set<string>() };
  let next = 0;
  const keep = new KeepAwake({
    blocker: {
      start: () => {
        log.push(`start ${next}`);
        return next++;
      },
      stop: (id) => void log.push(`stop ${id}`),
    },
    enabled: () => state.enabled,
    waitingForUser: (cid) => state.waiting.has(cid),
  });
  const start = (cid: string) => keep.track({ type: 'run_start', runId: `r-${cid}`, conversationId: cid } as Ev);
  const end = (cid: string) => keep.track({ type: 'run_end', runId: `r-${cid}`, conversationId: cid, reason: 'done' } as Ev);
  const ev = (cid: string, type: AgentEvent['type']) => keep.track({ type, runId: `r-${cid}`, conversationId: cid } as Ev);
  return { keep, log, state, start, end, ev };
}

describe('KeepAwake', () => {
  it('任务开始时拦上，结束后放开', () => {
    const t = setup();
    expect(t.keep.active()).toBe(false);
    t.start('a');
    expect(t.keep.active()).toBe(true);
    t.end('a');
    expect(t.keep.active()).toBe(false);
    expect(t.log).toEqual(['start 0', 'stop 0']);
  });

  it('几个任务同时跑只拦一次，最后一个结束才放开；之后再跑重新拦', () => {
    const t = setup();
    t.start('a');
    t.start('b');
    t.end('a');
    expect(t.keep.active()).toBe(true);
    t.end('b');
    t.start('c');
    t.end('c');
    expect(t.log).toEqual(['start 0', 'stop 0', 'start 1', 'stop 1']);
  });

  it('停下来等用户时放开，用户处理后重新拦上', () => {
    const t = setup();
    t.start('a');
    t.state.waiting.add('a');
    t.ev('a', 'approval_request');
    expect(t.keep.active()).toBe(false);
    t.state.waiting.delete('a');
    t.ev('a', 'approval_resolved');
    expect(t.keep.active()).toBe(true);
    // 提问开始等回答没有对应的运行事件，由外面直接调 refresh
    t.state.waiting.add('a');
    t.keep.refresh();
    expect(t.keep.active()).toBe(false);
    t.state.waiting.delete('a');
    t.ev('a', 'tool_result');
    expect(t.keep.active()).toBe(true);
  });

  it('一个在等用户、另一个还在跑：继续拦着', () => {
    const t = setup();
    t.start('a');
    t.start('b');
    t.state.waiting.add('a');
    t.ev('a', 'approval_request');
    expect(t.keep.active()).toBe(true);
    t.end('b');
    expect(t.keep.active()).toBe(false);
  });

  it('等用户的时候任务被停掉：不留着拦', () => {
    const t = setup();
    t.start('a');
    t.state.waiting.add('a');
    t.ev('a', 'approval_request');
    t.state.waiting.delete('a');
    t.end('a');
    expect(t.keep.active()).toBe(false);
    expect(t.log).toEqual(['start 0', 'stop 0']);
  });

  it('设置关着就不拦；运行中打开立即拦上，关掉立即放开', () => {
    const t = setup({ enabled: false });
    t.start('a');
    expect(t.keep.active()).toBe(false);
    t.state.enabled = true;
    t.keep.refresh();
    expect(t.keep.active()).toBe(true);
    t.state.enabled = false;
    t.keep.refresh();
    expect(t.keep.active()).toBe(false);
    expect(t.log).toEqual(['start 0', 'stop 0']);
  });

  it('流式输出的事件不重新判断；重复的开始、结束不会多拦或多放', () => {
    const t = setup();
    t.start('a');
    t.state.enabled = false;
    t.ev('a', 'text_delta');
    expect(t.keep.active()).toBe(true);
    t.state.enabled = true;
    t.start('a');
    t.end('a');
    t.end('a');
    expect(t.log).toEqual(['start 0', 'stop 0']);
  });

  it('退出时放开', () => {
    const t = setup();
    t.start('a');
    t.keep.dispose();
    expect(t.keep.active()).toBe(false);
    expect(t.log).toEqual(['start 0', 'stop 0']);
  });
});
