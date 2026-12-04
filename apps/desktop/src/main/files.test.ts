import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { searchFiles } from './files';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'huaye-search-'));
  mkdirSync(join(root, 'src', 'api'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'apixyz'), { recursive: true });
  writeFileSync(join(root, 'src', 'api', 'client.ts'), '');
  writeFileSync(join(root, 'readme.md'), '');
  return root;
}

describe('searchFiles', () => {
  it('returns folders with a trailing slash alongside files', async () => {
    const r = await searchFiles(fixture(), 'api');
    expect(r).toContain('src/api/');
    expect(r).toContain('src/api/client.ts');
    // 忽略目录本身和其中内容都不出现
    expect(r.some((p) => p.includes('node_modules'))).toBe(false);
  });

  it('matches a query that ends with a slash', async () => {
    expect(await searchFiles(fixture(), 'src/')).toContain('src/');
  });

  it('keeps exact file-name matches (they score below zero)', async () => {
    expect((await searchFiles(fixture(), 'client.ts'))[0]).toBe('src/api/client.ts');
  });

  it('lists top-level entries first for an empty query', async () => {
    const r = await searchFiles(fixture(), '');
    expect(r.slice(0, 2).sort()).toEqual(['readme.md', 'src/']);
  });
});
