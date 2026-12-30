import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_CLI_VERSION, type CliDetection, type CliInstallMethod } from '@huaye/claude-cli';
import type { CliInfo } from '../shared/api';
import { ClaudeCliService, commandOverride, execUpdate, type ClaudeCliOptions, type UpdateExecResult } from './claude-cli-service';
import { mt } from './i18n';

const FAKE = fileURLToPath(new URL('../../../../packages/claude-cli/src/testing/fake-cli.mjs', import.meta.url));
/** 绝对路径，两个平台都成立；不会真的启动它 */
const EXE = process.execPath;
const HOUR = 60 * 60 * 1000;

type Found = Extract<CliDetection, { ok: true }>;
const found = (version = '2.1.358', installMethod: CliInstallMethod = 'native'): Found => ({
  ok: true,
  command: { path: EXE, prefixArgs: ['cli.mjs'] },
  version,
  realPath: '/real/claude',
  installMethod,
});
const tooOld = (version: string): CliDetection => ({ ...found(version), ok: false, reason: 'too_old' });

const exited = (code: number, stdout = '', stderr = ''): UpdateExecResult => ({ code, stdout, stderr, timedOut: false });
const reply = (body: string, ok = true) => ({ ok, text: async () => body });
const latest = (version: string) => reply(JSON.stringify({ name: '@anthropic-ai/claude-code', version }));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ([resolve, reject] = [res, rej]));
  return { promise, resolve, reject };
}

/** detections 依次是每次检测的结果，用完后重复最后一个 */
function setup(o: ClaudeCliOptions = {}, ...detections: CliDetection[]) {
  const list = detections.length ? detections : [found()];
  const detect = vi.fn(async () => (list.length > 1 ? list.shift()! : list[0]!));
  const events: CliInfo[] = [];
  return { detect, events, service: new ClaudeCliService(detect, { emit: (i) => events.push(i), ...o }) };
}

