import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isWithin, parseLocalHref, planLocalLink } from './local-link';

describe('parseLocalHref', () => {
  it('decodes relative and absolute paths written by markdown', () => {
    expect(parseLocalHref('%E6%B1%87%E6%8A%A5.pptx')).toBe('汇报.pptx');
    expect(parseLocalHref('C:%5CUsers%5Ca%5Cx%201.txt')).toBe('C:\\Users\\a\\x 1.txt');
    expect(parseLocalHref('C:/Users/x.txt')).toBe('C:/Users/x.txt');
    expect(parseLocalHref('./out/x.md#L3')).toBe('./out/x.md');
    expect(parseLocalHref('/home/a/x.txt')).toBe('/home/a/x.txt');
  });

  it('converts file URLs', () => {
    const p = join(tmpdir(), 'a b.txt');
    expect(parseLocalHref(pathToFileURL(p).href)).toBe(p);
  });

  it('ignores web links, other schemes and anchors', () => {
    for (const h of ['https://example.com/a.txt', 'mailto:a@b.c', 'javascript:alert(1)', 'vscode://x', '#top', '//cdn/x.js', '', '  ']) {
      expect(parseLocalHref(h)).toBeNull();
    }
  });
});

describe('isWithin', () => {
  it('treats ..-prefixed names inside the root as inside', () => {
    const root = join(tmpdir(), 'r');
    expect(isWithin(root, join(root, '..x', 'a'))).toBe(true);
    expect(isWithin(root, root)).toBe(true);
    expect(isWithin(root, join(root, '..', 'other'))).toBe(false);
  });
});

describe('planLocalLink', () => {
  let dir: string;
  let project: string;
  let workspace: string;
  let outside: string;

  beforeAll(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'huaye-link-')));
    project = join(dir, 'proj');
    workspace = join(dir, 'ws');
    outside = join(dir, 'elsewhere');
    for (const d of [join(project, 'src'), workspace, outside]) mkdirSync(d, { recursive: true });
    writeFileSync(join(project, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(project, 'run.bat'), '@echo off\n');
    writeFileSync(join(project, 'report.pdf'), '%PDF-1.4\n');
    writeFileSync(join(project, 'deck.pptx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
    writeFileSync(join(workspace, '汇报.pptx'), Buffer.from([0x50, 0x4b, 0x00]));
    writeFileSync(join(workspace, 'notes.txt'), 'hello');
    writeFileSync(join(workspace, 'setup.exe'), Buffer.from([0x4d, 0x5a, 0x00]));
    writeFileSync(join(outside, 'secret.txt'), 'x');
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.runIf(process.platform === 'win32')('ignores links to another host without touching it', async () => {
    const started = Date.now();
    // .invalid 永远解析不出来：真去连的话每个都要等几秒才失败
    for (const href of ['\\\\huaye-test.invalid\\share\\a.txt', '//huaye-test.invalid/share/a.txt', 'file://huaye-test.invalid/share/a.txt']) {
      expect(await planLocalLink(href, { projectRoot: project, workspace })).toEqual({ kind: 'ignored' });
    }
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('opens project text files in the panel, scripts included', async () => {
    expect(await planLocalLink('src/a.ts', { projectRoot: project, workspace })).toMatchObject({ kind: 'panel', rel: 'src/a.ts' });
    expect(await planLocalLink(join(project, 'run.bat'), { projectRoot: project, workspace })).toMatchObject({ kind: 'panel', rel: 'run.bat' });
  });

  it('opens Word and Excel files of the project in the panel, which previews their content', async () => {
    for (const name of ['合同.docx', 'sales.XLSX']) {
      writeFileSync(join(project, name), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
      expect(await planLocalLink(join(project, name), { projectRoot: project, workspace })).toMatchObject({ kind: 'panel', rel: name });
    }
    // 项目之外的面板打不开，照旧交给默认程序
    writeFileSync(join(workspace, 'a.docx'), Buffer.from([0x50, 0x4b, 0x00]));
    expect(await planLocalLink('a.docx', { workspace })).toMatchObject({ kind: 'open' });
  });

  it('hands documents and binaries to the default app', async () => {
    expect(await planLocalLink('report.pdf', { projectRoot: project, workspace })).toMatchObject({ kind: 'open' });
    expect(await planLocalLink('deck.pptx', { projectRoot: project, workspace })).toMatchObject({ kind: 'open' });
    expect(await planLocalLink('%E6%B1%87%E6%8A%A5.pptx', { workspace })).toMatchObject({ kind: 'open' });
    // 没有项目时文本文件也交给默认程序（文件面板需要项目）
    expect(await planLocalLink('notes.txt', { workspace })).toMatchObject({ kind: 'open' });
  });

  it('only reveals executables, directories and files outside the working roots', async () => {
    expect(await planLocalLink('setup.exe', { workspace })).toMatchObject({ kind: 'reveal' });
    expect(await planLocalLink('src', { projectRoot: project, workspace })).toMatchObject({ kind: 'reveal' });
    expect(await planLocalLink(join(outside, 'secret.txt'), { projectRoot: project, workspace })).toMatchObject({ kind: 'reveal' });
    expect(await planLocalLink('../elsewhere/secret.txt', { workspace })).toMatchObject({ kind: 'reveal' });
  });

  it('in a remote project only opens what lives in the local workspace', async () => {
    // 生成的 PPT 在本机的会话工作目录里，照常打开
    expect(await planLocalLink('汇报.pptx', { workspace, remote: true })).toEqual({ kind: 'open', abs: join(workspace, '汇报.pptx') });
    // 指向远程文件的：本机上没有，或者碰巧有个同名的，都不碰
    expect(await planLocalLink('src/missing.ts', { workspace, remote: true })).toEqual({ kind: 'remote' });
    expect(await planLocalLink(join(outside, 'secret.txt'), { workspace, remote: true })).toEqual({ kind: 'remote' });
    expect(await planLocalLink('https://example.com', { workspace, remote: true })).toEqual({ kind: 'ignored' });
  });

  it('reports missing files and ignores non-local links', async () => {
    expect(await planLocalLink('nope.txt', { workspace })).toEqual({ kind: 'missing', abs: join(workspace, 'nope.txt'), path: 'nope.txt' });
    expect(await planLocalLink('https://example.com', { workspace })).toEqual({ kind: 'ignored' });
  });
});
