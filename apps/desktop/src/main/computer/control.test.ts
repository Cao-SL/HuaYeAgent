import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerControl, STOP_SHORTCUTS, type ControlState } from './control';

const excel = { id: 'c:\\excel.exe', name: 'Excel' };
const note = { id: 'c:\\notepad.exe', name: '记事本' };

describe('ComputerControl', () => {
  let taken: Set<string>;
  let registered: Map<string, () => void>;
  let shown: Array<ControlState | null>;
  let stopRun: ReturnType<typeof vi.fn<(cid: string) => void>>;
  let allowed: boolean;
  let c: ComputerControl;

  beforeEach(() => {
    taken = new Set();
    registered = new Map();
    shown = [];
    stopRun = vi.fn();
    allowed = true;
    c = new ComputerControl({
      shortcuts: { register: (k, cb) => !taken.has(k) && !!registered.set(k, cb), unregister: (k) => void registered.delete(k) },
      stopRun,
      show: (s) => shown.push(s),
      allowed: () => allowed,
    });
  });

  it('第一次操作才显示提示、注册快捷键；同一轮接着操作不重复；换了程序更新提示', () => {
    expect(registered.size).toBe(0);
    c.begin('c1', excel);
    c.begin('c1', excel);
    expect(shown).toEqual([{ conversationId: 'c1', app: excel, shortcut: STOP_SHORTCUTS[0] }]);
    c.begin('c1', note);
    expect(shown.at(-1)).toMatchObject({ app: note });
    expect([...registered.keys()]).toEqual([STOP_SHORTCUTS[0]]);
  });

  it('这一轮结束：收起提示、放掉快捷键；别的会话结束不影响', () => {
    c.begin('c1', excel);
    c.track({ type: 'run_end', runId: 'r', conversationId: 'c2', reason: 'done', steps: 1 });
    expect(c.state()).not.toBeNull();
    c.track({ type: 'run_end', runId: 'r', conversationId: 'c1', reason: 'done', steps: 1 });
    expect(c.state()).toBeNull();
    expect(shown.at(-1)).toBeNull();
    expect(registered.size).toBe(0);
  });

  it('按快捷键叫停：停掉那个会话的运行，正在进行的输入收到取消', () => {
    const signal = c.begin('c1', excel)!;
    registered.get(STOP_SHORTCUTS[0])!();
    expect(stopRun).toHaveBeenCalledExactlyOnceWith('c1');
    expect(signal.aborted).toBe(true);
    expect(registered.size).toBe(0);
    // 下一次重新开始，信号是新的
    expect(c.begin('c1', excel)!.aborted).toBe(false);
  });

  it('快捷键被占用：换备选；都被占用就没有，仍然能操作', () => {
    taken.add(STOP_SHORTCUTS[0]);
    c.begin('c1', excel);
    expect(c.state()!.shortcut).toBe(STOP_SHORTCUTS[1]);
    c.dispose();
    for (const k of STOP_SHORTCUTS) taken.add(k);
    c.begin('c1', excel);
    expect(c.state()!.shortcut).toBeNull();
  });

  it('同一时间只有一个会话', () => {
    c.begin('c1', excel);
    expect(c.begin('c2', excel)).toBeNull();
  });

  it('授权被撤回：断掉，但不停整轮运行', () => {
    const signal = c.begin('c1', excel)!;
    c.recheck('c1');
    expect(signal.aborted).toBe(false);
    allowed = false;
    c.recheck('c2');
    expect(signal.aborted).toBe(false);
    c.recheck('c1');
    expect(signal.aborted).toBe(true);
    expect(stopRun).not.toHaveBeenCalled();
  });
});
