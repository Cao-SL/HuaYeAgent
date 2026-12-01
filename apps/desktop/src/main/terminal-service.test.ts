import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureSpawnHelperExecutable } from './terminal-service';

function fakeNodePty(base: string): { entry: string; helper: string } {
  const root = join(base, 'node_modules', 'node-pty');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'prebuilds', 'darwin-arm64'), { recursive: true });
  const helper = join(root, 'prebuilds', 'darwin-arm64', 'spawn-helper');
  writeFileSync(helper, '');
  return { entry: join(root, 'lib', 'index.js'), helper };
}

describe('ensureSpawnHelperExecutable', () => {
  it('没有 spawn-helper 时什么也不做', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-'));
    expect(ensureSpawnHelperExecutable(join(dir, 'lib', 'index.js'), 'darwin', 'arm64')).toEqual([]);
  });

  // Windows 不区分可执行位，只能在 macOS / Linux（CI）上验证
  it.skipIf(process.platform === 'win32')('补上缺失的可执行位；asar 路径映射到 app.asar.unpacked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-'));
    const unpacked = join(dir, 'app.asar.unpacked');
    const { helper } = fakeNodePty(unpacked);
    chmodSync(helper, 0o644);
    const asarEntry = join(dir, 'app.asar', 'node_modules', 'node-pty', 'lib', 'index.js');
    expect(ensureSpawnHelperExecutable(asarEntry, 'darwin', 'arm64')).toEqual([helper]);
    expect(statSync(helper).mode & 0o111).toBe(0o111);
    expect(ensureSpawnHelperExecutable(asarEntry, 'darwin', 'arm64')).toEqual([]);
  });
});
