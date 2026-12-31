import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sandbox from '@huaye/sandbox';
import type { ApprovalRequest } from '@huaye/shared';
import {
  createEntry,
  listDir,
  parseFileUrl,
  previewMime,
  readApprovalTarget,
  readProjectFile,
  readProjectPdf,
  renameEntry,
  resolveInProject,
  searchFiles,
  writeProjectFile,
} from './files';

// 只为了能看到解析过哪些路径、能模拟解析失败，实现还是原来的
vi.mock('@huaye/sandbox', async (load) => {
  const real = await load<typeof sandbox>();
  return { ...real, realpathNearest: vi.fn(real.realpathNearest) };
});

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

describe('huaye-file 协议', () => {
  it('只放行图片类型（大小写不敏感）', () => {
    expect(previewMime('a/b/photo.PNG')).toBe('image/png');
    expect(previewMime('x.jpeg')).toBe('image/jpeg');
    expect(previewMime('logo.svg')).toBe('image/svg+xml');
    expect(previewMime('secret.env')).toBeUndefined();
    expect(previewMime('index.html')).toBeUndefined();
    expect(previewMime('doc.pdf')).toBeUndefined();
    expect(previewMime('noext')).toBeUndefined();
  });

  it('解析项目 id 与相对路径，保留大小写与编码字符', () => {
    expect(parseFileUrl('huaye-file://local/Ab12/docs/%E5%9B%BE%20%E7%89%87.png')).toEqual({
      projectId: 'Ab12',
      path: 'docs/图 片.png',
    });
  });

  it('拒绝格式不对的地址', () => {
    expect(parseFileUrl('huaye-file://other/p/a.png')).toBeNull();
    expect(parseFileUrl('huaye-asset://local/p/a.png')).toBeNull();
    expect(parseFileUrl('huaye-file://local/p')).toBeNull();
    expect(parseFileUrl('huaye-file://local/p/%E0%A4%A')).toBeNull();
    expect(parseFileUrl('not a url')).toBeNull();
  });

  it('URL 里的 .. 在解析阶段就被规范化，不会越出项目', () => {
    const r = parseFileUrl('huaye-file://local/p/../../etc/passwd.png');
    expect(r?.projectId).not.toBe('..');
    // 规范化后项目 id 段被吃掉，剩下的路径交给 resolveInProject 再校验一次
    expect(r === null || !r.path.includes('..')).toBe(true);
  });
});

describe('readProjectPdf', () => {
  it('读取项目内 PDF，拒绝非 PDF 与项目外路径', async () => {
    const root = fixture();
    writeFileSync(join(root, 'a.pdf'), '%PDF-1.4');
    expect(new TextDecoder().decode(await readProjectPdf(root, 'a.pdf'))).toBe('%PDF-1.4');
    await expect(readProjectPdf(root, 'readme.md')).rejects.toThrow();
    await expect(readProjectPdf(root, '../outside.pdf')).rejects.toThrow();
  });
});

describe('readApprovalTarget', () => {
  const request = (action: Partial<ApprovalRequest['action']>): ApprovalRequest => ({
    id: 'r1',
    runId: 'run',
    conversationId: 'c1',
    callId: 'call',
    reason: '',
    action: { tool: 'write_file', kind: 'write', summary: '', ...action } as ApprovalRequest['action'],
  });

  it('读出待批准的写入要覆盖的文件，文件在项目之外也可以', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'huaye-extra-'));
    writeFileSync(join(outside, 'note.txt'), '旧内容\n');
    await expect(readApprovalTarget(request({ paths: [join(outside, 'note.txt')] }))).resolves.toMatchObject({ content: '旧内容\n', binary: false });
  });

  it('文件还不存在时返回 null，审批卡据此当作新建；所在文件夹也不存在时一样', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'huaye-extra-'));
    await expect(readApprovalTarget(request({ paths: [join(outside, 'new.txt')] }))).resolves.toBeNull();
    await expect(readApprovalTarget(request({ paths: [join(outside, 'new-dir', 'new.txt')] }))).resolves.toBeNull();
  });

  it('读不了的目标仍然报错，不当成新文件', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'huaye-extra-'));
    await expect(readApprovalTarget(request({ paths: [outside] }))).rejects.toThrow();
  });

  it('只认正在等批准的写入：审批不存在、不是写入、路径不是绝对路径都拒绝', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'huaye-extra-'));
    writeFileSync(join(outside, 'note.txt'), 'x');
    await expect(readApprovalTarget(undefined)).rejects.toThrow();
    await expect(readApprovalTarget(request({ kind: 'read', paths: [join(outside, 'note.txt')] }))).rejects.toThrow();
    await expect(readApprovalTarget(request({ paths: ['note.txt'] }))).rejects.toThrow();
    await expect(readApprovalTarget(request({}))).rejects.toThrow();
  });
});

