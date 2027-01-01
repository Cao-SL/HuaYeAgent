import { describe, expect, it, vi } from 'vitest';
import { serialQueue, singleFlight } from './single-flight';

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

describe('singleFlight', () => {
  it('跑着的时候来的几次合成一次，并且在这次跑完之后才开始', async () => {
    const runs = [deferred<number>(), deferred<number>()];
    const fn = vi.fn(() => runs[fn.mock.calls.length - 1]!.promise);
    const run = singleFlight(fn);
    const first = run();
    const second = run();
    const third = run();
    expect(fn).toHaveBeenCalledTimes(1);
    runs[0]!.resolve(1);
    expect(await first).toBe(1);
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    runs[1]!.resolve(2);
    expect(await Promise.all([second, third])).toEqual([2, 2]);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('跑完之后再调用会重新跑；失败不影响后面的', async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('断开')).mockResolvedValue('ok');
    const run = singleFlight(fn);
    const failed = run();
    const queued = run();
    await expect(failed).rejects.toThrow('断开');
    expect(await queued).toBe('ok');
    expect(await run()).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('serialQueue', () => {
  it('一个做完才做下一个，失败的不挡住后面', async () => {
    const order: string[] = [];
    const gate = deferred<void>();
    const enqueue = serialQueue();
    const a = enqueue(async () => {
      order.push('a 开始');
      await gate.promise;
      order.push('a 结束');
      throw new Error('a');
    });
    const b = enqueue(async () => {
      order.push('b');
      return 2;
    });
    await vi.waitFor(() => expect(order).toEqual(['a 开始']));
    gate.resolve();
    await expect(a).rejects.toThrow('a');
    expect(await b).toBe(2);
    expect(order).toEqual(['a 开始', 'a 结束', 'b']);
  });
});