beforeEach(() => {
  // 本机可能正设着这些变量
  vi.stubEnv('HUAYE_MOCK', undefined);
  vi.stubEnv('HUAYE_CLI_LATEST_URL', undefined);
  vi.stubEnv('HUAYE_CLAUDE_CLI', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('检测', () => {
  it('结果缓存，并发请求只检测一次；重新检测或出错后才再跑', async () => {
    const { service: s, detect } = setup();
    await Promise.all([s.detect(), s.detect(), s.status(), s.info()]);
    expect(detect).toHaveBeenCalledTimes(1);
    await s.status(true);
    expect(detect).toHaveBeenCalledTimes(2);
    s.invalidate();
    await s.detect();
    expect(detect).toHaveBeenCalledTimes(3);
  });

  it('状态带着真实位置和安装方式，不带启动命令', async () => {
    expect(await setup().service.status()).toEqual({ state: 'ok', version: '2.1.358', minVersion: MIN_CLI_VERSION, path: '/real/claude', installMethod: 'native' });
    expect(await setup({}, tooOld('2.0.1')).service.status()).toMatchObject({ state: 'too_old', version: '2.0.1', path: '/real/claude' });
    const bad = await setup({}, { ok: false, reason: 'unusable', detail: '坏了' }).service.status();
    expect(bad).toEqual({ state: 'unusable', detail: '坏了', minVersion: MIN_CLI_VERSION });
  });

  it('手动命令按安装方式给出，没安装或不能用时是安装命令', async () => {
    const command = async (d: CliDetection) => (await setup({}, d).service.info()).manualCommand;
    expect(await command(found('2.1.358', 'npm'))).toBe('npm install -g @anthropic-ai/claude-code@latest');
    expect(await command(found('2.1.358', 'homebrew'))).toBe('brew upgrade claude-code');
    expect(await command(found('2.1.358', 'winget'))).toBe('winget upgrade Anthropic.ClaudeCode');
    expect(await command(tooOld('2.0.1'))).toBe('claude update');
    expect(await command({ ok: false, reason: 'not_found' })).toBe('npm install -g @anthropic-ai/claude-code');
    expect(await command({ ok: false, reason: 'unusable', detail: '' })).toBe('npm install -g @anthropic-ai/claude-code');
  });

  it('检测结果变了才发事件', async () => {
    const { service, events } = setup({}, found(), found(), found('2.1.400'));
    await service.info();
    await service.info(true);
    expect(events.map((e) => e.version)).toEqual(['2.1.358']);
    await service.info(true);
    expect(events.map((e) => e.version)).toEqual(['2.1.358', '2.1.400']);
  });
});

describe('查最新版本', () => {
  it('取到版本号，请求里只有 accept，并通知界面', async () => {
    const fetch = vi.fn(async () => latest('2.1.400'));
    const { service, events } = setup({ fetch });
    const info = await service.checkLatest();
    expect(info.latest).toEqual({ state: 'ok', version: '2.1.400', checkedAt: expect.any(Number) });
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://registry.npmjs.org/@anthropic-ai/claude-code/latest', {
      headers: { accept: 'application/json' },
      signal: expect.any(AbortSignal),
    });
    expect(events.at(-1)).toEqual(info);
  });

  it('6 小时内不重复查，force 时立即查', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => latest('2.1.400'));
    const { service } = setup({ fetch });
    await service.checkLatest();
    vi.advanceTimersByTime(6 * HOUR - 1);
    await service.checkLatest();
    expect(fetch).toHaveBeenCalledTimes(1);
    await service.checkLatest(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(6 * HOUR);
    await service.checkLatest();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('同时只发一个请求，force 也一样', async () => {
    const d = deferred<ReturnType<typeof reply>>();
    const fetch = vi.fn(() => d.promise);
    const { service } = setup({ fetch });
    const all = Promise.all([service.checkLatest(), service.checkLatest(true), service.checkLatest(true)]);
    d.resolve(latest('2.1.400'));
    expect((await all).map((i) => i.latest.state)).toEqual(['ok', 'ok', 'ok']);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('连不上时给出原因，下次打开页面再试', async () => {
    const fetch = vi.fn<NonNullable<ClaudeCliOptions['fetch']>>().mockRejectedValueOnce(new TypeError('net::ERR_INTERNET_DISCONNECTED')).mockResolvedValue(latest('2.1.400'));
    const { service } = setup({ fetch });
    expect((await service.checkLatest()).latest).toEqual({ state: 'error', message: mt('cli.latest.network'), checkedAt: expect.any(Number) });
    expect((await service.checkLatest()).latest.state).toBe('ok');
  });

  it.each([
    ['请求没有响应', () => new Promise<never>(() => undefined)],
    ['内容一直读不完', async () => ({ ok: true, text: () => new Promise<string>(() => undefined) })],
  ])('8 秒超时：%s，对方不理会取消也能结束', async (_name, respond) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const { service } = setup({
      fetch: (_url, init) => {
        signal = init.signal;
        return respond();
      },
    });
    const p = service.checkLatest();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).latest).toMatchObject({ state: 'error', message: mt('cli.latest.timeout') });
    expect(signal!.aborted).toBe(true);
  });

  it.each([
    ['不是 JSON', reply('<html>登录网络</html>')],
    ['没有版本号', reply('{}')],
    ['预发布版本', latest('2.2.0-beta.1')],
    ['夹带别的内容', latest('2.2.0 && calc')],
    ['HTTP 错误', reply('{"version":"2.1.400"}', false)],
  ])('返回内容不对：%s', async (_name, res) => {
    const { service } = setup({ fetch: async () => res });
    expect((await service.checkLatest()).latest).toMatchObject({ state: 'error', message: mt('cli.latest.invalid') });
  });

  it('模拟模式不联网；环境变量给了地址时查那个地址', async () => {
    vi.stubEnv('HUAYE_MOCK', '1');
    const fetch = vi.fn(async (_url: string) => latest('2.1.400'));
    const { service } = setup({ fetch });
    expect((await service.checkLatest(true)).latest).toEqual({ state: 'unknown' });
    vi.stubEnv('HUAYE_CLI_LATEST_URL', 'file:///etc/passwd');
    expect((await service.checkLatest(true)).latest).toEqual({ state: 'unknown' });
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('HUAYE_CLI_LATEST_URL', 'http://127.0.0.1:8123/latest');
    expect((await service.checkLatest()).latest).toMatchObject({ state: 'ok', version: '2.1.400' });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['http://127.0.0.1:8123/latest']);
  });
});

