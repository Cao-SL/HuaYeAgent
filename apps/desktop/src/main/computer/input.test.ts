import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerWindow } from './apps';
import { ComputerHelper } from './helper';
import { buildTarget, InputTarget } from './input-target';
import { parseKeyCombo } from './keys';
import { ComputerService, toWindowPoint, type ActOutcome, type InputAction, type WindowShot } from './service';

const SHOTS = process.env.HUAYE_INPUT_SHOTS;

/**
 * 真的发鼠标键盘输入，只发给测试自己编译、自己打开的小窗口。会抢走前台几十秒，所以平时不跑：
 * 设 HUAYE_INPUT_TESTS=1，并且有人在场时才跑。
 */
describe.skipIf(process.platform !== 'win32' || !process.env.HUAYE_INPUT_TESTS)('真实输入', { timeout: 60_000 }, () => {
  const helper = new ComputerHelper();
  const service = new ComputerService(helper);
  let dir = '';
  let exe = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'huaye-input-'));
    exe = buildTarget(dir);
  }, 60_000);
  afterAll(async () => {
    helper.dispose();
    await vi.waitFor(() => rmSync(dir, { recursive: true, force: true }), { timeout: 5000, interval: 200 });
  });

  for (const aware of [false, true]) {
    describe(aware ? '感知缩放的程序' : '不感知缩放的老程序', () => {
      let t: InputTarget;
      let w: ComputerWindow;
      let shot: WindowShot;
      /** 窗体里的设计坐标 → 图上的坐标的倍数，由图里蓝色面板的位置反推太麻烦，直接用客户区宽度 */
      let pad: { x: number; y: number; k: number };

      const look = async (name?: string): Promise<WindowShot> => {
        shot = await service.shot(w);
        if (SHOTS && name) writeFileSync(join(SHOTS, `${aware ? 'aware' : 'unaware'}-${name}.png`), Buffer.from(shot.png, 'base64'));
        return shot;
      };
      const act = (a: InputAction): Promise<ActOutcome> => service.act(w, shot.frame, a);
      /** 窗体客户区里的点（设计时的坐标）→ 一次点击 */
      const at = (x: number, y: number): { dx: number; dy: number } => toWindowPoint(shot, Math.round(pad.x + x * pad.k), Math.round(pad.y + y * pad.k))!;
      const key = async (combo: string, amount = 1): Promise<void> => {
        const k = parseKeyCombo(combo);
        if (!k.ok) throw new Error(combo);
        expect(await act({ kind: 'key', keys: k.keys, amount })).toEqual({ error: null, sent: amount });
      };

      beforeAll(async () => {
        t = new InputTarget(exe, `HuaYe 输入测试 ${process.pid}${aware ? ' A' : ''}`, aware);
        await vi.waitFor(async () => {
          const found = (await service.windows()).find((x) => x.title === t.title);
          expect(found).toBeTruthy();
          w = found!;
        }, { timeout: 30_000, interval: 300 });
        await look('0-start');
        // 客户区在窗口里的位置：左边 1 像素边框，下面 1 像素，其余是标题栏。感知缩放的程序里控件按设计坐标的像素摆
        const client = 560;
        const k = 1;
        pad = { x: Math.round((shot.width - client * k) / 2), y: shot.height - 420 - Math.round((shot.width - client * k) / 2), k };
      }, 60_000);
      afterAll(() => t?.close());
      beforeEach(async () => {
        t.events.length = 0;
        await look();
      });

      it('点击落在图上指的地方；双击、右键', async () => {
        expect(await act({ kind: 'click', ...at(20 + 100, 40 + 50) })).toEqual({ error: null, sent: 1 });
        await vi.waitFor(() => expect(t.of('down')).toHaveLength(1));
        const [button, x, y] = t.of('down')[0]!.split(' ');
        expect(button).toBe('Left');
        expect(Math.abs(Number(x) - 100)).toBeLessThanOrEqual(2);
        expect(Math.abs(Number(y) - 50)).toBeLessThanOrEqual(2);
        await new Promise((r) => setTimeout(r, 700));
        await act({ kind: 'double', ...at(20 + 30, 40 + 30) });
        await vi.waitFor(() => expect(t.of('double')).toHaveLength(1));
        await act({ kind: 'right', ...at(20 + 200, 40 + 90) });
        await vi.waitFor(() => expect(t.of('down').at(-1)).toMatch(/^Right/));
        await key('esc');
      });

      it('输入中文、符号、表情和换行，一个不多一个不少', async () => {
        await act({ kind: 'click', ...at(200, 220) });
        const text = '你好，World! {}[]<>"\\ + ^%~\n第二行\t👍 é\n' + 'abcdefghij'.repeat(8);
        expect(await act({ kind: 'type', text })).toEqual({ error: null, sent: text.length });
        await vi.waitFor(() => expect(t.of('text').at(-1)).toBe(text.replace(/\n/g, '\r\n')));
        t.events.length = 0;
        await key('ctrl+a');
        await key('backspace');
        await vi.waitFor(() => expect(t.of('text').at(-1)).toBe(''));
        expect(t.of('key')).toContain('A, Control');
        await act({ kind: 'type', text: 'ab' });
        await key('left', 2);
        await act({ kind: 'type', text: 'X' });
        await vi.waitFor(() => expect(t.of('text').at(-1)).toBe('Xab'));
      });

      it('滚动', async () => {
        expect(await act({ kind: 'scroll', ...at(200, 340), amount: -3, sideways: false })).toEqual({ error: null, sent: 1 });
        await vi.waitFor(() => expect(Number(t.of('scroll').at(-1))).toBeGreaterThan(0));
        const down = Number(t.of('scroll').at(-1));
        await act({ kind: 'scroll', ...at(200, 340), amount: 2, sideways: false });
        await vi.waitFor(() => expect(Number(t.of('scroll').at(-1))).toBeLessThan(down));
      });

      it('右键菜单和下拉列表在图里看得到，照着图能点中', async () => {
        const plain = { ...(await look()).region };
        await act({ kind: 'right', ...at(20 + 200, 40 + 100) });
        await new Promise((r) => setTimeout(r, 500));
        await look('1-context');
        // 第二项 Beta：在菜单左上角（右键点的位置）往下一行半
        await act({ kind: 'click', ...at(20 + 200 + 40, 40 + 100 + 36) });
        await vi.waitFor(() => expect(t.of('context')).toEqual(['Beta']));

        await look();
        await act({ kind: 'click', ...at(510, 52) });
        await new Promise((r) => setTimeout(r, 500));
        await look('2-combo');
        await act({ kind: 'click', ...at(330, 52 + 50) });
        await vi.waitFor(() => expect(t.of('combo')).toHaveLength(1));
        expect((await look()).region).toEqual(plain);
      });

      it('菜单打开对话框：主窗口不收输入；对话框里能操作', async () => {
        const main = w;
        await act({ kind: 'click', ...at(18, 12) });
        await new Promise((r) => setTimeout(r, 400));
        await look('3-menu');
        await act({ kind: 'click', ...at(50, 36) });
        await vi.waitFor(() => expect(t.of('menu')).toEqual(['open']));
        await vi.waitFor(async () => expect((await service.windows()).some((x) => x.title === `${t.title} dialog`)).toBe(true));
        expect(await act({ kind: 'type', text: 'x' })).toMatchObject({ error: 'disabled', sent: 0 });
        w = (await service.windows()).find((x) => x.title === `${t.title} dialog`)!;
        await look('4-dialog');
        await key('enter');
        await vi.waitFor(() => expect(t.of('dialog')).toEqual(['closed']));
        w = main;
      });

      it('大小变了、点在窗口外、句柄不是这个程序的：不发', async () => {
        const was = shot.frame;
        expect(await service.act(w, { width: was.width + 50, height: was.height }, { kind: 'click', dx: 50, dy: 50 })).toMatchObject({ error: 'resized', sent: 0 });
        expect(await act({ kind: 'click', dx: was.width + 30, dy: 200 })).toMatchObject({ error: 'covered', sent: 0 });
        expect(await service.act({ hwnd: w.hwnd, path: 'C:\\Windows\\notepad.exe' }, was, { kind: 'type', text: 'x' })).toMatchObject({ error: 'changed', sent: 0 });
        expect(t.events).toEqual([]);
      });
    });
  }

  it('输入途中前台被另一个窗口拿走：剩下的不再发，说明发了多少；取消时立刻断掉', async () => {
    const a = new InputTarget(exe, `HuaYe 输入测试甲 ${process.pid}`);
    const b = new InputTarget(exe, `HuaYe 输入测试乙 ${process.pid}`);
    try {
      let wins: ComputerWindow[] = [];
      await vi.waitFor(async () => {
        wins = (await service.windows()).filter((x) => x.title === a.title || x.title === b.title);
        expect(wins).toHaveLength(2);
      }, { timeout: 30_000, interval: 300 });
      const wa = wins.find((x) => x.title === a.title)!;
      const wb = wins.find((x) => x.title === b.title)!;
      const sa = await service.shot(wa);
      const text = 'z'.repeat(2000);
      const focusBox: InputAction = { kind: 'click', dx: Math.round(sa.frame.width / 2), dy: Math.round(sa.frame.height * 0.55) };
      expect(await service.act(wa, sa.frame, focusBox)).toMatchObject({ error: null });
      // 另起一个辅助进程，半路把乙窗口切到前台
      const other = new ComputerHelper();
      const otherService = new ComputerService(other);
      await other.request('ping');
      const typing = service.act(wa, sa.frame, { kind: 'type', text });
      await vi.waitFor(() => expect(a.of('text').length).toBeGreaterThan(20), { timeout: 10_000, interval: 10 });
      const esc = parseKeyCombo('down');
      if (esc.ok) await otherService.act(wb, sa.frame, { kind: 'key', keys: esc.keys, amount: 1 });
      other.dispose();
      const r = await typing;
      expect(r.error).toBe('not-foreground');
      expect(r.sent).toBeGreaterThan(0);
      expect(r.sent).toBeLessThan(text.length);
      await new Promise((res) => setTimeout(res, 300));
      // 切走那一瞬间最多有一小段落到乙窗口
      expect((b.of('text').at(-1) ?? '').length).toBeLessThanOrEqual(16);

      expect(await service.act(wa, sa.frame, focusBox)).toMatchObject({ error: null });
      const before = (a.of('text').at(-1) ?? '').length;
      const ac = new AbortController();
      const p = service.act(wa, sa.frame, { kind: 'type', text }, ac.signal);
      await vi.waitFor(() => expect((a.of('text').at(-1) ?? '').length).toBeGreaterThan(before + 50), { timeout: 10_000, interval: 10 });
      ac.abort();
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
      await new Promise((res) => setTimeout(res, 300));
      const stopped = (a.of('text').at(-1) ?? '').length;
      await new Promise((res) => setTimeout(res, 500));
      expect((a.of('text').at(-1) ?? '').length).toBe(stopped);
      expect(stopped - before).toBeLessThan(text.length);
    } finally {
      a.close();
      b.close();
    }
  });
});
