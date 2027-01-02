import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import type { GuardedFs } from '@huaye/shared';
import {
  createRemoteEntry,
  deleteRemoteEntry,
  listRemoteDir,
  readRemoteBytes,
  readRemoteFile,
  readRemotePdf,
  remoteRel,
  RemoteFileSearch,
  renameRemoteEntry,
  writeRemoteFile,
} from './remote-files';
import { RemoteProjects } from './remote-projects';

const sh = findLocalShell('sh');

describe('remoteRel', () => {
  it('规整写法；出了项目根的拒绝', () => {
    expect(remoteRel('')).toBe('');
    expect(remoteRel('.')).toBe('');
    expect(remoteRel('src//a.ts')).toBe('src/a.ts');
    expect(remoteRel('src/./b/../a.ts')).toBe('src/a.ts');
    expect(remoteRel('src\\a.ts')).toBe('src/a.ts');
    expect(remoteRel('src/')).toBe('src');
    // 名字以 .. 开头的文件在项目里
    expect(remoteRel('..notes.txt')).toBe('..notes.txt');
    for (const bad of ['..', '../x', 'a/../../x', '/etc/passwd', 'a\0b']) expect(() => remoteRel(bad)).toThrow('路径不在项目内');
  });
});

/** 文件面板在远程项目里的操作：都经远程的文件接口；本机 sh 当「远程」 */
describe.skipIf(!sh)('远程项目的文件操作（本机 sh 当远程）', { timeout: 60_000 }, () => {
  let root: string;
  let remote: RemoteProjects;
  let fs: GuardedFs;
  const script = (s: string) => runLocalScript(sh!, `cd '${root}' || exit 1\n${s}\n`);

  beforeAll(async () => {
    root = runLocalScript(sh!, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    script(
      [
        'mkdir -p src/api docs node_modules/pkg .git',
        `printf 'export const a = 1;\\n' >src/a.ts`,
        `printf 'x\\n' >src/api/user.ts`,
        `printf '# 读我\\n' >README.md`,
        `printf 'junk' >node_modules/pkg/index.js`,
        `printf 'a\\000b' >docs/bin.dat`,
        `printf 'x' >.DS_Store`,
        `printf 'outside\\n' >../huaye-outside-$$.txt && printf '%s' "$$" >.pid`,
      ].join(' && '),
    );
    remote = new RemoteProjects({ transportFor: () => localShellTransport(sh!) });
    fs = await remote.fs({ kind: 'ssh', host: 'box', root });
  });
  afterAll(async () => {
    await remote.closeAll();
    if (root) runLocalScript(sh!, `rm -f '${root}'/../huaye-outside-*.txt; rm -rf '${root}'`);
  });

  it('列目录：文件夹在前、按名字排，不列依赖目录和系统的杂项文件', async () => {
    expect(await listRemoteDir(fs, '')).toEqual([
      { name: 'docs', path: 'docs', type: 'dir' },
      { name: 'src', path: 'src', type: 'dir' },
      { name: '.pid', path: '.pid', type: 'file' },
      { name: 'README.md', path: 'README.md', type: 'file' },
    ]);
    expect(await listRemoteDir(fs, 'src')).toEqual([
      { name: 'api', path: 'src/api', type: 'dir' },
      { name: 'a.ts', path: 'src/a.ts', type: 'file' },
    ]);
    await expect(listRemoteDir(fs, '..')).rejects.toThrow('路径不在项目内');
  });

  it('读：文本给内容，带 NUL 的按二进制；项目外的不读', async () => {
    expect(await readRemoteFile(fs, 'src/a.ts')).toEqual({ content: 'export const a = 1;\n', binary: false, size: 20 });
    expect(await readRemoteFile(fs, 'docs/bin.dat')).toEqual({ content: '', binary: true, size: 3 });
    await expect(readRemoteFile(fs, 'nope.txt')).rejects.toThrow('文件不存在');
    const pid = script('cat .pid');
    await expect(readRemoteFile(fs, `../huaye-outside-${pid}.txt`)).rejects.toThrow('路径不在项目内');
    await expect(readRemoteFile(fs, `${root}/../huaye-outside-${pid}.txt`)).rejects.toThrow('路径不在项目内');
  });

  it('保存、新建、改名、删除都落在远程；新建不盖掉已有的', async () => {
    await writeRemoteFile(fs, 'src/deep/new.ts', 'export const n = 2;\n');
    expect(script('cat src/deep/new.ts')).toBe('export const n = 2;\n');
    await writeRemoteFile(fs, 'src/a.ts', 'export const a = 9;\n');
    expect(script('cat src/a.ts')).toBe('export const a = 9;\n');

    await createRemoteEntry(fs, 'notes/todo.md', 'file');
    await createRemoteEntry(fs, 'empty-dir', 'dir');
    expect(script('test -f notes/todo.md && test ! -s notes/todo.md && test -d empty-dir && echo ok')).toBe('ok\n');
    await expect(createRemoteEntry(fs, 'src/a.ts', 'file')).rejects.toThrow('EEXIST');
    expect(script('cat src/a.ts')).toBe('export const a = 9;\n');

    await renameRemoteEntry(fs, 'notes/todo.md', 'archive/2027/todo.md');
    expect(script('test ! -e notes/todo.md && test -f archive/2027/todo.md && echo ok')).toBe('ok\n');

    await deleteRemoteEntry(fs, 'archive');
    await deleteRemoteEntry(fs, 'src/deep/new.ts');
    expect(script('test ! -e archive && test ! -e src/deep/new.ts && echo ok')).toBe('ok\n');

    for (const bad of ['', '.', '../x']) {
      await expect(deleteRemoteEntry(fs, bad)).rejects.toThrow('路径不在项目内');
      await expect(writeRemoteFile(fs, bad, 'x')).rejects.toThrow('路径不在项目内');
    }
    await expect(renameRemoteEntry(fs, 'src/a.ts', '../stolen.ts')).rejects.toThrow('路径不在项目内');
    expect(script('test -d src && echo ok')).toBe('ok\n');
  });

  it('按字节读（图片、PDF）：有大小上限，PDF 只认 .pdf', async () => {
    expect(Buffer.from(await readRemoteBytes(fs, 'docs/bin.dat'))).toEqual(Buffer.from([0x61, 0x00, 0x62]));
    await expect(readRemoteBytes(fs, 'docs/bin.dat', 2)).rejects.toThrow('无法预览');
    await expect(readRemoteBytes(fs, 'docs')).rejects.toThrow('文件不存在');
    await expect(readRemotePdf(fs, 'docs/bin.dat')).rejects.toThrow('不是 PDF');
  });

  it('搜索：文件和目录都能搜到，清单留一小会儿，通知变化后重新取', async () => {
    let now = 1000;
    const search = new RemoteFileSearch(() => now);
    const key = `ssh://box${root}`;
    expect(await search.search(key, fs, 'user')).toEqual(['src/api/user.ts']);
    expect(await search.search(key, fs, 'api/')).toContain('src/api/');
    // 依赖目录里的不出现
    expect(await search.search(key, fs, 'index.js')).toEqual([]);
    // 空查询（刚敲下 @）：浅的在前
    expect((await search.search(key, fs, '')).slice(0, 3).every((p) => !p.replace(/\/$/, '').includes('/'))).toBe(true);

    script(`printf 'x' >src/fresh.ts`);
    expect(await search.search(key, fs, 'fresh')).toEqual([]);
    now += 31_000;
    expect(await search.search(key, fs, 'fresh')).toEqual(['src/fresh.ts']);

    script(`printf 'x' >src/newer.ts`);
    search.invalidate(key);
    expect(await search.search(key, fs, 'newer')).toEqual(['src/newer.ts']);
  });
});
