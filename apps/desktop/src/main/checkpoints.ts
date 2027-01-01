import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { realpathNearest, touchesForeignHost } from '@huaye/sandbox';
import { newId, type CheckpointRecord, type GuardedFs } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { ChangeSummary, ChangeSummaryFile, CheckpointInfo } from '../shared/api';
import { mt } from './i18n';
import { countLineChanges } from './line-diff';

/** 超过这个大小只列出文件、不数行：合计会随对话频繁刷新，不值得为大文件反复读盘 */
const COUNT_MAX_BYTES = 2 * 1024 * 1024;

/** 比较的一侧：文件在哪、多大；null 表示当时不存在 */
type Side = { file: string; size: number; hash?: string } | null;

const pathKey = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

function relInside(root: string, p: string): string | null {
  const rel = relative(root, p).replace(/\\/g, '/');
  return !rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel) ? null : rel;
}

/** 相对项目根，/ 分隔；不在项目内时原样返回：`../../lib/a.ts` 这种写法看不出是哪个文件夹 */
async function relPathOf(root: string, p: string): Promise<string> {
  const literal = relInside(root, p);
  if (literal !== null) return literal;
  // 文件路径在快照前解析成了真实路径，项目根却是用户添加时的写法：
  // 根是 Windows 短路径（RUNNER~1）、映射的盘符或在链接之下时，字面上对不上，都解析成真实路径再比
  try {
    // 别的主机上的网络路径不解析：解析就会连过去，而它反正不在项目里
    if (await touchesForeignHost(p, [root])) return p;
    return relInside(await realpathNearest(root), await realpathNearest(p)) ?? p;
  } catch {
    // 目录没权限、盘已断开时解析不了；只是显示用，不该让整个列表失败
    return p;
  }
}

async function diskSide(file: string): Promise<Side> {
  try {
    const s = await stat(file);
    return s.isFile() ? { file, size: s.size } : null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw e;
  }
}

async function hashOf(side: NonNullable<Side>): Promise<string> {
  if (side.hash) return side.hash;
  const h = createHash('sha256');
  await pipeline(createReadStream(side.file), h);
  return h.digest('hex');
}

/**
 * 检查点：每轮 Agent 运行第一次修改某个文件前，保存其原始内容。
 * 回滚时把文件恢复成快照（快照中不存在的文件则删除）。
 * 局限：shell 命令造成的改动无法追踪（UI 中已说明）。
 */
export class CheckpointManager {
  private readonly blobDir: string;
  /** runId → 当前检查点 */
  private readonly active = new Map<string, CheckpointRecord>();
  private pending: Promise<void> = Promise.resolve();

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

  /**
   * 在修改 absPath 之前调用。排队执行：并行的子代理会同时改文件，
   * 不排队会为同一轮各建一份检查点，同一个文件还可能把别人改过的内容记成原样
   */
  snapshot(ctx: { conversationId: string; runId: string; projectRoot: string }, absPath: string): Promise<void> {
    const next = this.pending.then(() => this.take(ctx, absPath));
    this.pending = next.catch(() => undefined);
    return next;
  }

  private async take(ctx: { conversationId: string; runId: string; projectRoot: string }, absPath: string): Promise<void> {
    let ck = this.active.get(ctx.runId);
    const norm = pathKey(absPath);
    if (ck?.files.some((f) => pathKey(f.path) === norm)) return;
    let data: Buffer | null = null;
    try {
      data = await readFile(absPath);
    } catch (e) {
      // 只有确实不存在才能记成 null：撤销时 null 会删除文件。
      // 被占用、没权限时宁可让这次修改失败，也不能留下一条「撤销 = 删除」的错误记录
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const blob = data && (await this.saveBlob(data));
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

  /** 会话里有文件改动的检查点；relFiles 与 files 按下标对应 */
  async list(conversationId: string): Promise<CheckpointInfo[]> {
    const all = this.store.listCheckpoints(conversationId).filter((c) => c.files.length > 0);
    return Promise.all(
      all.map(async (c) => ({
        ...c,
        relFiles: await Promise.all(c.files.map(async (f) => (await relPathOf(c.projectRoot, f.path)).replace(/\\/g, '/'))),
      })),
    );
  }

  /** 会话（或其中一轮）的改动合计，口径见 HuayeApi.checkpoints.summary */
  async summary(conversationId: string, runId?: string): Promise<ChangeSummary> {
    // 按列表顺序而不是 createdAt 判断先后：同一毫秒内可能有两个检查点
    const all = this.store.listCheckpoints(conversationId);
    const firsts = new Map<string, { path: string; blob: string | null; root: string }>();
    let last = -1;
    all.forEach((ck, i) => {
      if (runId !== undefined && ck.runId !== runId) return;
      last = i;
      for (const f of ck.files) {
        const key = pathKey(f.path);
        if (!firsts.has(key)) firsts.set(key, { path: f.path, blob: f.blob, root: ck.projectRoot });
      }
    });
    // 这一轮之后又被改过的文件，下一次修改前的快照就是这一轮结束时的内容
    const nexts = new Map<string, string | null>();
    if (runId !== undefined) {
      for (const ck of all.slice(last + 1)) {
        for (const f of ck.files) {
          const key = pathKey(f.path);
          if (!nexts.has(key)) nexts.set(key, f.blob);
        }
      }
    }

    const out: ChangeSummary = { files: [], added: 0, removed: 0 };
    for (const [key, f] of firsts) {
      const next = nexts.get(key);
      const change = await this.compare(f.blob, next === undefined ? () => diskSide(f.path) : () => this.blobSide(next));
      if (!change) continue;
      out.files.push({ path: f.path, relPath: await relPathOf(f.root, f.path), ...change });
      out.added += change.added;
      out.removed += change.removed;
    }
    return out;
  }

  private async blobSide(hash: string | null): Promise<Side> {
    if (hash === null) return null;
    const file = this.blobPath(hash);
    return { file, size: (await stat(file)).size, hash };
  }

  /** 内容相同返回 null */
  private async compare(
    beforeBlob: string | null,
    loadAfter: () => Promise<Side>,
  ): Promise<Pick<ChangeSummaryFile, 'added' | 'removed' | 'status'> | null> {
    try {
      const before = await this.blobSide(beforeBlob);
      const after = await loadAfter();
      if (!before && !after) return null;
      if (before && after && before.size === after.size && (await hashOf(before)) === (await hashOf(after))) return null;
      const status = !before ? 'added' : !after ? 'deleted' : 'modified';
      if (Math.max(before?.size ?? 0, after?.size ?? 0) > COUNT_MAX_BYTES) return { status, added: 0, removed: 0 };
      const [a, b] = await Promise.all([before, after].map((s) => (s ? readFile(s.file) : Buffer.alloc(0))));
      if (a!.includes(0) || b!.includes(0)) return { status, added: 0, removed: 0 };
      return { status, ...countLineChanges(a!.toString('utf8'), b!.toString('utf8')) };
    } catch {
      // 单个文件读不了（被占用、没权限、快照丢失）不该让整个合计失败；它确实被改过，照样列出，只是数不出行数
      return { status: beforeBlob === null ? 'added' : 'modified', added: 0, removed: 0 };
    }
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
