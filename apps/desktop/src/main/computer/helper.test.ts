import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { groupApps } from './apps';
import { asciiJson, ComputerHelper, HelperError, type HelperProcess } from './helper';
import { HELPER_BOOTSTRAP, HELPER_SCRIPT } from './helper-script';
import { ComputerService, toWindowPoint } from './service';

describe('辅助脚本的文字', () => {
  it('不含要在模板串里转义的字符；引导命令是固定的一句', () => {
    // 反引号和反斜杠一旦漏了转义，PowerShell 收到的就不是写的那样
    expect(HELPER_SCRIPT).not.toMatch(/[`\\]/);
    // here-string 的结束标记必须顶格
    expect(HELPER_SCRIPT).toMatch(/\n'@\n/);
    expect(HELPER_BOOTSTRAP).not.toMatch(/["`\\]/);
  });

  it('请求只用 ASCII', () => {
    expect(asciiJson({ op: 'shot', path: 'C:\\程序\\记事本.exe' })).toBe('{"op":"shot","path":"C:\\\\\\u7a0b\\u5e8f\\\\\\u8bb0\\u4e8b\\u672c.exe"}');
    expect(JSON.parse(asciiJson({ t: '你好 ✓' }))).toEqual({ t: '你好 ✓' });
  });
});

describe('图上的点换成窗口里的点', () => {
  it('缩小过的图取像素的中心；超出图的返回 null', () => {
    const shot = { width: 800, height: 600, region: { x: 0, y: 0, width: 1600, height: 1200 } };
    expect(toWindowPoint(shot, 0, 0)).toEqual({ dx: 1, dy: 1 });
    expect(toWindowPoint(shot, 799, 599)).toEqual({ dx: 1599, dy: 1199 });
    for (const [x, y] of [[-1, 0], [0, -1], [800, 0], [0, 600]] as const) expect(toWindowPoint(shot, x, y)).toBeNull();
  });
  it('弹出菜单伸到窗口外面时，画面的左上角不是窗口的左上角', () => {
    const shot = { width: 500, height: 400, region: { x: -100, y: 20, width: 500, height: 400 } };
    expect(toWindowPoint(shot, 10, 10)).toEqual({ dx: -90, dy: 30 });
  });
  it('不感知缩放的程序：图比屏幕上小', () => {
    const shot = { width: 400, height: 200, region: { x: 0, y: 0, width: 600, height: 300 } };
    expect(toWindowPoint(shot, 200, 100)).toEqual({ dx: 300, dy: 150 });
  });
});

/** 假的辅助进程：记下写进来的行，能按需回应 */
function fakeProcess() {
  const stdout = new EventEmitter();
  const events = new EventEmitter();
  const stdin = new EventEmitter();
  const lines: string[] = [];
  let killed = false;
  const proc: HelperProcess = {
    stdin: { write: (d: string) => lines.push(d.trimEnd()), end: () => undefined, on: (e, cb) => stdin.on(e, cb) },
    stdout: { on: (e, cb) => stdout.on(e, cb) },
    on: (e, cb) => events.on(e, cb),
    kill: () => (killed = true),
  };
  const say = (o: unknown): void => void stdout.emit('data', Buffer.from(`${JSON.stringify(o)}\n`, 'utf8'));
  // 请求先排队，进程在之后的微任务里才启动：等脚本那一行写进来，再让它说话
  const started = async (): Promise<void> => {
    for (let i = 0; i < 20 && lines.length === 0; i++) await Promise.resolve();
    expect(lines).toHaveLength(1);
  };
  return { proc, lines, say, started, raw: (b: Buffer) => stdout.emit('data', b), exit: () => events.emit('exit'), killed: () => killed };
}

