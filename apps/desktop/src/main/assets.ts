import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { newId, type Asset, type CanonicalMessage, type ContentBlock } from '@huaye/shared';
import type { Store } from '@huaye/storage';

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
};

export function extFor(mime: string, name?: string): string {
  if (EXT[mime]) return EXT[mime]!;
  const m = name?.match(/\.([a-z0-9]{1,8})$/i);
  return m ? m[1]!.toLowerCase() : 'bin';
}

export function kindFor(mime: string): Asset['kind'] {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.includes('presentationml')) return 'pptx';
  return 'file';
}

/** 内容寻址的资产存储：文件名为内容哈希，元数据在数据库。 */
export class AssetStore {
  readonly dir: string;

  constructor(
    dataDir: string,
    private readonly store: Store,
  ) {
    this.dir = join(dataDir, 'assets');
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
  }

  /**
   * 保存和删除排队执行。文件按内容命名，多条记录可以共用一个文件：不排队的话，
   * 「删掉最后一条引用」和「存入同样内容」交错时，新记录会指向刚被删掉的文件。
   */
  private tail: Promise<unknown> = Promise.resolve();
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  save(
    data: Uint8Array,
    meta: { mimeType: string; name?: string; conversationId?: string; prompt?: string; kind?: Asset['kind'] },
  ): Promise<Asset> {
    return this.exclusive(async () => {
      const hash = createHash('sha256').update(data).digest('hex').slice(0, 32);
      const file = `${hash}.${extFor(meta.mimeType, meta.name)}`;
      const abs = join(this.dir, file);
      if (!existsSync(abs)) {
        // 目录只在启动时建过一次；运行期间被清理工具或用户删掉的话，这里补建，不让生成结果因此丢掉
        await mkdir(this.dir, { recursive: true });
        await writeFile(abs, data);
      }
      const asset: Asset = {
        id: newId('ast'),
        kind: meta.kind ?? kindFor(meta.mimeType),
        mimeType: meta.mimeType,
        path: file,
        size: data.byteLength,
        name: meta.name,
        conversationId: meta.conversationId,
        prompt: meta.prompt,
        createdAt: Date.now(),
      };
      return this.store.addAsset(asset);
    });
  }

  absPath(asset: Asset): string {
    return join(this.dir, asset.path);
  }

  async read(id: string): Promise<{ asset: Asset; data: Buffer } | null> {
    const asset = this.store.getAsset(id);
    if (!asset) return null;
    try {
      return { asset, data: await readFile(this.absPath(asset)) };
    } catch {
      return null;
    }
  }

  delete(id: string): Promise<void> {
    return this.exclusive(async () => {
      const asset = this.store.getAsset(id);
      if (!asset) return;
      this.store.deleteAsset(id);
      // 同一内容可能被多条记录引用，只有没有引用时才删文件
      const stillUsed = this.store.listAssets({ limit: 100000 }).some((a) => a.path === asset.path);
      if (!stillUsed) await unlink(this.absPath(asset)).catch(() => undefined);
    });
  }

  /** 把消息中的 asset 引用解析为 base64，供发送给模型 */
  async resolveMessages(messages: CanonicalMessage[]): Promise<CanonicalMessage[]> {
    const cache = new Map<string, string>();
    const resolve = async (id: string): Promise<string | null> => {
      if (cache.has(id)) return cache.get(id)!;
      const r = await this.read(id);
      if (!r) return null;
      const b64 = r.data.toString('base64');
      cache.set(id, b64);
      return b64;
    };
    const mapBlock = async (b: ContentBlock): Promise<ContentBlock | null> => {
      if ((b.type === 'image' || b.type === 'file') && b.source.kind === 'asset') {
        const data = await resolve(b.source.assetId);
        if (!data) return { type: 'text', text: `[附件已丢失：${b.type === 'file' ? b.name : '图片'}]` };
        return { ...b, source: { kind: 'base64', data } };
      }
      if (b.type === 'tool_result') {
        const content = [];
        for (const c of b.content) {
          const m = await mapBlock(c);
          if (m && (m.type === 'text' || m.type === 'image')) content.push(m);
        }
        return { ...b, content };
      }
      return b;
    };
    const out: CanonicalMessage[] = [];
    for (const m of messages) {
      const content: ContentBlock[] = [];
      for (const b of m.content) {
        // 生成的媒体/PPT 只用于展示，不发送给模型
        if (b.type === 'media_output' || b.type === 'deck') continue;
        const r = await mapBlock(b);
        if (r) content.push(r);
      }
      out.push({ ...m, content });
    }
    return out;
  }
}
