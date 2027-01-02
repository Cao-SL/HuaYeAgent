import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathViolationError, type GuardedFs } from '@huaye/shared';
import { createGuardedFs, DEFAULT_GLOB_IGNORES } from '../guarded-fs';
import { createRemoteFs, planGlob, remoteSensitivePaths, type RemoteFsOptions } from './remote-fs';
import { RemoteSession } from './session';
import { findLocalShell, localShellTransport, runLocalScript } from './testing';

const isWin = process.platform === 'win32';
/** Git Bash 里每次开进程都慢，大文件取小一些 */
const BIG = isWin ? 200 * 1024 : 2 * 1024 * 1024;

describe('planGlob', () => {
  const plan = (p: string | string[], dot = false) => planGlob([p].flat(), ['node_modules', '.git', 'a*'], dot);

  it('匹配语义与 tinyglobby 一致', () => {
    const { match } = plan(['./src/**/*.ts', '!**/*.test.ts', '*.md']);
    expect(['src/a.ts', 'src/x/b.ts', 'src/a.test.ts', 'README.md', 'x/README.md', 'src/.c.ts', 'src/node_modules/p/i.ts'].filter(match)).toEqual(['src/a.ts', 'src/x/b.ts', 'README.md']);
  });
  it('同一棵目录树上，和本机实现的结果相同', async () => {
    const tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-glob-')));
    try {
      const files = ['a.ts', 'b.js', 'build', '.env', 'src/a.ts', 'src/a.test.ts', 'src/[id]/p.ts', 'src/x/y/z.ts', 'src/x/dist/o.ts', '.github/ci.yml', 'lib/skip/s.ts', 'lib/deep/skip2.ts', 'node_modules/p/i.ts'];
      for (const f of files) {
        await fsp.mkdir(path.join(tmp, path.dirname(f)), { recursive: true });
        await fsp.writeFile(path.join(tmp, f), '');
      }
      const ignore = ['skip', 'src/x/y/*'];
      const local = createGuardedFs({ cwd: tmp, readRoots: [tmp], writeRoots: [], ignore });
      const cases: Array<string | string[]> = ['**', '*', '**/*', '**/*.ts', '*.{ts,js}', './src/**/*.ts', 'src/', 'src/**/', 'src/*/p.ts', '.github/**', '**/.*', '!(a).ts', ['**/*.ts', '!**/*.test.ts'], ['!src/**', '**/*.ts'], '**/build', 'lib/**'];
      for (const p of cases) {
        for (const dot of [false, true]) {
          const { match } = planGlob([p].flat(), [...DEFAULT_GLOB_IGNORES, ...ignore], dot);
          expect({ p, dot, files: files.filter(match).sort() }).toEqual({ p, dot, files: await local.glob(p, { dot }) });
        }
      }
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
  it('只剪掉一定没有结果的目录', () => {
    const names = (p: string, dot?: boolean) => plan(p, dot).prune.join(' ');
    expect(names('**/*.ts')).toBe('( -type d ( -name node_modules -o -name .git -o -name .?* ) -prune ) -o');
    expect(names('*')).toContain('-path ./*');
    expect(names('src/*.ts')).toContain('-path ./*/*');
    for (const p of ['.github/*', '{.a,b}/**', 'src/.x/**', '@(.a|b)/**']) expect(names(p)).not.toContain('.?*');
    expect(names('**/*', true)).not.toContain('.?*');
    expect(names('{a,b/c}/*')).not.toContain('-path');
  });
});

describe('createRemoteFs 的参数', () => {
  const session = new RemoteSession({ transport: { kind: 'local', label: 'x', spawnShell: () => { throw new Error('不应该启动'); } } });
  const base: RemoteFsOptions = { session, cwd: '/w', readRoots: [], writeRoots: [], home: '/home/me' };

  it('只接受远程的绝对路径：相对路径会被本机的当前目录补全', () => {
    for (const bad of [{ cwd: 'w' }, { cwd: 'C:\\w' }, { home: '' }, { readRoots: ['x'] }, { writeRoots: ['./x'] }, { denyPaths: ['x'] }]) {
      expect(() => createRemoteFs({ ...base, ...bad })).toThrow('绝对路径');
    }
    expect(createRemoteFs({ ...base, cwd: '/w//x/../' }).cwd).toBe('/w');
  });
  it('写法上就能判断的越界不用问远程', async () => {
    const fs = createRemoteFs(base);
    for (const p of ['', 'a\nb', 'a\0b', '/home/me/.ssh/id_rsa', '/home/me/x/../.aws/credentials', '../etc/shadow']) {
      await expect(fs.readText(p)).rejects.toBeInstanceOf(PathViolationError);
    }
    await expect(fs.writeText('/home/me/.ssh/authorized_keys', 'x')).rejects.toThrow('敏感目录');
  });
  it('不分大小写的禁止路径：换个大小写也拦住（WSL 里挂载的 Windows 盘）', async () => {
    const fs = createRemoteFs({ ...base, denyPathsIgnoreCase: ['/mnt/c/Users/Me/.ssh'] });
    for (const p of ['/mnt/c/Users/Me/.ssh/id_rsa', '/mnt/c/users/me/.SSH/id_rsa', '/mnt/C/USERS/ME/.ssh']) {
      await expect(fs.readText(p)).rejects.toThrow('敏感目录');
    }
    expect(await fs.readMany!(['/mnt/c/users/me/.SSH/id_rsa'], { maxBytes: 100 })).toEqual([{ path: '/mnt/c/users/me/.SSH/id_rsa', text: null }]);
  });
  it('敏感目录按远程主目录计算', () => {
    const list = remoteSensitivePaths('/home/me');
    expect(list).toEqual(expect.arrayContaining(['/home/me/.ssh', '/home/me/.docker/config.json', '/etc/shadow']));
    expect(list.every((p) => p.startsWith('/') && !p.includes('\\'))).toBe(true);
  });
});

/** dash 是 Debian / Ubuntu 的 sh，语法最严；Git Bash 里也带了一份 */
const shells = [...new Set([findLocalShell('sh'), findLocalShell('dash')])].filter((s): s is string => s !== null);

describe.skipIf(shells.length === 0).each(shells.length > 0 ? shells : ['sh'])('远程文件接口（%s）', { timeout: 60_000 }, (shell) => {
  let root: string;
  let ws: string;
  let home: string;
  let session: RemoteSession;
  let fs: GuardedFs;
  const script = (s: string) => runLocalScript(shell, `cd '${root}' || exit 1\n${s}\n`);
  const make = (extra: Partial<RemoteFsOptions> = {}) => createRemoteFs({ session, cwd: ws, readRoots: [ws], writeRoots: [ws], home, ...extra });
  const violates = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(PathViolationError);

  beforeAll(() => {
    root = runLocalScript(shell, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    ws = `${root}/ws`;
    home = `${root}/home`;
    script(`mkdir -p ws/src/deep outside home/.ssh ws-evil ws/.hidden
printf PRIVATE >home/.ssh/id_rsa; printf outside >outside/secret.txt
printf 'export const a = 1;\\n' >ws/src/a.ts; printf b >ws/src/deep/b.ts; printf '# hi' >ws/README.md; printf X=1 >ws/.env; printf h >ws/.hidden/h.ts
for d in node_modules/pkg dist .git coverage src/build; do mkdir -p "ws/$d"; printf ignored >"ws/$d/x.ts"; done`);
    session = new RemoteSession({ transport: localShellTransport(shell), caseInsensitive: false });
    fs = make();
  }, 60_000);

  afterAll(async () => {
    await session.close();
    if (root) runLocalScript(shell, `rm -rf '${root}'`);
  }, 60_000);

  it('resolve：相对路径基于 cwd，不存在的也能解析', async () => {
    expect(fs.cwd).toBe(ws);
    expect(await fs.resolve('src/../src/a.ts', 'read')).toBe(`${ws}/src/a.ts`);
    expect(await fs.resolve('not/yet', 'write')).toBe(`${ws}/not/yet`);
    expect(await fs.resolve('.', 'read')).toBe(ws);
  });

  it('readMany：一次读一批，读不了的给 null，顺序和给的一致', async () => {
    script(`printf 'line1\\nline2' >ws/m1.txt; printf '中文\\n' >ws/m2.txt; : >ws/m-empty.txt; printf '012345678901' >ws/m-big.txt; mkdir -p ws/m-dir`);
    const paths = ['m1.txt', 'no-such.txt', 'm2.txt', 'm-empty.txt', 'm-big.txt', 'm-dir', '../outside/secret.txt', `${home}/.ssh/id_rsa`, 'src/a.ts'];
    const got = await make({ readRoots: [] }).readMany!(paths, { maxBytes: 11 });
    // 敏感目录在发请求之前就拦下了，它和后面的留到下一次：返回的是前面一段
    expect(got).toEqual([
      { path: 'm1.txt', text: 'line1\nline2' },
      { path: 'no-such.txt', text: null },
      { path: 'm2.txt', text: '中文\n' },
      { path: 'm-empty.txt', text: '' },
      { path: 'm-big.txt', text: null },
      { path: 'm-dir', text: null },
      { path: '../outside/secret.txt', text: 'outside' },
    ]);
    expect(await make({ readRoots: [] }).readMany!(paths.slice(7), { maxBytes: 100 })).toEqual([
      { path: `${home}/.ssh/id_rsa`, text: null },
      { path: 'src/a.ts', text: 'export const a = 1;\n' },
    ]);
    // 读取受限时，范围外的文件算跳过，不报错
    expect(await fs.readMany!(['../outside/secret.txt', 'm1.txt'], { maxBytes: 100 })).toEqual([
      { path: '../outside/secret.txt', text: null },
      { path: 'm1.txt', text: 'line1\nline2' },
    ]);
    script('rm -rf ws/m1.txt ws/m2.txt ws/m-empty.txt ws/m-big.txt ws/m-dir');
  });

  it('readMany：内容总量到上限就停，调用方接着要剩下的', async () => {
    // 每个 1.5 MB，上限 4 MB：第一次只回得来两个
    script(`i=0; while [ $i -lt 3 ]; do head -c 1572864 /dev/zero | tr '\\0' "$i" >ws/big$i.txt; i=$((i+1)); done`);
    const paths = ['big0.txt', 'big1.txt', 'big2.txt'];
    const first = await fs.readMany!(paths, { maxBytes: 2 * 1024 * 1024 });
    expect(first.map((r) => [r.path, r.text?.length, r.text?.[0]])).toEqual([['big0.txt', 1572864, '0'], ['big1.txt', 1572864, '1']]);
    const rest = await fs.readMany!(paths.slice(first.length), { maxBytes: 2 * 1024 * 1024 });
    expect(rest.map((r) => [r.path, r.text?.length, r.text?.[0]])).toEqual([['big2.txt', 1572864, '2']]);
    script('rm -f ws/big0.txt ws/big1.txt ws/big2.txt');
  });

  it('越界被拦：..、绝对路径、名字相似的兄弟目录', async () => {
    await violates(fs.readText('../outside/secret.txt'));
    await violates(fs.writeText('src/../../outside/x.txt', 'x'));
    await violates(fs.readText(`${root}/outside/secret.txt`));
    await violates(fs.stat(`${root}/outside`));
    await violates(fs.list('..'));
    await violates(fs.mkdir('../new'));
    await violates(fs.remove('../outside'));
    await violates(fs.rename('README.md', '../outside/r.md'));
    await violates(fs.rename('../outside/secret.txt', 's.txt'));
    await violates(fs.writeText(`${ws}-evil/x.txt`, 'x'));
    expect(script('ls outside ws-evil')).not.toMatch(/x\.txt|r\.md|new/);
  });

  it('readRoots 为空时读取不限制，写入仍受限；writeRoots 为空时禁止写入', async () => {
    const open = make({ readRoots: [] });
    expect(await open.readText(`${root}/outside/secret.txt`)).toBe('outside');
    await violates(open.writeText(`${root}/outside/new.txt`, 'x'));
    const readonly = make({ writeRoots: [] });
    await violates(readonly.writeText('x.txt', 'x'));
    expect(await readonly.readText('README.md')).toBe('# hi');
  });

  it('敏感目录和 denyPaths 即使在根目录里也被拦', async () => {
    const wide = make({ readRoots: [root], writeRoots: [root], denyPaths: [`${ws}/src/deep`] });
    await expect(wide.readText(`${home}/.ssh/id_rsa`)).rejects.toThrow('敏感目录');
    await violates(wide.writeText(`${home}/.ssh/authorized_keys`, 'x'));
    await violates(wide.readText('src/deep/b.ts'));
    expect(await wide.glob('**/*', { cwd: root, dot: true })).not.toEqual(expect.arrayContaining([expect.stringMatching(/id_rsa|deep/)]));
  });

  /** Git Bash 的 ln -s 默认是复制。让它建 Cygwin 自己的链接（不需要管理员权限，sh 认得），建不出来时跳过 */
  const LINKS = 'export MSYS=winsymlinks:sys CYGWIN=winsymlinks:sys';
  const canLink = () => script(`${LINKS}; ln -s ws probe; [ -L probe ] && echo yes; rm -rf probe`).trim() === 'yes';

  it('符号链接：指到外面的拦住，指到里面的放行', async (t) => {
    if (!canLink()) t.skip();
    script(`${LINKS}; ln -s ../outside ws/link-out; ln -s src ws/link-in; ln -s ../outside/not-yet.txt ws/dangling.txt; ln -s "$PWD/home/.ssh" ws/keys; ln -s loop ws/loop`);
    await violates(fs.readText('link-out/secret.txt'));
    await violates(fs.writeText('link-out/new.txt', 'x'));
    await violates(fs.list('link-out'));
    await violates(fs.glob('*', { cwd: 'link-out' }));
    await violates(fs.writeText('dangling.txt', 'x'));
    await violates(fs.writeText('link-in/../../outside/x.txt', 'x'));
    await expect(make({ readRoots: [] }).readText('keys/id_rsa')).rejects.toThrow('敏感目录');
    await expect(fs.readText('loop')).rejects.toMatchObject({ code: 'ELOOP' });
    expect(await fs.readText('link-in/a.ts')).toContain('export');
    expect(await fs.list('.')).toContainEqual({ name: 'link-in', type: 'dir' });
    expect(await fs.glob('link-*/**')).toEqual([]);
    await fs.writeText('link-in/via-link.txt', 'x');
    expect(script('ls outside; cat ws/src/via-link.txt; rm ws/src/via-link.txt')).toBe('secret.txt\nx');
    script('rm ws/link-out ws/link-in ws/dangling.txt ws/keys ws/loop');
  });

  it('删除、移动符号链接时动的是链接本身，目标原样留着', async (t) => {
    if (!canLink()) t.skip();
    script(`${LINKS}; mkdir -p ws/keep; echo kept > ws/keep/f.txt; ln -s keep ws/l-dir; ln -s keep/f.txt ws/l-file; ln -s ../outside ws/l-out; ln -s keep ws/l-move`);
    await fs.remove('l-dir');
    await fs.remove('l-file');
    // 指到外面的链接也能删：删的是项目里的这个链接，外面的东西没有动
    await fs.remove('l-out');
    await fs.rename('l-move', 'moved');
    expect(script('cat ws/keep/f.txt; ls outside; [ -L ws/moved ] && echo link; ls ws | grep -c "^l-" || true')).toBe('kept\nsecret.txt\nlink\n0\n');
    expect(await fs.readText('moved/f.txt')).toBe('kept\n');
    // 链接后面还有路径时照常解析：删的是目标目录里的文件
    await fs.remove('moved/f.txt');
    expect(script('ls ws/keep | wc -l').trim()).toBe('0');
    script('rm -rf ws/moved ws/keep');
  });

  it('不分大小写的远程：换个大小写绕不过敏感目录，也不影响正常访问', async () => {
    const ci = new RemoteSession({ transport: localShellTransport(shell), caseInsensitive: true });
    try {
      const mac = make({ session: ci, readRoots: [root], writeRoots: [ws.toUpperCase()] });
      await expect(mac.resolve(`${home}/.SSH/id_rsa`, 'read')).rejects.toThrow('敏感目录');
      expect(await mac.readText('README.md')).toBe('# hi');
      expect(await mac.resolve('x', 'write')).toBe(`${ws}/x`);
      await violates(mac.resolve(`${root}/outside/x`, 'write'));
      await violates(make({ session: ci, writeRoots: [] }).resolve('x', 'write'));
      await violates(mac.remove('.'));
    } finally {
      await ci.close();
    }
  });

  it('二进制内容读写一致：0–255 每个字节值、空文件', async () => {
    const all = Uint8Array.from({ length: 256 * 3 }, (_, i) => i % 256);
    await fs.writeBytes('bin/all.bin', all);
    expect(Array.from(await fs.readBytes('bin/all.bin'))).toEqual(Array.from(all));
    expect(await fs.stat('bin/all.bin')).toMatchObject({ type: 'file', size: all.length });
    await fs.writeBytes('bin/empty', new Uint8Array());
    expect((await fs.readBytes('bin/empty')).length).toBe(0);
  });

  it('大文件分块写入', async () => {
    const data = Buffer.alloc(BIG);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 8)) & 0xff;
    await fs.writeBytes('bin/big.bin', data);
    expect(Buffer.from(await fs.readBytes('bin/big.bin')).equals(data)).toBe(true);
  });

  it('文本：中文、换行原样保留；覆盖已有文件；不留下临时文件', async () => {
    const text = '第一行\r\n第二行\n\n末尾没有换行 🌸 OK .';
    await fs.writeText('新 目录/文 件.txt', 'old');
    await fs.writeText('新 目录/文 件.txt', text);
    expect(await fs.readText('新 目录/文 件.txt')).toBe(text);
    expect(await fs.list('新 目录')).toEqual([{ name: '文 件.txt', type: 'file' }]);
  });

  it('覆盖已有文件时保留权限（Git Bash 里 chmod 不起作用，跳过；模拟 macOS 的用例里另外检查了参数）', async (t) => {
    await fs.writeText('run.sh', 'one');
    if (script('chmod 751 ws/run.sh; [ -x ws/run.sh ] && echo yes || echo no').trim() !== 'yes') t.skip();
    await fs.writeText('run.sh', 'two');
    expect(script('ls -l ws/run.sh')).toMatch(/^-rwxr-x--x/);
  });

  // Windows 上反斜杠是分隔符，不能出现在文件名里
  const names = ['a b', "it's", 'q"q', '$HOME', '`id`', '$(id)', '中文文件', '-rf', '*', 'a;b&c', '#h', '~', ' 首尾 ', ...(isWin ? [] : ['x\\y'])];
  it.each(names)('文件名里的特殊字符：%s', async (name) => {
    const dir = `names/${name}`;
    const file = `${dir}/${name}`;
    await fs.writeText(file, name);
    expect(await fs.readText(file)).toBe(name);
    expect(await fs.stat(file)).toMatchObject({ type: 'file' });
    expect(await fs.list(dir)).toEqual([{ name, type: 'file' }]);
    expect(await fs.glob('**', { cwd: dir })).toEqual([name]);
    await fs.rename(file, `${dir}/2 ${name}`);
    expect(await fs.readText(`${dir}/2 ${name}`)).toBe(name);
    await fs.remove(dir);
    expect(await fs.stat(dir)).toBeNull();
  });

  it('stat：目录、文件、不存在、上级是文件', async () => {
    expect(await fs.stat('src')).toMatchObject({ type: 'dir' });
    const st = await fs.stat('README.md');
    expect(st).toMatchObject({ type: 'file', size: 4 });
    expect(Math.abs(Date.now() - st!.mtimeMs)).toBeLessThan(10 * 60_000);
    expect(await fs.stat('nope.txt')).toBeNull();
    expect(await fs.stat('README.md/x')).toBeNull();
  });

  it('list：排序、点文件、空目录、错误', async () => {
    expect(await fs.list('src')).toEqual([
      { name: 'a.ts', type: 'file' },
      { name: 'build', type: 'dir' },
      { name: 'deep', type: 'dir' },
    ]);
    expect((await fs.list('.')).map((e) => e.name)).toEqual(expect.arrayContaining(['.env', '.git', '.hidden']));
    await fs.mkdir('empty/inner');
    expect(await fs.list('empty/inner')).toEqual([]);
    await expect(fs.list('nope')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.list('README.md')).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('读写出错时给出代码和路径', async () => {
    await expect(fs.readText('nope.txt')).rejects.toMatchObject({ code: 'ENOENT', message: expect.stringContaining('nope.txt') });
    await expect(fs.readText('src')).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(fs.writeText('src', 'x')).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(fs.writeText('README.md/x', 'x')).rejects.toMatchObject({ code: expect.stringMatching(/ENOTDIR|EEXIST/) });
    await expect(fs.mkdir('README.md')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readText('README.md')).toBe('# hi');
  });

  it('remove：文件、目录；不存在时报错；不允许删根目录', async () => {
    await fs.writeText('rm/a/b.txt', 'x');
    await fs.remove('rm/a/b.txt');
    expect(await fs.list('rm/a')).toEqual([]);
    await fs.remove('rm');
    expect(await fs.stat('rm')).toBeNull();
    await expect(fs.remove('rm')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.remove('.')).rejects.toThrow('根目录');
    await expect(fs.rename('.', 'x')).rejects.toThrow('根目录');
  });

  it('rename：自动建上级目录，不会移进同名目录里', async () => {
    await fs.writeText('mv/src.txt', 'move me');
    await fs.rename('mv/src.txt', 'mv/a/b/dst.txt');
    expect(await fs.stat('mv/src.txt')).toBeNull();
    expect(await fs.readText('mv/a/b/dst.txt')).toBe('move me');
    await expect(fs.rename('mv/a/b/dst.txt', 'mv/a')).rejects.toMatchObject({ code: 'EISDIR' });
    await fs.writeText('mv/c/keep.txt', 'k');
    await expect(fs.rename('mv/c', 'mv/a')).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await expect(fs.rename('mv/a', 'mv/a/b/c')).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(fs.rename('mv/nope', 'mv/x/y')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.stat('mv/x')).toBeNull();
    await fs.mkdir('mv/blank');
    await fs.rename('mv/c', 'mv/blank');
    expect(await fs.readText('mv/blank/keep.txt')).toBe('k');
    await fs.writeText('mv/over.txt', 'old');
    await fs.rename('mv/a/b/dst.txt', 'mv/over.txt');
    expect(await fs.readText('mv/over.txt')).toBe('move me');
    await fs.remove('mv');
  });

  it('glob：默认忽略、点文件、数组、cwd、limit、起始目录不存在', async () => {
    expect(await fs.glob('**/*.ts')).toEqual(['src/a.ts', 'src/deep/b.ts']);
    expect(await fs.glob(['*.md', 'src/*.ts'])).toEqual(['README.md', 'src/a.ts']);
    expect(await fs.glob('**/*.ts', { cwd: 'src' })).toEqual(['a.ts', 'deep/b.ts']);
    // 起始目录自己叫 build 时不算被忽略
    expect(await fs.glob('*', { cwd: 'src/build' })).toEqual(['x.ts']);
    expect(await fs.glob('**/*.ts', { limit: 1 })).toEqual(['src/a.ts']);
    expect(await fs.glob('*')).not.toContain('.env');
    expect(await fs.glob('*', { dot: true })).toContain('.env');
    expect(await fs.glob('.hidden/*')).toEqual(['.hidden/h.ts']);
    expect(await make({ ignore: ['deep'] }).glob('**/*.ts')).toEqual(['src/a.ts']);
    expect(await make({ ignore: ['src/d*'] }).glob('**/*.ts')).toEqual(['src/a.ts']);
    expect(await fs.glob('*', { cwd: 'nope' })).toEqual([]);
    for (const p of ['../outside/*', '/etc/*', 'a/../../x']) await violates(fs.glob(p));
    await violates(fs.glob('*', { cwd: root }));
  });

  it('glob 之后的 stat 用缓存，经这个接口的改动让缓存失效', async () => {
    let calls = 0;
    const counting = new Proxy(session, {
      get(t, k) {
        if (k !== 'call') return Reflect.get(t, k) as unknown;
        return (...a: Parameters<RemoteSession['call']>) => {
          calls++;
          return t.call(...a);
        };
      },
    });
    const cached = make({ session: counting });
    await cached.writeText('cache/a.txt', 'one');
    const [name] = await cached.glob('cache/*');
    calls = 0;
    const st = await cached.stat(`${ws}/${name!}`);
    expect(st).toMatchObject({ type: 'file', size: 3 });
    expect(calls).toBe(0);
    expect(await fs.stat('cache/a.txt')).toEqual(st);
    await cached.writeText('cache/a.txt', 'three');
    expect(await cached.stat('cache/a.txt')).toMatchObject({ size: 5 });
    await cached.glob('cache/*');
    await cached.rename('cache/a.txt', 'cache/b.txt');
    expect(await cached.stat('cache/a.txt')).toBeNull();
    await cached.glob('cache/*');
    await cached.remove('cache/b.txt');
    expect(await cached.stat('cache/b.txt')).toBeNull();
  });

  it('没有 GNU 工具的远程（用同名函数模拟 macOS 的 stat、base64，并且没有 readlink）', async (t) => {
    if (runLocalScript(shell, 'if [ -x /usr/bin/base64 ] && /usr/bin/stat -c %s / >/dev/null 2>&1; then echo gnu; fi').trim() !== 'gnu') t.skip();
    const local = localShellTransport(shell);
    const bsd = new RemoteSession({
      caseInsensitive: false,
      transport: {
        ...local,
        spawnShell: () => {
          const child = local.spawnShell();
          child.stdin?.write(`command() { [ "$2" != readlink ]; }
base64() { case \${1:-} in -D) /usr/bin/base64 -d;; -*) return 1;; *) /usr/bin/base64;; esac; }
chown() { echo "chown $1" >>'${root}/modes'; }
chmod() { echo "chmod $1" >>'${root}/modes'; }
stat() {
  st_l=; [ "$1" != -L ] || { st_l=-L; shift; }
  case $1 in -f) ;; -*) echo 'illegal option' >&2; return 1;; *) /usr/bin/stat "$@"; return;; esac
  case $2 in
    '%z %Fm %N') st_f='%s %.Y %n';; '%Lp %u:%g') echo '751 12:34'; return;; %Fm) st_f=%.Y;; *) return 1;;
  esac
  shift 2
  /usr/bin/stat $st_l -c "$st_f" "$@"
}
`);
          return child;
        },
      },
    });
    try {
      const remote = make({ session: bsd });
      await remote.writeText('bsd/a.sh', 'one');
      await remote.writeText('bsd/a.sh', 'three');
      expect(await remote.readText('bsd/a.sh')).toBe('three');
      // 只有覆盖已有文件的那一次才照搬归属和权限；chown 会清掉部分权限位，所以在前
      expect(script('cat modes; rm modes')).toBe('chown 12:34\nchmod 751\n');
      expect(await remote.glob('bsd/*')).toEqual(['bsd/a.sh']);
      const cached = await remote.stat('bsd/a.sh');
      expect(cached).toEqual(await fs.stat('bsd/a.sh'));
      expect(await remote.stat('bsd/nope')).toBeNull();
      if (canLink()) {
        script(`${LINKS}; ln -s ../../outside 'ws/bsd/out -> x'; ln -s ../src ws/bsd/in`);
        await violates(remote.readText('bsd/out -> x/secret.txt'));
        expect(await remote.readText('bsd/in/a.ts')).toContain('export');
      }
    } finally {
      await bsd.close();
      script('rm -rf ws/bsd');
    }
  });

  it('写入途中断线：不留下临时文件，原文件不变', async () => {
    const own = new RemoteSession({ transport: localShellTransport(shell), caseInsensitive: false });
    await make({ session: own }).writeText('half/keep.txt', 'original');
    // 只送出开头和一块内容，不送收尾的请求，然后关掉标准输入
    const pending = make({ session: new Proxy(own, { get: (t, k) => (k === 'call' ? (_fn: string, _args: string[], o: object) => t.call('sleep', ['1'], o) : Reflect.get(t, k)) }) }).writeText('half/keep.txt', 'new content');
    await pending.catch(() => undefined);
    expect(script('ls -A ws/half').trim().split('\n')).toHaveLength(2);
    await own.close();
    expect(script('ls -A ws/half; cat ws/half/keep.txt')).toBe('keep.txt\noriginal');
  });
});