describe('ComputerHelper（假的辅助进程）', () => {
  afterEach(() => void vi.useRealTimers());

  it('第一行送脚本，等它说准备好了再发请求；回应按 id 对上', async () => {
    const f = fakeProcess();
    const spawned = vi.fn(() => f.proc);
    const h = new ComputerHelper({ spawn: spawned });
    const p = h.request('list');
    await f.started();
    expect(Buffer.from(f.lines[0]!, 'base64').toString('utf8')).toBe(HELPER_SCRIPT);
    f.say({ ready: true });
    await vi.waitFor(() => expect(f.lines).toHaveLength(2));
    expect(JSON.parse(f.lines[1]!)).toEqual({ id: 1, op: 'list' });
    f.say({ id: 99, ok: true, windows: ['不是这一个'] });
    f.say({ id: 1, ok: true, windows: [] });
    expect(await p).toMatchObject({ ok: true, windows: [] });
    // 同一个进程接着用
    const q = h.request('ping');
    await vi.waitFor(() => expect(f.lines).toHaveLength(3));
    f.say({ id: 2, ok: true });
    await q;
    expect(spawned).toHaveBeenCalledTimes(1);
    h.dispose();
    expect(f.killed()).toBe(true);
  });

  it('回应被切成几段、中文被切在字节中间也能拼回来', async () => {
    const f = fakeProcess();
    const h = new ComputerHelper({ spawn: () => f.proc });
    const p = h.request('list');
    await f.started();
    f.say({ ready: true });
    await vi.waitFor(() => expect(f.lines).toHaveLength(2));
    const bytes = Buffer.from(`${JSON.stringify({ id: 1, ok: true, title: '记事本 ✓' })}\n`, 'utf8');
    const cut = bytes.indexOf(Buffer.from('事', 'utf8')) + 1;
    f.raw(bytes.subarray(0, cut));
    f.raw(bytes.subarray(cut));
    expect(await p).toMatchObject({ title: '记事本 ✓' });
    h.dispose();
  });

  it('辅助进程说不行：抛带代码的错误', async () => {
    const f = fakeProcess();
    const h = new ComputerHelper({ spawn: () => f.proc });
    const p = h.request('shot', { hwnd: 1 });
    await f.started();
    f.say({ ready: true });
    await vi.waitFor(() => expect(f.lines).toHaveLength(2));
    f.say({ id: 1, ok: false, error: 'minimized' });
    await expect(p).rejects.toMatchObject({ name: 'HelperError', code: 'minimized' });
    h.dispose();
  });

  it('启动失败（编译不过、被策略拦下）：报出来；下一次请求重新启动', async () => {
    const first = fakeProcess();
    const second = fakeProcess();
    const procs = [first, second];
    const h = new ComputerHelper({ spawn: () => procs.shift()!.proc });
    const p = h.request('list');
    await first.started();
    first.say({ ready: false, error: 'Add-Type failed' });
    await expect(p).rejects.toMatchObject({ code: 'start-failed' });
    expect(first.killed()).toBe(true);
    const q = h.request('ping');
    await second.started();
    second.say({ ready: true });
    await vi.waitFor(() => expect(second.lines).toHaveLength(2));
    second.say({ id: JSON.parse(second.lines[1]!).id, ok: true });
    await q;
    h.dispose();
  });

  it('进程中途退出：等着的请求以错误结束，不会一直挂着', async () => {
    const f = fakeProcess();
    const h = new ComputerHelper({ spawn: () => f.proc });
    const p = h.request('list');
    await f.started();
    f.say({ ready: true });
    await vi.waitFor(() => expect(f.lines).toHaveLength(2));
    f.exit();
    await expect(p).rejects.toBeInstanceOf(HelperError);
    h.dispose();
  });

  it('操作成功的回应里 error 是空的：照样对上，不会等到超时', async () => {
    for (const error of ['', null]) {
      const f = fakeProcess();
      const s = new ComputerService(new ComputerHelper({ spawn: () => f.proc }));
      const p = s.act({ hwnd: 1, path: 'C:\\a.exe' }, { width: 10, height: 10 }, { kind: 'key', keys: [0x0d], amount: 1 });
      await f.started();
      f.say({ ready: true });
      await vi.waitFor(() => expect(f.lines).toHaveLength(2));
      expect(JSON.parse(f.lines[1]!)).toMatchObject({ op: 'act', path: 'C:\\a.exe', frameW: 10, frameH: 10, kind: 'key', keys: [13], amount: 1 });
      f.say({ id: 1, ok: true, error, sent: 1, by: 0 });
      expect(await p).toEqual({ error: null, sent: 1 });
    }
  });

  it('取消：马上结束进程（正在输入的字立刻断掉）；还没发出去的请求不再发', async () => {
    const f = fakeProcess();
    const g = fakeProcess();
    const procs = [f, g];
    const h = new ComputerHelper({ spawn: () => procs.shift()!.proc });
    const ac = new AbortController();
    const p = h.request('act', {}, 5000, ac.signal);
    const queued = h.request('act', {}, 5000, ac.signal);
    await f.started();
    f.say({ ready: true });
    await vi.waitFor(() => expect(f.lines).toHaveLength(2));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.killed()).toBe(true);
    expect(g.lines).toHaveLength(0);
    // 之后照常能用
    const q = h.request('ping');
    await g.started();
    g.say({ ready: true });
    await vi.waitFor(() => expect(g.lines).toHaveLength(2));
    g.say({ id: JSON.parse(g.lines[1]!).id, ok: true });
    await q;
    h.dispose();
  });

  it('超时：这个进程不再用；很久没用：结束进程', async () => {
    vi.useFakeTimers();
    const f = fakeProcess();
    const g = fakeProcess();
    const procs = [f, g];
    const h = new ComputerHelper({ spawn: () => procs.shift()!.proc, idleMs: 60_000 });
    const p = h.request('shot', {}, 5000);
    const failed = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await f.started();
    f.say({ ready: true });
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(f.killed()).toBe(true);

    const q = h.request('ping');
    await g.started();
    g.say({ ready: true });
    await vi.advanceTimersByTimeAsync(0);
    g.say({ id: JSON.parse(g.lines[1]!).id, ok: true });
    await q;
    expect(g.killed()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.killed()).toBe(true);
  });
});

