import { describe, expect, it } from 'vitest';
import { dirOf, fileUrl, hasSourceView, isOfficeKind, previewKind, resolveProjectPath, samePath } from './preview-kind';

describe('previewKind', () => {
  it('按扩展名识别，大小写不敏感', () => {
    expect(previewKind('README.MD')).toBe('markdown');
    expect(previewKind('site/index.htm')).toBe('html');
    expect(previewKind('a/logo.svg')).toBe('svg');
    expect(previewKind('shot.JPEG')).toBe('image');
    expect(previewKind('报告.pdf')).toBe('pdf');
    expect(previewKind('main.ts')).toBeNull();
    expect(previewKind('Makefile')).toBeNull();
    expect(previewKind('a.pptx')).toBeNull();
  });

  it('Word、Excel 和老格式的 Office 文件', () => {
    expect(['a.docx', '表/b.XLSX', 'c.doc', 'd.xls', 'e.ppt'].map(previewKind)).toEqual(['docx', 'xlsx', 'legacy', 'legacy', 'legacy']);
    expect(['a.docx', 'b.xlsx', 'c.doc', 'd.pdf', 'e.ts'].map((p) => isOfficeKind(previewKind(p)))).toEqual([true, true, true, false, false]);
  });

  it('只有文本类有源码视图', () => {
    expect(hasSourceView('markdown')).toBe(true);
    expect(hasSourceView('svg')).toBe(true);
    expect(hasSourceView('image')).toBe(false);
    expect(hasSourceView('pdf')).toBe(false);
    expect(hasSourceView(null)).toBe(false);
  });
});

it('samePath：相对路径和绝对路径都认得出，名字只是结尾相同的不算', () => {
  expect(samePath('docs\\a.docx', 'docs/a.docx')).toBe(true);
  expect(samePath('docs/a.docx', 'D:\\p\\docs\\a.docx')).toBe(true);
  expect(samePath('docs/ba.docx', 'a.docx')).toBe(false);
  expect(samePath('docs/b.docx', 'docs/a.docx')).toBe(false);
});

describe('fileUrl', () => {
  it('逐段编码，项目 id 保留大小写', () => {
    expect(fileUrl('AbC', 'docs/图 片#1.png')).toBe('huaye-file://local/AbC/docs/%E5%9B%BE%20%E7%89%87%231.png');
  });

  it('目录地址以 / 结尾，版本号放在查询串', () => {
    expect(fileUrl('p', '', { dir: true })).toBe('huaye-file://local/p/');
    expect(fileUrl('p', 'a/b', { dir: true })).toBe('huaye-file://local/p/a/b/');
    expect(fileUrl('p', 'a.png', { version: 3 })).toBe('huaye-file://local/p/a.png?v=3');
  });
});

describe('resolveProjectPath', () => {
  it('相对当前目录解析，支持 . 与 ..', () => {
    expect(resolveProjectPath('docs/guide', './img/a.png')).toBe('docs/guide/img/a.png');
    expect(resolveProjectPath('docs/guide', '../b.md')).toBe('docs/b.md');
    expect(resolveProjectPath('docs', 'c%20d.png?raw=1#x')).toBe('docs/c d.png');
  });

  it('以 / 开头按项目根解析', () => {
    expect(resolveProjectPath('docs', '/assets/x.png')).toBe('assets/x.png');
  });

  it('越出项目根、外部地址、锚点返回 null', () => {
    expect(resolveProjectPath('docs', '../../etc/passwd')).toBeNull();
    expect(resolveProjectPath('', '..')).toBeNull();
    expect(resolveProjectPath('docs', 'https://example.com/a.png')).toBeNull();
    expect(resolveProjectPath('docs', '//cdn.example.com/a.png')).toBeNull();
    expect(resolveProjectPath('docs', '#intro')).toBeNull();
    expect(resolveProjectPath('docs', '')).toBeNull();
  });

  it('dirOf 取父目录', () => {
    expect(dirOf('a/b/c.md')).toBe('a/b');
    expect(dirOf('c.md')).toBe('');
  });
});
