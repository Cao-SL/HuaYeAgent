import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PathViolationError, type DirEntry, type FileStat, type GuardedFs } from '@huaye/shared';
import { FileReadState, type ToolContext, type ToolDescribeContext } from '@huaye/agent-core';
import type { ToolServices } from './services';
import { applyChunks, applyPatchTool, parsePatch, PatchError, seekSequence } from './apply-patch';

const ROOT = '/ws';

/** 内存版 GuardedFs：只允许写 /ws 内，可按路径注入写入失败，用来验证回滚 */
class MemFs implements GuardedFs {
  readonly cwd = ROOT;
  readonly files = new Map<string, string>();
  readonly failWrites = new Set<string>();
  writes = 0;

  constructor(init: Record<string, string> = {}) {
    for (const [p, c] of Object.entries(init)) this.files.set(this.abs(p), c);
  }

  private abs(p: string): string {
    return path.posix.resolve(ROOT, p);
  }

  async resolve(p: string, mode: 'read' | 'write'): Promise<string> {
    const abs = this.abs(p);
    if (mode === 'write' && abs !== ROOT && !abs.startsWith(ROOT + '/'))
      throw new PathViolationError(p, `路径不在允许范围内：${p}`);
    return abs;
  }
  async readText(p: string): Promise<string> {
    const c = this.files.get(this.abs(p));
    if (c === undefined) throw new Error(`ENOENT: ${p}`);
    return c;
  }
  async readBytes(p: string): Promise<Uint8Array> {
    return new TextEncoder().encode(await this.readText(p));
  }
  async writeText(p: string, content: string): Promise<void> {
    const abs = await this.resolve(p, 'write');
    if (this.failWrites.has(abs)) throw new Error('EACCES: permission denied');
    this.writes++;
    this.files.set(abs, content);
  }
  async writeBytes(p: string, data: Uint8Array): Promise<void> {
    await this.writeText(p, new TextDecoder().decode(data));
  }
  async stat(p: string): Promise<FileStat | null> {
    const abs = this.abs(p);
    const c = this.files.get(abs);
    if (c !== undefined) return { type: 'file', size: c.length, mtimeMs: 0 };
    for (const k of this.files.keys())
      if (k.startsWith(abs + '/')) return { type: 'dir', size: 0, mtimeMs: 0 };
    return null;
  }
  async list(_dir: string): Promise<DirEntry[]> {
    return [];
  }
  async mkdir(_dir: string): Promise<void> {}
  async remove(p: string): Promise<void> {
    const abs = await this.resolve(p, 'write');
    if (!this.files.delete(abs)) throw new Error(`ENOENT: ${p}`);
  }
  async rename(from: string, to: string): Promise<void> {
    const c = await this.readText(from);
    await this.remove(from);
    await this.writeText(to, c);
  }
  async glob(): Promise<string[]> {
    return [];
  }
  get(p: string): string | undefined {
    return this.files.get(this.abs(p));
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.files);
  }
}

function makeCtx(fs: GuardedFs): ToolContext<ToolServices> {
  return {
    cwd: ROOT,
    projectRoot: ROOT,
    conversationId: 'c1',
    runId: 'r1',
    callId: 'k1',
    fs,
    exec: null,
    signal: new AbortController().signal,
    progress: () => {},
    readState: new FileReadState(),
    services: {
      assets: { save: () => Promise.reject(new Error('unused')), read: () => Promise.resolve(null) },
    },
  };
}

const describeCtx: ToolDescribeContext = {
  cwd: ROOT,
  projectRoot: ROOT,
  resolvePath: (p) => path.posix.resolve(ROOT, p),
};

async function run(fs: MemFs, patch: string) {
  const input = applyPatchTool.inputSchema.parse({ patch });
  const out = await applyPatchTool.execute(input, makeCtx(fs));
  const first = out.content[0];
  return { isError: out.isError === true, text: first?.type === 'text' ? first.text : '' };
}

const p = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

