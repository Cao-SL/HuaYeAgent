import { describe, expect, it } from 'vitest';
import { callLineChange, diffLines, documentSource, editSegments, patchFiles, toolCategory } from './tool-call';

const call = (name: string, input: unknown) => ({ name, input });

describe('读写文档', () => {
  it('和读写文件归到同一类；生成的是二进制文件，不算行数', () => {
    expect(['read_document', 'mcp__huaye__read_document', 'write_document', 'mcp__huaye__write_document'].map(toolCategory)).toEqual(['read', 'read', 'edit', 'edit']);
    expect(callLineChange(call('write_document', { path: 'a.docx', content: 'x' }))).toBeNull();
  });

  it('要写的内容：正文原样，表格按行列；太长的表格只列前面的', () => {
    expect(documentSource({ path: 'a.docx', content: '# x' })).toEqual({ code: '# x', lang: 'markdown' });
    expect(documentSource({ sheets: [{ name: '甲', rows: [['a', 1, null, true]] }, { name: '乙', rows: [] }] })).toEqual({ code: '[甲]\na\t1\t\ttrue\n\n[乙]', lang: 'text' });
    expect(documentSource({ sheets: [{ name: 'S', rows: Array.from({ length: 250 }, () => [1]) }] })?.code).toMatch(/\n… \+50$/);
    expect(documentSource({ path: 'a.docx' })).toBeNull();
  });
});

describe('toolCategory', () => {
  it('内置工具、CLI 工具名、经 CLI 转述的内置工具归到同一类', () => {
    expect(['read_file', 'Read'].map(toolCategory)).toEqual(['read', 'read']);
    expect(['glob', 'grep', 'list_dir', 'Glob', 'Grep', 'LS'].map(toolCategory)).toEqual(Array(6).fill('search'));
    expect(['write_file', 'edit_file', 'apply_patch', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].map(toolCategory)).toEqual(Array(7).fill('edit'));
    expect(['shell', 'Bash', 'PowerShell'].map(toolCategory)).toEqual(['run', 'run', 'run']);
    expect(['web_fetch', 'WebSearch', 'mcp__huaye__web_fetch'].map(toolCategory)).toEqual(['web', 'web', 'web']);
    expect(['todo_write', 'create_deck', 'mcp__github__search', 'mcp__huaye__skill'].map(toolCategory)).toEqual(Array(4).fill('other'));
  });
});

describe('diffLines', () => {
  it('只数真正变了的行', () => {
    expect(diffLines('a\nb\nc', 'a\nx\ny\nc')).toEqual({ added: 2, removed: 1 });
    expect(diffLines('a\nb\nc\nd', 'b\nX\nd\ne')).toEqual({ added: 2, removed: 2 });
    expect(diffLines('same', 'same')).toEqual({ added: 0, removed: 0 });
  });

  it('空文本是零行，行尾换行不多算一行', () => {
    expect(diffLines('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
    expect(diffLines('a\n', '')).toEqual({ added: 0, removed: 1 });
  });

  it('规模太大时不算', () => {
    const lines = (p: string) => Array.from({ length: 2000 }, (_, i) => `${p}${i}`).join('\n');
    expect(diffLines(lines('a'), lines('b'))).toBeNull();
  });
});

describe('callLineChange', () => {
  it('编辑、写入、多段编辑、补丁都能从参数算出', () => {
    expect(callLineChange(call('edit_file', { path: 'a', old_string: 'x', new_string: 'x\ny' }))).toEqual({ added: 1, removed: 0 });
    expect(callLineChange(call('Write', { file_path: 'a', content: '1\n2\n' }))).toEqual({ added: 2, removed: 0 });
    expect(
      callLineChange(call('MultiEdit', { file_path: 'a', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'm\nn', new_string: 'm' }] })),
    ).toEqual({ added: 1, removed: 2 });
    expect(callLineChange(call('apply_patch', { patch: '*** Begin Patch\n*** Update File: a.ts\n@@\n k\n-old\n+new\n+more\n*** End Patch' }))).toEqual({ added: 2, removed: 1 });
  });

  it('参数里看不出来的不估算', () => {
    expect(callLineChange(call('edit_file', { path: 'a', old_string: 'x', new_string: 'y', replace_all: true }))).toBeNull();
    expect(callLineChange(call('apply_patch', { patch: '*** Begin Patch\n*** Delete File: a.ts\n*** End Patch' }))).toBeNull();
    expect(callLineChange(call('NotebookEdit', { notebook_path: 'a.ipynb', new_source: 'x' }))).toBeNull();
    expect(callLineChange(call('edit_file', { path: 'a' }))).toBeNull();
    expect(callLineChange(call('shell', { command: 'ls' }))).toBeNull();
  });
});

it('editSegments 跳过残缺的片段，非编辑工具没有片段', () => {
  expect(editSegments(call('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c' }, null] }))).toEqual([{ before: 'a', after: 'b', all: false }]);
  expect(editSegments(call('write_file', { content: 'x' }))).toEqual([]);
});

it('patchFiles 列出补丁涉及的文件', () => {
  expect(patchFiles('*** Begin Patch\n*** Add File: a.ts\n+x\n*** Update File: src/b.ts\n*** End Patch')).toEqual(['a.ts', 'src/b.ts']);
});
