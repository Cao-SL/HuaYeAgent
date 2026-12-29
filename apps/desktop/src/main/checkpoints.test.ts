import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