describe('parsePatch', () => {
  it('解析多文件、多 hunk、Move 与 EOF 标记', () => {
    const ops = parsePatch(
      p(
        '*** Add File: a.txt',
        '+hello',
        '+',
        '*** Update File: b.txt',
        '*** Move to: c.txt',
        '@@ function foo() {',
        ' ctx',
        '-old',
        '+new',
        '@@',
        ' tail',
        '+more',
        '*** End of File',
        '*** Delete File: d.txt',
      ),
    );
    expect(ops).toHaveLength(3);
    expect(ops[0]).toMatchObject({ type: 'add', path: 'a.txt', content: 'hello\n\n', lineCount: 2 });
    const up = ops[1]!;
    expect(up.type).toBe('update');
    if (up.type !== 'update') return;
    expect(up.movePath).toBe('c.txt');
    expect(up.chunks).toHaveLength(2);
    expect(up.chunks[0]).toMatchObject({
      context: 'function foo() {',
      oldLines: ['ctx', 'old'],
      newLines: ['ctx', 'new'],
      eof: false,
    });
    expect(up.chunks[1]).toMatchObject({ oldLines: ['tail'], newLines: ['tail', 'more'], eof: true });
    expect(up.chunks[1]!.context).toBeUndefined();
    expect(ops[2]).toMatchObject({ type: 'delete', path: 'd.txt' });
  });

  it('第一段可省略 @@；容忍 CRLF 补丁、heredoc 包装和统一 diff 头', () => {
    const text = [
      "apply_patch <<'EOF'",
      '*** Begin Patch',
      '*** Update File: x',
      ' a',
      '-b',
      '+c',
      '@@ -10,3 +10,3 @@ def run():',
      ' d',
      '-e',
      '+f',
      '*** End Patch',
      'EOF',
    ].join('\r\n');
    const ops = parsePatch(text);
    const up = ops[0]!;
    if (up.type !== 'update') throw new Error('expected update');
    expect(up.chunks[0]).toMatchObject({
      oldLines: ['a', 'b'],
      newLines: ['a', 'c'],
      kinds: [' ', '-', '+'],
    });
    expect(up.chunks[0]!.context).toBeUndefined();
    expect(up.chunks[1]).toMatchObject({ context: 'def run():', oldLines: ['d', 'e'] });
  });

  it('Add File 末尾的空行不算内容，空 Add 生成空文件', () => {
    const ops = parsePatch(p('*** Add File: a', '+x', '', '', '*** Add File: b'));
    expect(ops[0]).toMatchObject({ content: 'x\n', lineCount: 1 });
    expect(ops[1]).toMatchObject({ content: '', lineCount: 0 });
  });

  it.each([
    ['缺少 Begin', '*** Update File: a\n-x\n*** End Patch', '*** Begin Patch'],
    ['缺少 End', '*** Begin Patch\n*** Update File: a\n-x', '截断'],
    ['空补丁', p(), '没有任何文件操作'],
    ['未知标记', p('*** Rename File: a'), '无法识别'],
    ['Add 行缺 +', p('*** Add File: a', 'oops'), '必须以 + 开头'],
    ['Update 行缺前缀', p('*** Update File: a', ' ok', 'oops'), '空格（上下文）'],
    ['Update 无 hunk', p('*** Update File: a'), '没有任何改动'],
    ['@@ 后为空', p('*** Update File: a', '@@ foo', '@@', ' x', '+y'), '没有任何改动行'],
    ['缺路径', p('*** Add File:   '), '缺少文件路径'],
    ['EOF 后还有改动', p('*** Update File: a', ' x', '+y', '*** End of File', '+z'), 'End of File 之后'],
    ['Move 位置不对', p('*** Update File: a', ' x', '*** Move to: b'), '紧跟'],
  ])('格式错误：%s', (_name, text, expected) => {
    expect(() => parsePatch(text)).toThrow(PatchError);
    try {
      parsePatch(text);
    } catch (e) {
      expect((e as Error).message).toContain(expected);
      // 每条格式错误都附带正确格式示例，便于模型自我纠正
      expect((e as Error).message).toContain('正确格式示例');
    }
  });

  it('报错带补丁行号', () => {
    expect(() => parsePatch(p('*** Update File: a', ' ok', 'bad line'))).toThrow(/第 4 行/);
  });
});

