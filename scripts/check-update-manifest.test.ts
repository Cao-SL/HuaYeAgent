import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkUpdateManifests, manifestRefs } from './check-update-manifest.mjs';

const yml = (file: string) => `version: 0.1.1
files:
  - url: ${file}
    sha512: abc==
    size: 123
path: ${file}
sha512: abc==
releaseDate: '2026-12-01T00:00:00.000Z'
`;

describe('check-update-manifest', () => {
  let dir = '';
  const setup = (files: Record<string, string>) => {
    dir = mkdtempSync(join(tmpdir(), 'huaye-manifest-'));
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    return dir;
  };
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('extracts url / path refs, de-duplicated and unquoted', () => {
    expect(manifestRefs(yml('HuaYe-Agent-0.1.1-setup.exe'))).toEqual(['HuaYe-Agent-0.1.1-setup.exe']);
    expect(manifestRefs(`files:\n  - url: 'a b.zip'\n  - url: "c.zip"\npath: a b.zip\n`)).toEqual([
      'a b.zip',
      'c.zip',
    ]);
  });

  it('passes when every referenced file exists and has no spaces', () => {
    const d = setup({
      'latest.yml': yml('HuaYe-Agent-0.1.1-setup.exe'),
      'HuaYe-Agent-0.1.1-setup.exe': '',
      'latest-mac.yml': yml('HuaYe-Agent-0.1.1-arm64-mac.zip'),
      'HuaYe-Agent-0.1.1-arm64-mac.zip': '',
    });
    expect(checkUpdateManifests(d)).toEqual([]);
  });

  // v0.1.0 的实际情况：productName 带空格，yml 写的是短横线名，产物目录里却是空格名
  it('flags names with spaces and refs missing from the output dir', () => {
    const d = setup({
      'latest.yml': yml('HuaYe Agent-0.1.0-setup.exe'),
      'HuaYe Agent-0.1.0-setup.exe': '',
      'latest-mac.yml': yml('HuaYe-Agent-0.1.0-mac.zip'),
    });
    const problems = checkUpdateManifests(d);
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/latest\.yml：「HuaYe Agent-0\.1\.0-setup\.exe」含空格/);
    expect(problems.join('\n')).toMatch(
      /latest-mac\.yml：引用的「HuaYe-Agent-0\.1\.0-mac\.zip」不在产物目录里/,
    );
  });

  it('fails when there is no manifest at all', () => {
    expect(checkUpdateManifests(setup({ 'a.exe': '' }))).toEqual([
      expect.stringMatching(/没有 latest\*\.yml/),
    ]);
    expect(checkUpdateManifests(join(tmpdir(), 'huaye-no-such-dir-xyz'))).toEqual([
      expect.stringMatching(/不存在/),
    ]);
  });
});
