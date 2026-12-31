import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathViolationError } from '@huaye/shared';
import { createGuardedFs } from './guarded-fs';

let tmp: string;
let ws: string;
let outside: string;
let home: string;

/** 创建目录链接：优先符号链接，Windows 无权限时退化为 junction（无需管理员） */
async function linkDir(target: string, link: string): Promise<boolean> {
  try {
    await fsp.symlink(target, link, 'dir');
    return true;
  } catch {
    if (process.platform !== 'win32') return false;
    try {
      await fsp.symlink(target, link, 'junction');
      return true;
    } catch {
      return false;
    }
  }
}

async function canSymlinkFile(): Promise<boolean> {
  const probe = path.join(tmp, `probe-${Math.random()}`);
  try {
    await fsp.symlink(path.join(tmp, 'nothing'), probe, 'file');
    await fsp.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-gfs-')));
  ws = path.join(tmp, 'ws');
  outside = path.join(tmp, 'outside');
  home = path.join(tmp, 'home');
  await fsp.mkdir(path.join(ws, 'src', 'deep'), { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  await fsp.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fsp.writeFile(path.join(home, '.ssh', 'id_rsa'), 'PRIVATE');
  await fsp.writeFile(path.join(outside, 'secret.txt'), 'outside');
  await fsp.writeFile(path.join(ws, 'src', 'a.ts'), 'export const a = 1;\n');
  await fsp.writeFile(path.join(ws, 'src', 'deep', 'b.ts'), 'b');
  await fsp.writeFile(path.join(ws, 'README.md'), '# hi');
  await fsp.writeFile(path.join(ws, '.env'), 'X=1');
  for (const d of ['node_modules/pkg', 'dist', '.git', 'coverage']) {
    await fsp.mkdir(path.join(ws, d), { recursive: true });
    await fsp.writeFile(path.join(ws, d, 'x.ts'), 'ignored');
  }
});

afterAll(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const make = (extra: Partial<Parameters<typeof createGuardedFs>[0]> = {}) =>
  createGuardedFs({ cwd: ws, readRoots: [ws], writeRoots: [ws], homeDir: home, ...extra });

describe('GuardedFs 越界检查', () => {
  it('相对路径基于 cwd 解析', async () => {
    const fs = make();
    expect(await fs.readText('src/a.ts')).toContain('export');
    expect(await fs.resolve('src/a.ts', 'read')).toBe(path.join(ws, 'src', 'a.ts'));
  });

  it('`..` 逃逸被拒绝', async () => {
    const fs = make();
    await expect(fs.readText('../outside/secret.txt')).rejects.toBeInstanceOf(PathViolationError);
    await expect(fs.writeText('src/../../outside/x.txt', 'x')).rejects.toBeInstanceOf(PathViolationError);
  });

  it('工作区外的绝对路径被拒绝', async () => {
    const fs = make();
    await expect(fs.readText(path.join(outside, 'secret.txt'))).rejects.toBeInstanceOf(PathViolationError);
    await expect(fs.stat(outside)).rejects.toBeInstanceOf(PathViolationError);
  });

  it('前缀相似的兄弟目录不算在内', async () => {
    await fsp.mkdir(`${ws}-evil`, { recursive: true });
    await expect(make().writeText(`${ws}-evil/x.txt`, 'x')).rejects.toBeInstanceOf(PathViolationError);
  });

  it('readRoots 为空时读取不限制，但写入仍受限', async () => {
    const fs = make({ readRoots: [] });
    expect(await fs.readText(path.join(outside, 'secret.txt'))).toBe('outside');
    await expect(fs.writeText(path.join(outside, 'new.txt'), 'x')).rejects.toBeInstanceOf(PathViolationError);
  });

  it.runIf(process.platform === 'win32')('Windows：别的主机上的网络路径不解析、不访问，读取不限制范围时也一样', async () => {
    const unc = '\\\\huaye-test.invalid\\share\\a.txt';
    const started = Date.now();
    for (const fs of [make(), make({ readRoots: [] })]) {
      // 报的是这一条而不是「不在范围内」，说明是在解析真实路径之前拦下的
      await expect(fs.resolve(unc, 'read')).rejects.toThrow('不能访问其他主机上的网络路径');
      await expect(fs.readText(unc)).rejects.toBeInstanceOf(PathViolationError);
      await expect(fs.writeText(unc, 'x')).rejects.toBeInstanceOf(PathViolationError);
      await expect(fs.readText('//huaye-test.invalid/share/a.txt')).rejects.toBeInstanceOf(PathViolationError);
    }
    // 真去连那台主机的话，每次都要等几秒才失败
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('writeRoots 为空时禁止写入', async () => {
    const fs = make({ writeRoots: [] });
    await expect(fs.writeText('x.txt', 'x')).rejects.toBeInstanceOf(PathViolationError);
    expect(await fs.readText('README.md')).toBe('# hi');
  });

  it('敏感目录即使读取不限制也被拒绝', async () => {
    const fs = make({ readRoots: [] });
    await expect(fs.readText(path.join(home, '.ssh', 'id_rsa'))).rejects.toThrow(/敏感/);
    const wide = make({ readRoots: [tmp], writeRoots: [tmp] });
    await expect(wide.writeText(path.join(home, '.ssh', 'authorized_keys'), 'x')).rejects.toBeInstanceOf(PathViolationError);
  });

  it('额外 denyPaths', async () => {
    const fs = make({ denyPaths: [path.join(ws, 'src', 'deep')] });
    await expect(fs.readText('src/deep/b.ts')).rejects.toBeInstanceOf(PathViolationError);
  });

  it('目录符号链接 / junction 逃逸被拒绝', async (ctx) => {
    const link = path.join(ws, 'link-out');
    if (!(await linkDir(outside, link))) ctx.skip();
    const fs = make();
    await expect(fs.readText('link-out/secret.txt')).rejects.toBeInstanceOf(PathViolationError);
    await expect(fs.writeText('link-out/new.txt', 'x')).rejects.toBeInstanceOf(PathViolationError);
    await expect(fs.list('link-out')).rejects.toBeInstanceOf(PathViolationError);
    await fsp.rm(link, { recursive: false, force: true }).catch(() => fsp.rmdir(link));
  });

  it('指向工作区内的链接允许访问', async (ctx) => {
    const link = path.join(ws, 'link-in');
    if (!(await linkDir(path.join(ws, 'src'), link))) ctx.skip();
    expect(await make().readText('link-in/a.ts')).toContain('export');
    await fsp.rm(link, { force: true }).catch(() => fsp.rmdir(link));
  });

  it('悬空文件符号链接指向外部时禁止写入', async (ctx) => {
    if (!(await canSymlinkFile())) ctx.skip();
    const link = path.join(ws, 'dangling.txt');
    await fsp.symlink(path.join(outside, 'not-yet.txt'), link, 'file');
    await expect(make().writeText('dangling.txt', 'pwned')).rejects.toBeInstanceOf(PathViolationError);
    await expect(fsp.stat(path.join(outside, 'not-yet.txt'))).rejects.toThrow();
    await fsp.unlink(link);
  });

  it.skipIf(process.platform !== 'win32')('Windows 下路径大小写不敏感', async () => {
    const fs = make();
    const upper = path.join(ws.toUpperCase(), 'SRC', 'A.TS');
    expect(await fs.readText(upper)).toContain('export');
    const fs2 = createGuardedFs({ cwd: ws, readRoots: [ws.toLowerCase()], writeRoots: [ws.toUpperCase()], homeDir: home });
    await fs2.writeText('case.txt', 'ok');
    expect(await fs2.readText('CASE.TXT')).toBe('ok');
  });
});

describe('GuardedFs 文件操作', () => {
  it('writeText 自动创建父目录，readBytes / writeBytes', async () => {
    const fs = make();
    await fs.writeText('new/nested/dir/file.txt', '中文内容');
    expect(await fs.readText('new/nested/dir/file.txt')).toBe('中文内容');
    await fs.writeBytes('bin/data.bin', new Uint8Array([1, 2, 3]));
    expect(Array.from(await fs.readBytes('bin/data.bin'))).toEqual([1, 2, 3]);
  });

  it('stat：存在返回信息，不存在返回 null', async () => {
    const fs = make();
    expect(await fs.stat('src')).toMatchObject({ type: 'dir' });
    expect(await fs.stat('README.md')).toMatchObject({ type: 'file', size: 4 });
    expect(await fs.stat('nope.txt')).toBeNull();
  });

  it('list 返回排序后的条目', async () => {
    const entries = await make().list('src');
    expect(entries).toEqual([
      { name: 'a.ts', type: 'file' },
      { name: 'deep', type: 'dir' },
    ]);
  });

  it('mkdir 递归创建', async () => {
    const fs = make();
    await fs.mkdir('m/n/o');
    expect(await fs.stat('m/n/o')).toMatchObject({ type: 'dir' });
  });

  it('rename 到不存在的子目录', async () => {
    const fs = make();
    await fs.writeText('mv-src.txt', 'move me');
    await fs.rename('mv-src.txt', 'moved/here/mv-dst.txt');
    expect(await fs.stat('mv-src.txt')).toBeNull();
    expect(await fs.readText('moved/here/mv-dst.txt')).toBe('move me');
    await expect(fs.rename('moved/here/mv-dst.txt', path.join(outside, 'x.txt'))).rejects.toBeInstanceOf(PathViolationError);
  });

  it('remove 优先调用注入的 trash', async () => {
    const trashed: string[] = [];
    const fs = make({ trash: async (p) => void trashed.push(p) });
    await fs.writeText('trash-me.txt', 'x');
    await fs.remove('trash-me.txt');
    expect(trashed).toEqual([path.join(ws, 'trash-me.txt')]);
    expect(await fs.stat('trash-me.txt')).not.toBeNull();
  });

  it('remove 无 trash 时直接删除（含目录）', async () => {
    const fs = make();
    await fs.writeText('rm-dir/a/b.txt', 'x');
    await fs.remove('rm-dir');
    expect(await fs.stat('rm-dir')).toBeNull();
    await expect(fs.remove('rm-dir')).rejects.toThrow();
  });

  it('不允许删除根目录本身', async () => {
    await expect(make({ trash: async () => undefined }).remove('.')).rejects.toBeInstanceOf(PathViolationError);
  });
});

describe('GuardedFs glob', () => {
  it('默认忽略 node_modules / dist / .git / coverage，返回 / 分隔的相对路径', async () => {
    const res = await make().glob('**/*.ts');
    expect(res).toEqual(['src/a.ts', 'src/deep/b.ts']);
  });

  it('支持数组模式、cwd 与 limit', async () => {
    const fs = make();
    expect(await fs.glob(['*.md', 'src/*.ts'])).toEqual(['README.md', 'src/a.ts']);
    expect(await fs.glob('**/*.ts', { cwd: 'src' })).toEqual(['a.ts', 'deep/b.ts']);
    expect(await fs.glob('**/*.ts', { limit: 1 })).toHaveLength(1);
  });

  it('dot 选项控制点文件', async () => {
    const fs = make();
    expect(await fs.glob('*')).not.toContain('.env');
    expect(await fs.glob('*', { dot: true })).toContain('.env');
  });

  it('额外 ignore', async () => {
    expect(await make({ ignore: ['deep'] }).glob('**/*.ts')).toEqual(['src/a.ts']);
  });

  it('拒绝跳出 cwd 的模式与越界的 cwd', async () => {
    const fs = make();
    await expect(fs.glob('../outside/*')).rejects.toBeInstanceOf(PathViolationError);
    await expect(fs.glob('*', { cwd: outside })).rejects.toBeInstanceOf(PathViolationError);
  });

  it.skipIf(process.platform !== 'win32')('Windows 下接受反斜杠模式', async () => {
    expect(await make().glob('src\\*.ts')).toEqual(['src/a.ts']);
  });
});