describe('seekSequence', () => {
  const lines = ['  foo  ', '\tbar', 'baz “q” — x'];
  it('逐级放宽：精确 → 忽略行尾空白 → 忽略首尾空白 → 统一标点', () => {
    expect(seekSequence(lines, ['\tbar'], 0, false)).toBe(1);
    expect(seekSequence(lines, ['  foo'], 0, false)).toBe(0);
    expect(seekSequence(lines, ['foo', 'bar'], 0, false)).toBe(0);
    expect(seekSequence(lines, ['baz "q" - x'], 0, false)).toBe(2);
    expect(seekSequence(lines, ['nope'], 0, false)).toBe(-1);
  });
  it('严格级别优先于宽松级别', () => {
    expect(seekSequence(['x ', 'x'], ['x'], 0, false)).toBe(1);
  });
  it('eof 只接受文件末尾的位置；start 之前的不算', () => {
    expect(seekSequence(['a', 'b', 'a'], ['a'], 0, true)).toBe(2);
    expect(seekSequence(['a', 'b'], ['a'], 0, true)).toBe(-1);
    expect(seekSequence(['a', 'b', 'a'], ['a'], 1, false)).toBe(2);
  });
});

describe('applyChunks', () => {
  /** 用补丁行（首字符为类别）构造 chunk，避免手写 oldLines/newLines/kinds 三份数据 */
  const chunk = (diff: string[], extra: Partial<{ context: string; eof: boolean }> = {}) => {
    const c = {
      oldLines: [] as string[],
      newLines: [] as string[],
      kinds: [] as Array<' ' | '-' | '+'>,
      eof: false,
      added: 0,
      removed: 0,
      line: 1,
      ...extra,
    };
    for (const d of diff) {
      const k = d[0] === '-' ? '-' : d[0] === '+' ? '+' : ' ';
      c.kinds.push(k);
      if (k !== '+') c.oldLines.push(d.slice(1));
      if (k !== '-') c.newLines.push(d.slice(1));
    }
    return c;
  };
  it('纯新增：无定位行追加到末尾，有定位行插在其后', () => {
    expect(applyChunks('a\nb\n', [chunk(['+c'])], 'f')).toBe('a\nb\nc\n');
    expect(applyChunks('a\nb\n', [chunk(['+x'], { context: 'a' })], 'f')).toBe('a\nx\nb\n');
  });
  it('保留原文件末尾是否有换行', () => {
    expect(applyChunks('a\nb', [chunk(['-b', '+c'])], 'f')).toBe('a\nc');
    expect(applyChunks('a\nb\n', [chunk(['-b', '+c'])], 'f')).toBe('a\nc\n');
  });
  it('段末多余的空上下文行会被去掉后重试', () => {
    expect(applyChunks('a\nb\n', [chunk(['-b', '+c', ' '])], 'f')).toBe('a\nc\n');
  });
  it('删光所有行得到空文件', () => {
    expect(applyChunks('a\n', [chunk(['-a'])], 'f')).toBe('');
  });
  it('空文件也能追加内容', () => {
    expect(applyChunks('', [chunk(['+x'])], 'f')).toBe('x\n');
  });
});

