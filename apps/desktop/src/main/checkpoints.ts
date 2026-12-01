import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { newId, type CheckpointRecord, type GuardedFs } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import { mt } from './i18n';

/**
 * 检查点：每轮 Agent 运行第一次修改某个文件前，保存其原始内容。
 * 回滚时把文件恢复成快照（快照中不存在的文件则删除）。
 * 局限：shell 命令造成的改动无法追踪（UI 中已说明）。
 */
export class CheckpointManager {
  private readonly blobDir: string;
  /** runId → 当前检查点 */
  private readonly active = new Map<string, CheckpointRecord>();

  constructor(
    dataDir: string,
    private readonly store: Store,
  ) {
    this.blobDir = join(dataDir, 'checkpoints');
    if (!existsSync(this.blobDir)) mkdirSync(this.blobDir, { recursive: true });
  }

  private async saveBlob(data: Buffer): Promise<string> {
    const hash = createHash('sha256').update(data).digest('hex');
    const p = join(this.blobDir, hash.slice(0, 2), hash);
    if (!existsSync(p)) {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data);
    }
    return hash;
  }

  private blobPath(hash: string): string {
    return join(this.blobDir, hash.slice(0, 2), hash);
  }

  /** 在修改 absPath 之前调用 */
  async snapshot(ctx: { conversationId: string; runId: string; projectRoot: string }, absPath: string): Promise<void> {
    let ck = this.active.get(ctx.runId);
    const norm = process.platform === 'win32' ? absPath.toLowerCase() : absPath;
    if (ck?.files.some((f) => (process.platform === 'win32' ? f.path.toLowerCase() : f.path) === norm)) return;
    let blob: string | null = null;
    try {
      blob = await this.saveBlob(await readFile(absPath));
    } catch {
      blob = null;
    }
    if (!ck) {
      ck = {
        id: newId('ckpt'),
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        projectRoot: ctx.projectRoot,
        files: [],
        createdAt: Date.now(),
      };
      this.active.set(ctx.runId, ck);
      ck.files.push({ path: absPath, blob });
      this.store.addCheckpoint(ck);
    } else {
      ck.files.push({ path: absPath, blob });
      this.store.updateCheckpointFiles(ck.id, ck.files);
    }
  }

  endRun(runId: string): void {
    this.active.delete(runId);
  }

  /** 撤销该检查点以及其后所有检查点的改动 */
  async revert(checkpointId: string): Promise<{ restored: number }> {
    const target = this.findCheckpoint(checkpointId);
    if (!target) throw new Error(mt('error.checkpointMissing'));
    const all = this.store.listCheckpoints(target.conversationId).filter((c) => c.createdAt >= target.createdAt);
    // 从新到旧依次恢复，最终每个文件回到最早快照的状态
    let restored = 0;
    for (const ck of all.reverse()) {
      for (const f of ck.files) {
        if (f.blob) {
          await mkdir(dirname(f.path), { recursive: true });
          await writeFile(f.path, await readFile(this.blobPath(f.blob)));
        } else {
          await rm(f.path, { force: true });
        }
        restored++;
      }
      this.store.deleteCheckpoint(ck.id);
    }
    return { restored };
  }

  async diff(checkpointId: string, absPath: string): Promise<{ before: string; after: string }> {
    const ck = this.findCheckpoint(checkpointId);
    const f = ck?.files.find((x) => x.path === absPath);
    const before = f?.blob ? (await readFile(this.blobPath(f.blob))).toString('utf8') : '';
    const after = await readFile(absPath, 'utf8').catch(() => '');
    return { before, after };
  }

  private findCheckpoint(id: string): CheckpointRecord | undefined {
    const row = this.store.db.prepare('SELECT conversation_id FROM checkpoints WHERE id = ?').get(id) as
      | { conversation_id: string }
      | undefined;
    if (!row) return undefined;
    return this.store.listCheckpoints(row.conversation_id).find((c) => c.id === id);
  }

  /** 包装 GuardedFs：写入/删除/重命名前自动快照 */
  wrapFs(fs: GuardedFs, ctx: { conversationId: string; runId: string; projectRoot: string }): GuardedFs {
    const snap = async (p: string) => this.snapshot(ctx, await fs.resolve(p, 'write'));
    return {
      get cwd() {
        return fs.cwd;
      },
      resolve: (p, m) => fs.resolve(p, m),
      readText: (p) => fs.readText(p),
      readBytes: (p) => fs.readBytes(p),
      stat: (p) => fs.stat(p),
      list: (p) => fs.list(p),
      glob: (p, o) => fs.glob(p, o),
      mkdir: (p) => fs.mkdir(p),
      writeText: async (p, c) => {
        await snap(p);
        return fs.writeText(p, c);
      },
      writeBytes: async (p, d) => {
        await snap(p);
        return fs.writeBytes(p, d);
      },
      remove: async (p) => {
        await snap(p);
        return fs.remove(p);
      },
      rename: async (a, b) => {
        await snap(a);
        await snap(b);
        return fs.rename(a, b);
      },
    };
  }
}