/** 真的启动 PowerShell 辅助进程，对着测试自己打开的一个小窗口。只截这个小窗口 */
describe.skipIf(process.platform !== 'win32' || !!process.env.HUAYE_SKIP_DESKTOP_TESTS)('ComputerHelper（真实的辅助进程）', { timeout: 90_000 }, () => {
  const title = `HuaYe 电脑操作测试 ${process.pid}-${Date.now()}`;
  const helper = new ComputerHelper();
  const service = new ComputerService(helper);
  let form: ChildProcess | undefined;

  beforeAll(async () => {
    // 一个带按钮的小窗口。标题经环境变量给，不拼进命令
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
      '$f = New-Object Windows.Forms.Form',
      '$f.Text = $env:HUAYE_TEST_TITLE; $f.Width = 420; $f.Height = 260; $f.StartPosition = "Manual"; $f.Left = 80; $f.Top = 80',
      '$f.BackColor = [Drawing.Color]::FromArgb(40, 120, 200)',
      '$b = New-Object Windows.Forms.Button; $b.Text = "OK"; $b.Left = 20; $b.Top = 70; $b.Width = 160; $b.Height = 50; $f.Controls.Add($b)',
      '[void]$f.ShowDialog()',
    ].join('; ');
    form = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: false,
      stdio: 'ignore',
      env: { ...process.env, HUAYE_TEST_TITLE: title },
    });
    await vi.waitFor(async () => expect((await service.windows()).some((w) => w.title === title)).toBe(true), { timeout: 60_000, interval: 500 });
  });
  afterAll(() => {
    helper.dispose();
    form?.kill();
  });

  it('列窗口：找到测试窗口，带着所属程序的路径和说明', async () => {
    const w = (await service.windows()).find((x) => x.title === title)!;
    expect(w.path.toLowerCase()).toMatch(/\\powershell\.exe$/);
    expect(w.pid).toBe(form!.pid);
    expect(w.minimized).toBe(false);
    const app = groupApps(await service.windows()).find((a) => a.id === w.path.toLowerCase())!;
    expect(app.exe.toLowerCase()).toBe('powershell.exe');
    expect(app.name).not.toBe('');
    expect(app.windows.some((x) => x.hwnd === w.hwnd)).toBe(true);
  });

  it('截图：得到这个窗口的 PNG，内容铺满（不感知缩放的窗口不会只画在左上角）', async () => {
    const w = (await service.windows()).find((x) => x.title === title)!;
    const shot = await service.shot(w);
    const png = Buffer.from(shot.png, 'base64');
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // PNG 头里的宽高和报告的一致
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([shot.width, shot.height]);
    // 窗体是 420×260（它自己眼里的像素），去掉看不见的边框后略小
    expect(shot.width).toBeGreaterThan(380);
    expect(shot.width).toBeLessThanOrEqual(420);
    expect(shot.height).toBeGreaterThan(220);
    expect(shot.height).toBeLessThanOrEqual(260);
    expect(shot.blank).toBe(false);
    // 限制最长边
    const small = await service.shot(w, 100);
    expect(Math.max(small.width, small.height)).toBe(100);
  });

  it('句柄对应的程序和调用方以为的不一样：不截', async () => {
    const w = (await service.windows()).find((x) => x.title === title)!;
    await expect(service.shot({ hwnd: w.hwnd, path: 'C:\\Windows\\notepad.exe' })).rejects.toMatchObject({ code: 'changed' });
    await expect(service.shot({ hwnd: 0x7ffffff0, path: w.path })).rejects.toMatchObject({ code: 'gone' });
  });

  it('不认识的操作：报错但进程还在', async () => {
    await expect(helper.request('nope')).rejects.toMatchObject({ code: 'unknown-op' });
    await expect(helper.request('ping')).resolves.toMatchObject({ ok: true });
  });
});