describe('apply_patch 工具', () => {
  it('新建文件', async () => {
    const fs = new MemFs();
    const r = await run(fs, p('*** Add File: src/new.ts', '+export const a = 1;', '+'));
    expect(r.isError).toBe(false);
    expect(fs.get('src/new.ts')).toBe('export const a = 1;\n\n');
    expect(r.text).toContain('A src/new.ts（+2）');
  });

  it('修改文件：多个 hunk 与 @@ 定位', async () => {
    const fs = new MemFs({
      'a.ts': ['function one() {', '  return 1;', '}', '', 'function two() {', '  return 1;', '}', ''].join(
        '\n',
      ),
    });
    const r = await run(
      fs,
      p(
        '*** Update File: a.ts',
        '@@ function one() {',
        '-  return 1;',
        '+  return 10;',
        '@@ function two() {',
        '-  return 1;',
        '+  return 20;',
        '+  // done',
      ),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('a.ts')).toBe(
      [
        'function one() {',
        '  return 10;',
        '}',
        '',
        'function two() {',
        '  return 20;',
        '  // done',
        '}',
        '',
      ].join('\n'),
    );
    expect(r.text).toContain('M a.ts（+3 -2）');
  });

  it('@@ 定位行用于区分重复片段', async () => {
    const fs = new MemFs({ 'a.py': 'class A:\n    x = 1\nclass B:\n    x = 1\n' });
    const r = await run(fs, p('*** Update File: a.py', '@@ class B:', '-    x = 1', '+    x = 2'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('a.py')).toBe('class A:\n    x = 1\nclass B:\n    x = 2\n');
  });

  it('删除文件', async () => {
    const fs = new MemFs({ 'old.txt': 'a\nb\nc\n' });
    const r = await run(fs, p('*** Delete File: old.txt'));
    expect(r.isError).toBe(false);
    expect(fs.get('old.txt')).toBeUndefined();
    expect(r.text).toContain('D old.txt（-3）');
  });

  it('修改并移动文件', async () => {
    const fs = new MemFs({ 'src/a.ts': 'const x = 1;\nconst y = 2;\n' });
    const r = await run(
      fs,
      p(
        '*** Update File: src/a.ts',
        '*** Move to: lib/b.ts',
        ' const x = 1;',
        '-const y = 2;',
        '+const y = 3;',
      ),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('src/a.ts')).toBeUndefined();
    expect(fs.get('lib/b.ts')).toBe('const x = 1;\nconst y = 3;\n');
    expect(r.text).toContain('M src/a.ts → lib/b.ts（+1 -1）');
  });

  it('移动到自身等同于普通修改', async () => {
    const fs = new MemFs({ 'a.txt': 'x\n' });
    const r = await run(fs, p('*** Update File: a.txt', '*** Move to: ./a.txt', '-x', '+y'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('a.txt')).toBe('y\n');
  });

  it('一个补丁改多个文件', async () => {
    const fs = new MemFs({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const r = await run(
      fs,
      p('*** Update File: a.txt', '-a', '+A', '*** Delete File: b.txt', '*** Add File: c.txt', '+c'),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.snapshot()).toEqual({ '/ws/a.txt': 'A\n', '/ws/c.txt': 'c\n' });
    expect(r.text).toContain('3 个文件');
  });

  it('文件段之间的排版空行不影响匹配', async () => {
    const fs = new MemFs({ 'a.txt': 'x\ny\n', 'b.txt': 'b\n' });
    const r = await run(
      fs,
      p('*** Update File: a.txt', ' x', '-y', '+Y', '', '*** Update File: b.txt', '-b', '+B', ''),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.snapshot()).toEqual({ '/ws/a.txt': 'x\nY\n', '/ws/b.txt': 'B\n' });
  });

  it('同一补丁内先新建再修改同一文件', async () => {
    const fs = new MemFs();
    const r = await run(
      fs,
      p('*** Add File: n.txt', '+one', '+two', '*** Update File: n.txt', ' one', '-two', '+2'),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('n.txt')).toBe('one\n2\n');
  });

  it('同一补丁内先删除再新建同名文件', async () => {
    const fs = new MemFs({ 'a.txt': 'old\n' });
    const r = await run(fs, p('*** Delete File: a.txt', '*** Add File: a.txt', '+new'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('a.txt')).toBe('new\n');
  });

  it('模糊匹配：行尾空白、缩进差异、弯引号', async () => {
    const fs = new MemFs({ 'a.js': 'if (x) {   \n    say(“hi”);\n}\n' });
    const r = await run(
      fs,
      p('*** Update File: a.js', ' if (x) {', '-  say("hi");', '+    say("bye");', ' }'),
    );
    expect(r.isError, r.text).toBe(false);
    // 上下文行保留文件原样（含行尾空白），只替换被修改的行
    expect(fs.get('a.js')).toBe('if (x) {   \n    say("bye");\n}\n');
  });

  it('保留 CRLF 换行与 BOM', async () => {
    const fs = new MemFs({ 'win.txt': '\uFEFFline1\r\nline2\r\nline3\r\n' });
    const r = await run(fs, p('*** Update File: win.txt', ' line1', '-line2', '+LINE2', '+extra', ' line3'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('win.txt')).toBe('\uFEFFline1\r\nLINE2\r\nextra\r\nline3\r\n');
  });

  it('补丁本身是 CRLF 时，LF 文件仍保持 LF', async () => {
    const fs = new MemFs({ 'unix.txt': 'a\nb\n' });
    const r = await run(
      fs,
      ['*** Begin Patch', '*** Update File: unix.txt', ' a', '-b', '+c', '*** End Patch'].join('\r\n'),
    );
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('unix.txt')).toBe('a\nc\n');
  });

  it('移动 CRLF 文件后目标仍是 CRLF', async () => {
    const fs = new MemFs({ 'a.txt': 'x\r\ny\r\n' });
    const r = await run(fs, p('*** Update File: a.txt', '*** Move to: b.txt', ' x', '-y', '+z'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('b.txt')).toBe('x\r\nz\r\n');
  });

  it('*** End of File：改动贴着文件末尾，且保留无换行结尾', async () => {
    const fs = new MemFs({ 'a.txt': 'end\nmid\nend' });
    const r = await run(fs, p('*** Update File: a.txt', ' mid', '-end', '+END', '*** End of File'));
    expect(r.isError, r.text).toBe(false);
    expect(fs.get('a.txt')).toBe('end\nmid\nEND');
  });

  it('*** End of File：片段不在末尾时报错', async () => {
    const fs = new MemFs({ 'a.txt': 'x\ny\nz\n' });
    const r = await run(fs, p('*** Update File: a.txt', '-x', '+X', '*** End of File'));
    expect(r.isError).toBe(true);
    expect(r.text).toContain('End of File');
    expect(fs.get('a.txt')).toBe('x\ny\nz\n');
  });

  it('原子性：后面的 hunk 失败时前面的文件也不会被写入', async () => {
    const fs = new MemFs({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const before = fs.snapshot();
    const r = await run(
      fs,
      p(
        '*** Update File: a.txt',
        '-a',
        '+A',
        '*** Add File: new.txt',
        '+n',
        '*** Update File: b.txt',
        '-zzz',
        '+B',
      ),
    );
    expect(r.isError).toBe(true);
    expect(fs.snapshot()).toEqual(before);
    expect(fs.writes).toBe(0);
    expect(r.text).toContain('补丁未应用');
  });

  it('写入阶段失败时回滚已写入的文件', async () => {
    const fs = new MemFs({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'gone.txt': 'g\n' });
    fs.failWrites.add('/ws/b.txt');
    const before = fs.snapshot();
    const r = await run(
      fs,
      p(
        '*** Update File: a.txt',
        '-a',
        '+A',
        '*** Add File: c.txt',
        '+c',
        '*** Update File: b.txt',
        '-b',
        '+B',
        '*** Delete File: gone.txt',
      ),
    );
    expect(r.isError).toBe(true);
    expect(r.text).toContain('写入 b.txt 时失败');
    expect(r.text).toContain('已撤销');
    expect(fs.snapshot()).toEqual(before);
  });

  describe('错误信息：原因 + 下一步', () => {
    it('hunk 找不到：指出文件、展示期望的行、建议 read_file', async () => {
      const fs = new MemFs({ 'src/a.ts': 'const a = 1;\nconst b = 2;\n' });
      const r = await run(
        fs,
        p('*** Update File: src/a.ts', ' const zzz = 0;', '-const b = 2;', '+const b = 3;'),
      );
      expect(r.isError).toBe(true);
      expect(r.text).toContain('src/a.ts');
      expect(r.text).toContain('第 1 个 hunk');
      expect(r.text).toContain('  | const zzz = 0;');
      expect(r.text).toContain('找不到首行「const zzz = 0;」');
      expect(r.text).toContain('read_file');
      expect(r.text).not.toMatch(/at \w+ \(/);
    });

    it('首行能找到但后续不一致时，展示文件实际内容', async () => {
      const fs = new MemFs({ 'a.ts': 'one\ntwo\nthree\n' });
      const r = await run(fs, p('*** Update File: a.ts', ' one', '-TWO!', '+2'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('首行在第 1 行能找到');
      expect(r.text).toContain('     2→two');
    });

    it('hunk 顺序颠倒时提示按从上到下排列', async () => {
      const fs = new MemFs({ 'a.ts': 'alpha\nbeta\ngamma\ndelta\n' });
      const r = await run(
        fs,
        p('*** Update File: a.ts', ' gamma', '-delta', '+D', '@@', ' alpha', '-beta', '+B'),
      );
      expect(r.isError).toBe(true);
      expect(r.text).toContain('第 2 个 hunk');
      expect(r.text).toContain('从上到下的顺序');
    });

    it('@@ 定位行找不到', async () => {
      const fs = new MemFs({ 'a.ts': 'x\n' });
      const r = await run(fs, p('*** Update File: a.ts', '@@ function missing()', '-x', '+y'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('定位行「function missing()」');
      expect(r.text).toContain('read_file');
    });

    it('Add 已存在的文件：建议改用 Update', async () => {
      const fs = new MemFs({ 'a.txt': 'x\n' });
      const r = await run(fs, p('*** Add File: a.txt', '+y'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('已存在');
      expect(r.text).toContain('*** Update File: a.txt');
      expect(fs.get('a.txt')).toBe('x\n');
    });

    it('Update 不存在的文件：建议改用 Add', async () => {
      const r = await run(new MemFs(), p('*** Update File: nope.txt', '-x', '+y'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('nope.txt 不存在');
      expect(r.text).toContain('*** Add File: nope.txt');
    });

    it('Delete 不存在的文件', async () => {
      const r = await run(new MemFs(), p('*** Delete File: nope.txt'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('无法删除');
      expect(r.text).toContain('glob');
    });

    it('移动目标已存在', async () => {
      const fs = new MemFs({ 'a.txt': 'x\n', 'b.txt': 'b\n' });
      const r = await run(fs, p('*** Update File: a.txt', '*** Move to: b.txt', '-x', '+y'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('目标文件已存在');
      expect(fs.get('a.txt')).toBe('x\n');
    });

    it('目录与二进制文件', async () => {
      const fs = new MemFs({ 'dir/x.txt': 'x', 'bin.dat': 'ab\u0000cd' });
      const r1 = await run(fs, p('*** Update File: dir', '-x', '+y'));
      expect(r1.text).toContain('是目录');
      const r2 = await run(fs, p('*** Update File: bin.dat', '-ab', '+x'));
      expect(r2.text).toContain('二进制');
    });

    it('越界路径', async () => {
      const r = await run(new MemFs(), p('*** Add File: ../outside.txt', '+x'));
      expect(r.isError).toBe(true);
      expect(r.text).toContain('工作区内');
    });

    it('格式错误也作为工具错误返回', async () => {
      const r = await run(new MemFs(), 'not a patch');
      expect(r.isError).toBe(true);
      expect(r.text).toContain('补丁格式错误');
    });
  });

  describe('入参与 describe', () => {
    it('接受 patch、input 别名与裸字符串；两者都缺时报清楚的错误', () => {
      expect(applyPatchTool.inputSchema.parse({ patch: 'x' })).toEqual({ patch: 'x' });
      expect(applyPatchTool.inputSchema.parse({ input: 'y' })).toEqual({ patch: 'y' });
      expect(applyPatchTool.inputSchema.parse('z')).toEqual({ patch: 'z' });
      const bad = applyPatchTool.inputSchema.safeParse({});
      expect(bad.success).toBe(false);
      if (!bad.success) expect(bad.error.issues[0]?.message).toContain('*** Begin Patch');
    });

    it('对外 JSON Schema 只公布 patch', () => {
      expect(applyPatchTool.jsonSchema).toMatchObject({
        required: ['patch'],
        properties: { patch: { type: 'string' } },
      });
    });

    it('paths 覆盖所有涉及的文件（含移动目标），并去重', () => {
      const a = applyPatchTool.describe(
        {
          patch: p(
            '*** Update File: src/a.ts',
            '*** Move to: src/b.ts',
            '-x',
            '+y',
            '*** Add File: c.ts',
            '+c',
            '*** Delete File: d.ts',
            '*** Update File: c.ts',
            '-c',
            '+C',
          ),
        },
        describeCtx,
      );
      expect(a).toMatchObject({ tool: 'apply_patch', kind: 'write', summary: '修改 4 个文件' });
      expect(a.paths).toEqual(['/ws/src/a.ts', '/ws/src/b.ts', '/ws/c.ts', '/ws/d.ts']);
    });

    it('单文件时 summary 更具体', () => {
      expect(applyPatchTool.describe({ patch: p('*** Add File: n.ts', '+x') }, describeCtx).summary).toBe(
        '新建 n.ts',
      );
      expect(applyPatchTool.describe({ patch: p('*** Delete File: n.ts') }, describeCtx).summary).toBe(
        '删除 n.ts',
      );
      expect(
        applyPatchTool.describe({ patch: p('*** Update File: n.ts', '-a', '+b') }, describeCtx).summary,
      ).toBe('修改 n.ts');
    });

    it('格式错误时 describe 抛出可读的错误（循环会把消息交给模型）', () => {
      expect(() => applyPatchTool.describe({ patch: 'garbage' }, describeCtx)).toThrow(/补丁格式错误/);
    });
  });
});
