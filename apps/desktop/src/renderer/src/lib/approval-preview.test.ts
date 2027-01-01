import { describe, expect, it } from 'vitest';
import type { ToolCallBlock } from '@huaye/shared';
import { approvalPreview, sameFile, writeTarget, shortenProjectPaths } from './approval-preview';

const call = (name: string, input: unknown): ToolCallBlock => ({ type: 'tool_call', id: 'c', name, input });
const missing = { kind: 'missing' } as const;
const unknown = { kind: 'unknown' } as const;

describe('approvalPreview', () => {
  it('编辑显示差异，多段编辑逐段显示', () => {
    expect(approvalPreview(call('edit_file', { path: 'a.ts', old_string: 'x', new_string: 'y' }), unknown)).toEqual({
      kind: 'diff',
      path: 'a.ts',
      segments: [{ before: 'x', after: 'y', all: false }],
      lines: { added: 1, removed: 1 },
    });
    const multi = approvalPreview(call('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: '1', new_string: '2' }, { old_string: '3', new_string: '4' }] }), unknown);
    expect(multi).toMatchObject({ kind: 'diff', path: 'a.ts', segments: [{ before: '1' }, { before: '3' }] });
  });

  it('写文件：已存在比较差异，不存在显示全文，不确定时不给行数', () => {
    const write = call('Write', { file_path: 'src/a.ts', content: 'a\nb' });
    expect(writeTarget(write)).toBe('src/a.ts');
    expect(approvalPreview(write, { kind: 'text', content: 'a' })).toMatchObject({ kind: 'diff', lines: { added: 1, removed: 0 } });
    expect(approvalPreview(write, missing)).toEqual({ kind: 'code', code: 'a\nb', lang: 'ts', lines: { added: 2, removed: 0 } });
    expect(approvalPreview(write, unknown)).toMatchObject({ kind: 'code', lines: null });
  });

  it('生成文档显示要写的内容，不给行数', () => {
    expect(approvalPreview(call('write_document', { path: 'a.docx', content: '# 标题' }), unknown)).toEqual({ kind: 'code', code: '# 标题', lang: 'markdown', lines: null });
    expect(approvalPreview(call('write_document', { path: 'a.docx' }), unknown)).toBeNull();
  });

  it('补丁按 diff 显示；命令、参数残缺、找不到调用时没有预览', () => {
    expect(approvalPreview(call('apply_patch', { patch: '*** Update File: a\n+x' }), unknown)).toMatchObject({ kind: 'code', lang: 'diff', lines: { added: 1, removed: 0 } });
    expect(approvalPreview(call('shell', { command: 'ls' }), unknown)).toBeNull();
    expect(approvalPreview(call('edit_file', {}), unknown)).toBeNull();
    expect(approvalPreview(undefined, unknown)).toBeNull();
  });
});

describe('sameFile', () => {
  it('项目内的相对路径和绝对路径都认得出', () => {
    expect(sameFile('src/a.ts', 'D:\\p\\src\\a.ts', 'D:\\p')).toBe(true);
    expect(sameFile('./src/a.ts', '/p/src/a.ts', '/p')).toBe(true);
    expect(sameFile('/p/src/a.ts', '/p/src/a.ts', '/p')).toBe(true);
  });

  it('实际位置不同时必须让用户看到', () => {
    expect(sameFile('../a.ts', '/a.ts', '/p')).toBe(false);
    expect(sameFile('a.ts', '/elsewhere/a.ts', '/p')).toBe(false);
    expect(sameFile('a.ts', '/p/a.ts', undefined)).toBe(false);
  });
});

describe('shortenProjectPaths', () => {
  it('项目里的绝对路径改成相对路径，不分斜杠方向和大小写', () => {
    expect(shortenProjectPaths('写入 D:\\work\\demo\\src\\a.ts', 'D:\\work\\demo')).toBe('写入 src\\a.ts');
    expect(shortenProjectPaths('写入 d:/work/demo/src/a.ts', 'D:\\work\\demo\\')).toBe('写入 src/a.ts');
    expect(shortenProjectPaths('Edit /home/u/demo/a b.txt', '/home/u/demo')).toBe('Edit a b.txt');
  });

  it('项目外的路径、指向上级目录的路径、没有项目时原样显示', () => {
    expect(shortenProjectPaths('写入 D:\\work\\demo2\\a.ts', 'D:\\work\\demo')).toBe('写入 D:\\work\\demo2\\a.ts');
    expect(shortenProjectPaths('写入 D:\\work\\demo\\..\\secret.txt', 'D:\\work\\demo')).toBe('写入 D:\\work\\demo\\..\\secret.txt');
    expect(shortenProjectPaths('写入 D:\\work\\demo\\', 'D:\\work\\demo')).toBe('写入 D:\\work\\demo\\');
    expect(shortenProjectPaths('写入 D:\\work\\demo\\a.ts', undefined)).toBe('写入 D:\\work\\demo\\a.ts');
  });
});