describe('更新', () => {
  it('成功：进行中 → 完成，重新检测，并重查最新版本', async () => {
    const exec = vi.fn(async () => exited(0, 'Successfully updated'));
    const fetch = vi.fn(async () => latest('2.1.400'));
    const { service, events } = setup({ exec, fetch }, found(), found('2.1.400'));
    const info = await service.update();
    expect(info).toMatchObject({ version: '2.1.400', update: { state: 'done', from: '2.1.358', to: '2.1.400', changed: true } });
    expect(events.map((e) => e.update.state)).toContain('running');
    await vi.waitFor(() => expect(events.at(-1)?.latest).toMatchObject({ state: 'ok', version: '2.1.400' }));
  });

  it('用检测到的绝对路径，在主目录里执行，去掉会关掉更新的变量', async () => {
    vi.stubEnv('DISABLE_AUTOUPDATER', '1');
    vi.stubEnv('DISABLE_UPDATES', '1');
    vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
    vi.stubEnv('HUAYE_KEEP', 'x');
    const exec = vi.fn<typeof execUpdate>(async () => exited(0));
    await setup({ exec }).service.update();
    const [file, args, o] = exec.mock.calls[0]!;
    expect([file, args]).toEqual([EXE, ['cli.mjs', 'update']]);
    expect(o).toMatchObject({ cwd: homedir(), timeoutMs: 5 * 60_000 });
    expect(o.cwd).not.toBe(process.cwd());
    expect(o.env.HUAYE_KEEP).toBe('x');
    expect(Object.keys(o.env).filter((k) => /DISABLE_AUTOUPDATER|DISABLE_UPDATES|NONESSENTIAL/i.test(k))).toEqual([]);
  });

  it('已是最新：changed 为 false，不再重查', async () => {
    const fetch = vi.fn(async () => latest('2.1.358'));
    const { service, detect } = setup({ exec: async () => exited(0), fetch });
    expect((await service.update()).update).toMatchObject({ state: 'done', from: '2.1.358', to: '2.1.358', changed: false });
    expect(detect).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('版本过低时允许更新', async () => {
    const { service } = setup({ exec: async () => exited(0) }, tooOld('2.0.1'), found());
    expect(await service.update()).toMatchObject({ state: 'ok', update: { state: 'done', from: '2.0.1', to: '2.1.358', changed: true } });
  });

  it('失败：带输出的最后 20 行，去掉颜色和进度条的覆盖', async () => {
    const stdout = Array.from({ length: 30 }, (_, i) => `第 ${i} 行`).join('\r\n');
    const { service, detect } = setup({ exec: async () => exited(1, `${stdout}\r\n10%\r90%\n\n`, '\u001b[31mEACCES\u001b[39m\n') });
    const { update } = await service.update();
    expect(update).toMatchObject({ state: 'failed', message: mt('cli.update.failed') });
    const lines = update.state === 'failed' ? update.output.split('\n') : [];
    expect(lines).toHaveLength(20);
    expect(lines.slice(-4)).toEqual(['第 29 行', '10%', '90%', 'EACCES']);
    expect(detect).toHaveBeenCalledTimes(2);
  });

  it('超时、无法启动、更新后不能用，各有各的说明', async () => {
    const message = async (exec: ClaudeCliOptions['exec'], ...d: CliDetection[]) => {
      const { update } = await setup({ exec }, ...d).service.update();
      return update.state === 'failed' ? update.message : update.state;
    };
    expect(await message(async () => ({ ...exited(0), code: null, timedOut: true }))).toBe(mt('cli.update.timeout', { minutes: 5 }));
    expect(await message(async () => ({ ...exited(0), code: null, launchError: 'spawn ENOENT' }))).toBe(mt('cli.update.launch', { reason: 'spawn ENOENT' }));
    expect(await message(() => Promise.reject(new Error('EINVAL')))).toBe(mt('cli.update.launch', { reason: 'EINVAL' }));
    expect(await message(async () => exited(0), found(), { ok: false, reason: 'not_found' })).toBe(mt('cli.update.broken'));
  });

  it.each<[string, CliDetection]>([
    ['Homebrew', found('2.1.358', 'homebrew')],
    ['WinGet', found('2.1.358', 'winget')],
    ['没安装', { ok: false, reason: 'not_found' }],
    ['不能用', { ok: false, reason: 'unusable', detail: '' }],
  ])('%s：不执行', async (_name, d) => {
    const exec = vi.fn(async () => exited(0));
    const { service } = setup({ exec }, d);
    expect((await service.update()).update).toEqual({ state: 'idle' });
    expect(exec).not.toHaveBeenCalled();
  });

  it('启动命令是相对路径时不执行：换了工作目录就不是同一个文件', async () => {
    const exec = vi.fn(async () => exited(0));
    const { service } = setup({ exec }, { ...found(), command: { path: 'bin/claude' } });
    expect((await service.update()).update.state).toBe('failed');
    expect(exec).not.toHaveBeenCalled();
  });

  it('重复点击只跑一次，后一次立即返回进行中；途中不重新检测', async () => {
    const d = deferred<UpdateExecResult>();
    const exec = vi.fn(() => d.promise);
    const { service, detect } = setup({ exec });
    await service.info();
    const first = service.update();
    expect((await service.update()).update.state).toBe('running');
    await service.info(true);
    expect(detect).toHaveBeenCalledTimes(1);
    d.resolve(exited(0));
    expect((await first).update.state).toBe('done');
    expect(exec).toHaveBeenCalledTimes(1);
    // 结束后可以再来一次
    await service.update();
    expect(exec).toHaveBeenCalledTimes(2);
  });
});

describe('忙闲', () => {
  it('有对话在跑时不更新；只在 0 和非 0 之间变化时发事件', async () => {
    const exec = vi.fn(async () => exited(0));
    const { service, events } = setup({ exec });
    await service.info();
    events.length = 0;
    const [a, b] = [deferred<string>(), deferred<string>()];
    const runs = [service.track(() => a.promise), service.track(() => b.promise)];
    expect(await service.update()).toMatchObject({ busy: true, update: { state: 'idle' } });
    a.resolve('甲');
    expect(await runs[0]).toBe('甲');
    expect(events.map((e) => e.busy)).toEqual([true]);
    b.resolve('乙');
    await runs[1];
    expect(events.map((e) => e.busy)).toEqual([true, false]);
    expect(exec).not.toHaveBeenCalled();
    expect((await service.update()).update.state).toBe('done');
  });

  it('运行抛错也减回去，错误照常抛出', async () => {
    const { service } = setup();
    await expect(service.track(() => Promise.reject(new Error('坏了')))).rejects.toThrow('坏了');
    expect((await service.info()).busy).toBe(false);
  });

  it('点更新时还在检测，检测期间开始了对话：不更新', async () => {
    const d = deferred<CliDetection>();
    const exec = vi.fn(async () => exited(0));
    const service = new ClaudeCliService(() => d.promise, { exec });
    const p = service.update();
    void service.track(() => new Promise(() => undefined));
    d.resolve(found());
    expect((await p).busy).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('更新途中开始的对话', () => {
  // 更新正在替换可执行文件：这时启动 CLI 可能起不来，Windows 上还会锁住文件把更新弄坏
  it('等更新结束后才启动', async () => {
    const gate = deferred<ReturnType<typeof exited>>();
    const { service } = setup({ exec: () => gate.promise });
    await service.info();
    const updating = service.update();
    await vi.waitFor(async () => expect((await service.info()).update.state).toBe('running'));
    const start = vi.fn(async () => '结果');
    const run = service.track(start);
    await new Promise((r) => setTimeout(r, 20));
    expect(start).not.toHaveBeenCalled();
    gate.resolve(exited(0));
    await updating;
    expect(await run).toBe('结果');
    expect(start).toHaveBeenCalledTimes(1);
    expect((await service.info()).busy).toBe(false);
  });

  it('等的时候用户按了停止：不再等，交给对话自己按已取消收尾', async () => {
    const gate = deferred<ReturnType<typeof exited>>();
    const { service } = setup({ exec: () => gate.promise });
    await service.info();
    const updating = service.update();
    await vi.waitFor(async () => expect((await service.info()).update.state).toBe('running'));
    const ctrl = new AbortController();
    const start = vi.fn(async () => '已取消');
    const run = service.track(start, ctrl.signal);
    ctrl.abort();
    expect(await run).toBe('已取消');
    gate.resolve(exited(0));
    await updating;
  });

  it('没有更新时立即启动', async () => {
    const { service } = setup();
    const start = vi.fn(async () => 1);
    expect(await service.track(start)).toBe(1);
  });
});

describe('用假 CLI 走一遍真实的进程', () => {
  let dir: string;
  let versionFile: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'huaye-cli-update-'));
    versionFile = join(dir, 'version.txt');
    writeFileSync(versionFile, '2.1.300\n');
    vi.stubEnv('HUAYE_CLAUDE_CLI', JSON.stringify({ path: process.execPath, prefixArgs: [FAKE] }));
    vi.stubEnv('FAKE_CLI_VERSION_FILE', versionFile);
    vi.stubEnv('FAKE_CLI_UPDATE_DELAY_MS', '0');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('更新成功、已是最新、失败', async () => {
    const service = new ClaudeCliService();
    vi.stubEnv('FAKE_CLI_UPDATE', 'to:2.1.400');
    expect(await service.update()).toMatchObject({ version: '2.1.400', update: { state: 'done', from: '2.1.300', to: '2.1.400', changed: true } });
    expect(readFileSync(versionFile, 'utf8')).toBe('2.1.400');
    vi.stubEnv('FAKE_CLI_UPDATE', undefined);
    expect((await service.update()).update).toMatchObject({ state: 'done', changed: false });
    vi.stubEnv('FAKE_CLI_UPDATE', 'fail');
    const { update } = await service.update();
    expect(update).toMatchObject({ state: 'failed', message: mt('cli.update.failed') });
    expect(update.state === 'failed' && update.output.split('\n').slice(-3)).toEqual(['Error: Failed to install update', 'EACCES: permission denied', 'Try running with elevated permissions']);
  });

  it('超时会结束进程；启动不了时说明原因', async () => {
    const o = { cwd: dir, env: { ...process.env, FAKE_CLI_UPDATE_DELAY_MS: '60000' }, timeoutMs: 300 };
    expect(await execUpdate(process.execPath, [FAKE, 'update'], o)).toMatchObject({ timedOut: true });
    expect(await execUpdate(join(dir, 'no-such.exe'), ['update'], o)).toMatchObject({ code: null, timedOut: false, launchError: expect.stringContaining('ENOENT') });
  });

  it('覆盖里写了安装方式时以它为准', async () => {
    expect(await new ClaudeCliService().status()).toMatchObject({ installMethod: 'unknown', version: '2.1.300' });
    vi.stubEnv('HUAYE_CLAUDE_CLI', JSON.stringify({ path: process.execPath, prefixArgs: [FAKE], installMethod: 'homebrew' }));
    expect(await new ClaudeCliService().info()).toMatchObject({ installMethod: 'homebrew', manualCommand: 'brew upgrade claude-code' });
  });
});

describe('HUAYE_CLAUDE_CLI 只写了程序名', () => {
  it.runIf(process.platform === 'win32')('Windows：只在 PATH 里找，没有就是未安装', async () => {
    vi.stubEnv('HUAYE_CLAUDE_CLI', '{"path":"huaye-no-such-cli"}');
    expect(await new ClaudeCliService().detect()).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('commandOverride', () => {
  it.each([undefined, '', '不是 JSON', '{}', '{"path":""}', '{"path":1}', '{"path":"x","installMethod":"apt"}'])('%s 当作没设置', (raw) => {
    expect(commandOverride(raw)).toBeUndefined();
  });
  it('读取启动命令', () => {
    expect(commandOverride('{"path":"node","prefixArgs":["a.mjs"]}')).toEqual({ path: 'node', prefixArgs: ['a.mjs'] });
    expect(commandOverride('{"path":"node","installMethod":"winget"}')).toEqual({ path: 'node', installMethod: 'winget' });
  });
});
