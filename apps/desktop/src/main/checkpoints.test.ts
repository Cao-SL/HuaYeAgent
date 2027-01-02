import { execSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuardedFs } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { CheckpointManager } from './checkpoints';

let dir: string;
let root: string;
let store: Store;
let ck: CheckpointManager;
const C = 'cnv_1';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-ckpt-'));
  root = join(dir, 'app');
  await mkdir(join(root, 'src'), { recursive: true });
  store = new Store(':memory:');
  ck = new CheckpointManager(join(dir, 'data'), store);
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const abs = (p: string) => join(root, p);
/** 模拟一次工具写入：先快照再落盘；content 为 null 表示删除 */
async function change(runId: string, p: string, content: string | Buffer | null, conversationId = C): Promise<void> {
  await ck.snapshot({ conversationId, runId, projectRoot: root }, abs(p));
  if (content === null) await rm(abs(p));
  else await writeFile(abs(p), content);
}

describe('CheckpointManager.snapshot', () => {
  const ctx = { conversationId: C, runId: 'r1', projectRoot: '' };

  it('原本不存在的文件撤销时删除，存在的恢复', async () => {
    await writeFile(abs('old.txt'), 'old\n');
    await change('r1', 'old.txt', 'x\n');
    await change('r1', 'new.txt', 'x\n');
    await ck.revert(store.listCheckpoints(C)[0]!.id);
    expect(await readFile(abs('old.txt'), 'utf8')).toBe('old\n');
    expect(existsSync(abs('new.txt'))).toBe(false);
  });

  it('同一轮里同时改几个文件（并行的子代理）：只有一份检查点，同一个文件只记最早的内容', async () => {
    await writeFile(abs('a.txt'), 'old\n');
    await Promise.all([...['a.txt', 'b.txt', 'c.txt'].map((p) => change('r1', p, 'x\n')), change('r1', 'a.txt', 'y\n')]);
    const all = store.listCheckpoints(C);
    expect(all).toHaveLength(1);
    expect(all[0]!.files.map((f) => basename(f.path)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    await ck.revert(all[0]!.id);
    expect(await readFile(abs('a.txt'), 'utf8')).toBe('old\n');
    expect(existsSync(abs('b.txt'))).toBe(false);
  });

  it('读不了时报错，不记成「原本不存在」；经包装的写入也不会执行', async () => {
    // 目录读不出内容（EISDIR），效果与文件被占用、没权限一样，但在各系统上都能稳定复现
    await expect(ck.snapshot(ctx, abs('src'))).rejects.toThrow(/EISDIR|EPERM|EACCES/);
    expect(store.listCheckpoints(C)).toEqual([]);

    const writeText = vi.fn(async () => undefined);
    const fs = ck.wrapFs({ resolve: async (p: string) => p, writeText } as unknown as GuardedFs, ctx);
    await expect(fs.writeText(abs('src'), 'x')).rejects.toThrow();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe('CheckpointManager.summary', () => {
  it('没有检查点时为空', async () => {
    expect(await ck.summary(C)).toEqual({ files: [], added: 0, removed: 0 });
    expect(await ck.summary(C, 'nope')).toEqual({ files: [], added: 0, removed: 0 });
  });

  it('新增、修改、删除', async () => {
    await writeFile(abs('src/mod.ts'), 'a\nb\nc\n');
    await writeFile(abs('old.txt'), '1\n2\n');
    await change('r1', 'src/new.ts', 'x\ny\nz\n');
    await change('r1', 'src/mod.ts', 'a\nB\nc\nd\n');
    await change('r1', 'old.txt', null);
    expect(await ck.summary(C)).toEqual({
      files: [
        { path: abs('src/new.ts'), relPath: 'src/new.ts', added: 3, removed: 0, status: 'added' },
        { path: abs('src/mod.ts'), relPath: 'src/mod.ts', added: 2, removed: 1, status: 'modified' },
        { path: abs('old.txt'), relPath: 'old.txt', added: 0, removed: 2, status: 'deleted' },
      ],
      added: 5,
      removed: 3,
    });
  });

  it('跨多轮取最早的内容；给 runId 时只算那一轮', async () => {
    await writeFile(abs('a.txt'), '1\n');
    await writeFile(abs('b.txt'), 'b\n');
    await change('r1', 'a.txt', '1\n2\n');
    await change('r2', 'b.txt', 'b\nb2\n');
    await change('r3', 'a.txt', '1\n2\n3\n4\n');

    const all = await ck.summary(C);
    expect(all.files.map((f) => [f.relPath, f.added, f.removed])).toEqual([
      ['a.txt', 3, 0],
      ['b.txt', 1, 0],
    ]);
    expect(await ck.summary(C, 'r1')).toMatchObject({ files: [{ relPath: 'a.txt' }], added: 1, removed: 0 });
    expect(await ck.summary(C, 'r2')).toMatchObject({ files: [{ relPath: 'b.txt' }], added: 1, removed: 0 });
    expect(await ck.summary(C, 'r3')).toMatchObject({ files: [{ relPath: 'a.txt' }], added: 2, removed: 0 });
  });

  it('这一轮删掉、下一轮又建回来：那一轮仍算删除', async () => {
    await writeFile(abs('a.txt'), '1\n');
    await change('r1', 'a.txt', null);
    await change('r2', 'a.txt', '1\n2\n');
    expect((await ck.summary(C, 'r1')).files).toMatchObject([{ status: 'deleted', added: 0, removed: 1 }]);
    expect((await ck.summary(C, 'r2')).files).toMatchObject([{ status: 'added', added: 2, removed: 0 }]);
    expect((await ck.summary(C)).files).toMatchObject([{ status: 'modified', added: 1, removed: 0 }]);
  });

  it('改回原样、建了又删的不计入', async () => {
    await writeFile(abs('a.txt'), 'same\n');
    await change('r1', 'a.txt', 'diff\n');
    await change('r2', 'a.txt', 'same\n');
    await change('r1', 'tmp.txt', 'x\n');
    await rm(abs('tmp.txt'));
    expect(await ck.summary(C)).toEqual({ files: [], added: 0, removed: 0 });
  });

  it('二进制和超过 2 MB 的文件只列出、不数行；大文件内容没变则不列', async () => {
    const big = 'line\n'.repeat(500_000);
    await writeFile(abs('same.txt'), big);
    await change('r1', 'logo.png', Buffer.from([1, 0, 2, 10, 3]));
    await change('r1', 'big.txt', big);
    await change('r1', 'same.txt', big);
    expect(await ck.summary(C)).toEqual({
      files: [
        { path: abs('logo.png'), relPath: 'logo.png', added: 0, removed: 0, status: 'added' },
        { path: abs('big.txt'), relPath: 'big.txt', added: 0, removed: 0, status: 'added' },
      ],
      added: 0,
      removed: 0,
    });
  });

  it('项目外的文件 relPath 用绝对路径；快照丢失的文件照样列出，不影响其他文件', async () => {
    await writeFile(abs('lost.txt'), 'only here\n');
    await change('r1', '../outside.txt', 'x\n');
    await change('r1', 'lost.txt', 'y\n');
    await rm(join(dir, 'data', 'checkpoints'), { recursive: true });
    expect((await ck.summary(C)).files).toEqual([
      { path: abs('../outside.txt'), relPath: abs('../outside.txt'), added: 1, removed: 0, status: 'added' },
      { path: abs('lost.txt'), relPath: 'lost.txt', added: 0, removed: 0, status: 'modified' },
    ]);
  });

  it('不算别的会话的改动', async () => {
    await change('r1', 'a.txt', 'x\n', 'cnv_2');
    expect((await ck.summary(C)).files).toEqual([]);
  });
});

describe('相对路径：项目根与文件路径写法不同，但指向同一位置', () => {
  /** 与真实运行一致：根是用户添加时的写法，文件是解析后的真实路径 */
  async function touch(projectRoot: string, file: string): Promise<void> {
    await ck.snapshot({ conversationId: C, runId: 'r1', projectRoot }, file);
    await writeFile(file, 'x\n');
  }
  const rels = async (): Promise<{ list: string[]; summary: string[] }> => ({
    list: (await ck.list(C)).flatMap((c) => c.relFiles),
    summary: (await ck.summary(C)).files.map((f) => f.relPath),
  });
  const real = (p: string) => join(realpathSync.native(root), p);
  const inSrc = { list: ['src/a.ts'], summary: ['src/a.ts'] };

  it('根在目录联接（符号链接）之下；文件后来被删掉也算得出', async () => {
    const link = join(dir, 'link');
    await symlink(root, link, 'junction');
    await touch(link, real('src/a.ts'));
    await writeFile(real('src/gone.ts'), 'x\n');
    await ck.snapshot({ conversationId: C, runId: 'r1', projectRoot: link }, real('src/gone.ts'));
    await rm(real('src/gone.ts'));
    expect(await rels()).toEqual({ list: ['src/a.ts', 'src/gone.ts'], summary: ['src/a.ts', 'src/gone.ts'] });
  });

  it('根与文件在同一个链接下写法相反：文件是链接写法、根是真实路径', async () => {
    const link = join(dir, 'link');
    await symlink(root, link, 'junction');
    await touch(realpathSync.native(root), join(link, 'src', 'a.ts'));
    expect(await rels()).toEqual(inSrc);
  });

  it.runIf(process.platform === 'win32')('Windows：大小写、斜杠方向、结尾分隔符不同', async () => {
    await touch(`${realpathSync.native(root).toUpperCase().replace(/\\/g, '/')}/`, real('src/a.ts'));
    expect(await rels()).toEqual(inSrc);
  });

  it.runIf(process.platform === 'win32')('Windows：根是 8.3 短路径', async (t) => {
    const long = join(dir, 'a long project name');
    await mkdir(join(long, 'src'), { recursive: true });
    const short = shortPath(long);
    // 盘上可以关掉短名生成，此时拿到的仍是长路径
    if (!/~\d/.test(basename(short))) return t.skip();
    await touch(short, join(realpathSync.native(long), 'src', 'a.ts'));
    expect(await rels()).toEqual(inSrc);
  });

  it('链接之下的根，项目外的文件仍给完整路径；名字以 .. 开头的文件算项目内', async () => {
    const link = join(dir, 'link');
    await symlink(root, link, 'junction');
    const outside = join(realpathSync.native(dir), 'outside.txt');
    await touch(link, outside);
    await touch(link, real('..notes.txt'));
    expect(await rels()).toEqual({ list: [outside.replace(/\\/g, '/'), '..notes.txt'], summary: [outside, '..notes.txt'] });
  });
});

/** cmd 的 %~s 给出短路径；经环境变量传入，免得和命令本身的引号混在一起 */
function shortPath(p: string): string {
  return execSync('for %I in ("%HUAYE_P%") do @echo %~sI', { encoding: 'utf8', env: { ...process.env, HUAYE_P: p } }).trim();
}
