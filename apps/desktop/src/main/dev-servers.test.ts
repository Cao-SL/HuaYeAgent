import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevServers, LogBuffer, commandLine, isPortBusy, nextFreePort, parseLaunch } from './dev-servers';
import { initMainI18n } from './i18n';

const SCRIPT = fileURLToPath(new URL('./testing/fake-dev-server.mjs', import.meta.url));

const occupy = (port = 0): Promise<Server> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
const portOf = (s: Server) => (s.address() as AddressInfo).port;
const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 收尾删不掉临时目录时的现场：报错加上还活着的测试服务器进程。只用于排查，拿不到就只有报错 */
function leftovers(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  if (process.platform !== 'win32') return reason;
  try {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script =
      // taskkill 也列出来，带上各自已经跑了多久：结束进程树靠它，它自己卡住时子进程就一直活着
      "$now = Get-Date; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'taskkill.exe' -or $_.CommandLine -like '*fake-dev-server*' -or $_.CommandLine -like '*setInterval*' -or $_.CommandLine -like '*my tool*' } | ForEach-Object { '{0}<-{1} {2}s {3}' -f $_.ProcessId, $_.ParentProcessId, [int]($now - $_.CreationDate).TotalSeconds, $_.CommandLine }";
    const out = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    // 工作流命令只认一行
    return `${reason} | 进程：${out.trim().split(/\r?\n/).join(' ; ').slice(0, 1500) || '没有找到'}`;
  } catch (e) {
    return `${reason} | 没能列出进程：${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
  }
}

describe('parseLaunch', () => {
  const parse = (o: unknown) => parseLaunch(JSON.stringify(o));
  it('接受 Claude Desktop 的字段，autoVerify 默认开', () => {
    const c = { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 3000, cwd: 'web', env: { A: '1' }, autoPort: true, extra: 1 };
    expect(parse({ version: '0.0.1', configurations: [c] })).toMatchObject({ kind: 'ok', autoVerify: true, configurations: [{ name: 'web', port: 3000 }] });
    expect(parse({ autoVerify: false, configurations: [] })).toMatchObject({ kind: 'ok', autoVerify: false });
  });
  it.each([
    [{ configurations: [{ name: 'a', program: 'x', port: 'x' }] }, 'configurations[0].port'],
    [{ configurations: [{ program: 'x' }] }, 'configurations[0].name'],
    [{ configurations: [{ name: 'a' }] }, 'configurations[0]'],
    [{ configurations: [{ name: 'a', program: 'x' }, { name: 'a', program: 'y' }] }, 'configurations[1].name'],
    [{ configurations: [{ name: 'a', url: 'file:///x' }] }, 'configurations[0].url'],
    [{ configurations: [{ name: 'a', program: 'x', args: ['a\nb'] }] }, 'configurations[0].args[0]'],
    [{}, 'configurations'],
  ])('指出有问题的字段 %#', (input, field) => {
    const r = parse(input);
    expect(r.kind === 'invalid' && r.error).toContain(field);
  });
  it('校验提示跟随当前语言', () => {
    let lang: 'zh-CN' | 'en-US' = 'zh-CN';
    initMainI18n(() => lang);
    const error = (c: object, ...more: object[]) => {
      const r = parse({ configurations: [{ name: 'a', ...c }, ...more] });
      return r.kind === 'invalid' ? r.error : '';
    };
    const all = () => [error({ program: 'a\nb' }), error({ program: 'x', env: { 'A-B': '1' } }), error({ url: 'file:///x' }), error({ program: 'x' }, { name: 'a', program: 'y' }), error({})];
    expect(all()).toEqual([
      'configurations[0].program: 不能包含换行',
      'configurations[0].env.A-B: 变量名只能包含字母、数字和下划线',
      'configurations[0].url: 必须是 http 或 https 网址',
      'configurations[1].name: 「a」重复',
      'configurations[0]: 需要 runtimeExecutable、program 或 url 之一',
    ]);
    lang = 'en-US';
    for (const text of all()) expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    initMainI18n(() => 'zh-CN');
  });
  it('不是 JSON 时报错，带 BOM 的可以读', () => {
    expect(parseLaunch('{').kind).toBe('invalid');
    expect(parseLaunch('\uFEFF{"configurations":[]}').kind).toBe('ok');
  });
});

it('commandLine 写出环境变量并给特殊字符加引号', () => {
  expect(commandLine({ name: 'a', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'] })).toBe('npm run dev');
  expect(commandLine({ name: 'a', program: 'server.js', args: ['a b', "it's; rm"], env: { NODE_OPTIONS: '--require ./x' } })).toBe("NODE_OPTIONS='--require ./x' node server.js 'a b' 'it'\\''s; rm'");
  expect(commandLine({ name: 'a', url: 'http://localhost:1' })).toBeNull();
});

it('LogBuffer 去掉颜色码，拼接被拆开的行，只留 2000 行', () => {
  const b = new LogBuffer();
  b.push('\x1b[3');
  b.push('2mhe');
  b.push('llo\x1b[0m\r\n10%\r50%\r100%\nlast');
  expect(b.tail(10)).toBe('hello\n100%\nlast');
  for (let i = 0; i < 2100; i++) b.push(`\nl${i}`);
  expect(b.tail(5000).split('\n')).toHaveLength(2001);
  expect(b.tail(1)).toBe('l2099');
});

it('端口被占时能发现，并找到下一个空闲的', async () => {
  const s = await occupy();
  const port = portOf(s);
  expect(await isPortBusy(port)).toBe(true);
  const next = await nextFreePort(port);
  expect(next).toBeGreaterThan(port);
  await close(s);
  expect(await isPortBusy(port)).toBe(false);
});

describe('DevServers', () => {
  let root: string;
  let servers: DevServers;
  let kv: Map<string, boolean>;
  const onChanged = vi.fn();
  const configure = (configurations: unknown[], extra: object = {}) => writeFileSync(path.join(root, '.claude', 'launch.json'), JSON.stringify({ configurations, ...extra }));
  const freePort = async () => {
    const s = await occupy();
    const p = portOf(s);
    await close(s);
    return p;
  };
  const make = (readyTimeoutMs?: number) =>
    new DevServers({
      projectRoot: () => root,
      kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
      onChanged,
      language: () => 'zh-CN',
      ...(readyTimeoutMs ? { readyTimeoutMs } : {}),
    });

  beforeEach(() => {
    // 目录名带空格和 &：Windows 上最容易在转义上出错
    root = mkdtempSync(path.join(tmpdir(), 'huaye dev&-'));
    mkdirSync(path.join(root, '.claude'));
    kv = new Map();
    onChanged.mockClear();
    servers = make();
  });
  afterEach(async () => {
    await servers.stopProject('p');
    try {
      // 进程树被结束、输出管道关闭之后，Windows 还要一小会儿才放开它们的工作目录。这里原来用 rmSync，
      // 它的 maxRetries 在 Windows 上遇到「被占用」并不重试（Node 22 实测 1 毫秒就报错），所以一次都没等过：
      // Windows arm64 的 CI 上因此出过两次 EBUSY，失败那次整份测试只用了 3 秒。异步的 rm 才会真的重试
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      // 等了十来秒还删不掉，才是真有进程没被结束。删临时目录只是打扫，不让整份测试失败（子进程有没有结束，由上面的用例自己断言）；
      // 把当时还活着的相关进程写成 CI 页面上的一条警告，才知道是谁占着
      console.log(`::warning title=dev-servers.test 的临时目录没删掉::${leftovers(e)}`);
    }
  });

  it('没有配置、配置有错、名字不对', () => {
    rmSync(path.join(root, '.claude'), { recursive: true });
    expect(servers.list('p')).toEqual({ servers: [], autoVerify: true, hasConfig: false });
    expect(() => servers.config('p', 'x')).toThrow('没有 .claude/launch.json');
    mkdirSync(path.join(root, '.claude'));
    configure([{ name: '' }]);
    expect(servers.list('p')).toMatchObject({ servers: [], hasConfig: true, configError: expect.stringContaining('configurations[0].name') });
    configure([{ name: 'web', program: 'x' }]);
    expect(() => servers.config('p', 'x')).toThrow('可用的有：web');
  });

  it('自动验证：用户的选择优先于 launch.json', () => {
    configure([], { autoVerify: false });
    expect(servers.list('p').autoVerify).toBe(false);
    servers.setAutoVerify('p', true);
    expect(servers.list('p').autoVerify).toBe(true);
    expect(onChanged).toHaveBeenCalledWith('p');
  });

  it('启动、看日志、停止，子进程一起结束，环境里的密钥不传进去', async () => {
    process.env.HUAYE_TEST_TOKEN = 's3cret';
    const port = await freePort();
    configure([{ name: 'web', program: SCRIPT, args: ['a & b', '100%'], port }]);
    const [a, b] = await Promise.all([servers.start('p', 'web'), servers.start('p', 'web')]);
    delete process.env.HUAYE_TEST_TOKEN;
    expect(a).toMatchObject({ status: 'running', port, url: `http://localhost:${port}` });
    expect(b).toEqual(a);
    await vi.waitFor(() => expect(servers.logs('p', 'web')).toContain('ready'));
    const log = servers.logs('p', 'web');
    expect(log).toContain(`ready port=${port}`);
    expect(log).toContain('args=["a & b","100%"]');
    expect(log).toContain('secret=none');
    const pid = Number(/child=(\d+)/.exec(log)![1]);
    expect(alive(pid)).toBe(true);
    await servers.stop('p', 'web');
    expect(servers.list('p').servers[0]).toMatchObject({ status: 'stopped' });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5000);
    expect(await isPortBusy(port)).toBe(false);
  }, 30_000);

  it('端口被占：默认报错，autoPort 时换端口，写死的本机地址跟着换', async () => {
    const s = await occupy();
    const port = portOf(s);
    configure([
      { name: 'fixed', program: SCRIPT, port },
      { name: 'auto', program: SCRIPT, port, autoPort: true, url: `http://localhost:${port}/app` },
    ]);
    expect(await servers.start('p', 'fixed')).toMatchObject({ status: 'failed', error: expect.stringContaining(`端口 ${port} 已被占用`) });
    const r = await servers.start('p', 'auto');
    expect(r.status).toBe('running');
    expect(r.port).toBeGreaterThan(port);
    expect(r.url).toBe(`http://localhost:${r.port}/app`);
    await close(s);
  }, 30_000);

  it('启动失败的几种情况', async () => {
    const port = await freePort();
    configure([
      { name: 'crash', program: SCRIPT, args: ['--crash'], port },
      { name: 'nocmd', runtimeExecutable: 'huaye-no-such-command', port },
      { name: 'outside', program: SCRIPT, cwd: '../..', port },
      { name: 'gone', url: `http://127.0.0.1:${port}/` },
    ]);
    expect(await servers.start('p', 'crash')).toMatchObject({ status: 'failed', error: expect.stringContaining('3') });
    expect(servers.logs('p', 'crash')).toContain('缺少依赖');
    expect((await servers.start('p', 'nocmd')).status).toBe('failed');
    expect(await servers.start('p', 'outside')).toMatchObject({ status: 'failed', error: expect.stringContaining('cwd 不在项目内') });
    expect(await servers.start('p', 'gone')).toMatchObject({ status: 'failed' });
  }, 30_000);

  it('一直不监听端口时超时并结束进程；启动途中可以停止', async () => {
    const port = await freePort();
    configure([{ name: 'silent', program: SCRIPT, args: ['--silent'], port }]);
    servers = make(500);
    expect(await servers.start('p', 'silent')).toMatchObject({ status: 'failed', error: expect.stringContaining('启动超时') });
    servers = make();
    const starting = servers.start('p', 'silent');
    await vi.waitFor(() => expect(servers.list('p').servers[0]!.port).toBe(port));
    await servers.stop('p', 'silent');
    expect((await starting).status).toBe('stopped');
  }, 30_000);

  it('只有 url 的配置：连得上就算在运行', async () => {
    const s = await occupy();
    configure([{ name: 'ext', url: `http://localhost:${portOf(s)}/x` }]);
    expect(await servers.start('p', 'ext')).toMatchObject({ status: 'running', url: `http://localhost:${portOf(s)}/x` });
    await close(s);
  });

  it.runIf(process.platform === 'win32')('Windows：通过 .cmd 启动时参数原样传到', async () => {
    const port = await freePort();
    writeFileSync(path.join(root, 'my tool.cmd'), `@echo off\r\n"${process.execPath}" "${SCRIPT}" %*\r\n`);
    const args = ['a & calc', '100%PATH%', 'say "hi"', 'x|y', '^caret', 'trail\\'];
    configure([{ name: 'cmd', runtimeExecutable: './my tool', runtimeArgs: args, port }]);
    expect(await servers.start('p', 'cmd')).toMatchObject({ status: 'running' });
    await vi.waitFor(() => expect(servers.logs('p', 'cmd')).toContain(`args=${JSON.stringify(args)}`));
  }, 30_000);
});
