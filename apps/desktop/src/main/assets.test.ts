import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '@huaye/storage';
import { AssetStore } from './assets';

describe('AssetStore', () => {
  let dir = '';
  let store: Store;
  let assets: AssetStore;
  const bytes = (s: string) => new TextEncoder().encode(s);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'huaye-assets-'));
    store = new Store(':memory:');
    assets = new AssetStore(dir, store);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores identical content once and keeps the file while any record uses it', async () => {
    const a = await assets.save(bytes('same'), { mimeType: 'text/plain' });
    const b = await assets.save(bytes('same'), { mimeType: 'text/plain' });
    expect(a.id).not.toBe(b.id);
    expect(a.path).toBe(b.path);
    await assets.delete(a.id);
    expect((await assets.read(b.id))?.data.toString()).toBe('same');
    await assets.delete(b.id);
    expect(existsSync(join(assets.dir, b.path))).toBe(false);
  });

  // 不排队时：删除在 unlink 完成前让出，保存看到文件还在就跳过写入，随后文件被删，新记录读不出来。
  // 这个窗口取决于线程池的时序，旧实现下这条多半也能过；它守的是「排队之后结果一定对」
  it('keeps the file when the last reference is deleted while the same content is saved again', async () => {
    const first = await assets.save(bytes('cat'), { mimeType: 'image/svg+xml', prompt: '橘猫' });
    const [, again] = await Promise.all([
      assets.delete(first.id),
      assets.save(bytes('cat'), { mimeType: 'image/svg+xml', prompt: '橘猫' }),
    ]);
    expect((await assets.read(again.id))?.data.toString()).toBe('cat');
  });

  it('recreates the directory when it was removed while the app is running', async () => {
    rmSync(assets.dir, { recursive: true, force: true });
    const saved = await assets.save(bytes('dog'), { mimeType: 'image/png' });
    expect((await assets.read(saved.id))?.data.toString()).toBe('dog');
  });

  it('keeps working after a failed operation', async () => {
    await expect(assets.delete('ast_missing')).resolves.toBeUndefined();
    const saved = await assets.save(bytes('x'), { mimeType: 'text/plain' });
    expect(await assets.read(saved.id)).not.toBeNull();
  });
});