describe('项目内路径的越界检查', () => {
  let dir: string;
  let root: string;
  let link: string;
  const OUTSIDE = '路径不在项目内';

  beforeEach(() => {
    // 临时目录本身可能就是短路径或在链接之下，先换成真实路径，下面各种写法才分得清
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'huaye-inside-')));
    root = join(dir, 'a long project name');
    link = join(dir, 'link');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(root, 'src', 'a.ts'), 'inside');
    writeFileSync(join(dir, 'outside', 'secret.txt'), 'secret');
    symlinkSync(root, link, 'junction');
    vi.mocked(sandbox.realpathNearest).mockClear();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const read = async (r: string, p: string): Promise<string> => (await readProjectFile(r, p)).content;

  it('根在链接之下、文件是真实路径，或者反过来，都读得到', async () => {
    expect(await read(link, join(root, 'src', 'a.ts'))).toBe('inside');
    expect(await read(root, join(link, 'src', 'a.ts'))).toBe('inside');
  });

  it.runIf(process.platform === 'win32')('Windows：根是 8.3 短路径、文件是长路径，或者反过来，都读得到', async (t) => {
    const short = shortPath(root);
    // 盘上可以关掉短名生成，此时拿到的仍是长路径
    if (!/~\d/.test(basename(short))) return t.skip();
    expect(await read(short, join(root, 'src', 'a.ts'))).toBe('inside');
    expect(await read(root, join(short, 'src', 'a.ts'))).toBe('inside');
  });

  it('写入、新建、改名、列目录同样认得另一种写法，落在同一个项目里', async () => {
    await writeProjectFile(link, join(root, 'src', 'a.ts'), 'new');
    await createEntry(link, join(root, 'made', 'b.ts'), 'file');
    await renameEntry(link, join(root, 'made', 'b.ts'), join(root, 'made', 'c.ts'));
    expect(readFileSync(join(root, 'src', 'a.ts'), 'utf8')).toBe('new');
    expect(existsSync(join(root, 'made', 'c.ts'))).toBe(true);
    // 返回的路径相对项目根，不能带出另一种写法
    expect(await listDir(link, join(root, 'src'))).toEqual([{ name: 'a.ts', path: 'src/a.ts', type: 'file' }]);
  });

  it('名字以 .. 开头的文件在项目内', async () => {
    writeFileSync(join(root, '..notes.txt'), 'n');
    expect(resolveInProject(root, '..notes.txt')).toBe(join(root, '..notes.txt'));
    expect(await read(root, '..notes.txt')).toBe('n');
    expect(await read(link, join(root, '..notes.txt'))).toBe('n');
  });

  it('项目外的路径仍然拒绝：绝对路径、.. 逃逸、名字前缀相同的邻居、上级目录', async () => {
    const neighbour = `${root}2`;
    mkdirSync(neighbour);
    writeFileSync(join(neighbour, 'x.txt'), 'x');
    const bad = [
      join(dir, 'outside', 'secret.txt'),
      '../outside/secret.txt',
      '..',
      'src/../../outside/secret.txt',
      `${root}/src/../../outside/secret.txt`,
      `${link}/../outside/secret.txt`,
      join(neighbour, 'x.txt'),
      dir,
    ];
    for (const r of [root, link])
      for (const p of bad) {
        await expect(read(r, p), `${r} <- ${p}`).rejects.toThrow(OUTSIDE);
        await expect(writeProjectFile(r, p, 'hacked'), `${r} <- ${p}`).rejects.toThrow(OUTSIDE);
        await expect(renameEntry(r, 'src/a.ts', p), `${r} <- ${p}`).rejects.toThrow(OUTSIDE);
      }
    await expect(createEntry(link, join(dir, 'outside', 'new', 'x.txt'), 'file')).rejects.toThrow(OUTSIDE);
    expect(readFileSync(join(dir, 'outside', 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('换一种写法时，经项目内的链接指到项目外的仍然拒绝，目标还不存在也一样', async () => {
    symlinkSync(join(dir, 'outside'), join(root, 'escape'), 'junction');
    for (const [r, base] of [[link, root], [root, link]] as const) {
      await expect(read(r, join(base, 'escape', 'secret.txt'))).rejects.toThrow(OUTSIDE);
      await expect(writeProjectFile(r, join(base, 'escape', 'new.txt'), 'x')).rejects.toThrow(OUTSIDE);
    }
    expect(existsSync(join(dir, 'outside', 'new.txt'))).toBe(false);
  });

  it('解析不了真实路径时拒绝，而不是放行', async () => {
    vi.mocked(sandbox.realpathNearest).mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    await expect(read(link, join(root, 'src', 'a.ts'))).rejects.toThrow(OUTSIDE);
  });

  it.runIf(process.platform === 'win32')('Windows：别的主机上的网络路径直接拒绝，不去访问', async () => {
    for (const p of ['\\\\huaye-test.invalid\\share\\a.ts', '//huaye-test.invalid/share/a.ts', '\\\\?\\UNC\\huaye-test.invalid\\share\\a.ts'])
      await expect(read(root, p)).rejects.toThrow(OUTSIDE);
    for (const [p] of vi.mocked(sandbox.realpathNearest).mock.calls) expect(parse(p).root).toBe(parse(root).root);
  });
});

/** cmd 的 %~s 给出短路径；经环境变量传入，免得和命令本身的引号混在一起 */
function shortPath(p: string): string {
  return execSync('for %I in ("%HUAYE_P%") do @echo %~sI', { encoding: 'utf8', env: { ...process.env, HUAYE_P: p } }).trim();
}
