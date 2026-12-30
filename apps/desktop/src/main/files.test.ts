import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApprovalRequest } from '@huaye/shared';
import { parseFileUrl, previewMime, readApprovalTarget, readProjectPdf, searchFiles } from './files';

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
