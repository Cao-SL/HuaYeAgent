import { mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileReadState, type Tool, type ToolContext, type ToolOutput } from '@huaye/agent-core';
import { createGuardedFs } from '@huaye/sandbox';
import type { GuardedFs } from '@huaye/shared';
import type { ToolServices } from './services';
import { editFileTool, globTool, grepTool, readFileTool, writeFileTool } from './fs-tools';

let dir: string;
let ctx: ToolContext<ToolServices>;

function makeCtx(readState = new FileReadState()): ToolContext<ToolServices> {
  return {
    cwd: dir,
    projectRoot: dir,
    conversationId: 'c',
    runId: 'r',
    callId: 'k',
    fs: createGuardedFs({ cwd: dir, readRoots: [], writeRoots: [dir], trash: async () => undefined }),
    exec: null,
    signal: new AbortController().signal,
    progress: () => undefined,
    readState,
    services: {
      assets: {
        save: async () => {
          throw new Error('unused');
        },
        read: async () => null,
      },
    },
  };
}

async function run<I>(tool: Tool<I, ToolServices>, input: I): Promise<{ text: string; isError: boolean }> {
  const parsed = tool.inputSchema.parse(input);
  const out: ToolOutput = await tool.execute(parsed, ctx);
  return { text: out.content.map((b) => (b.type === 'text' ? b.text : '')).join(''), isError: !!out.isError };
}

beforeEach(() => {
  // 解析成真实路径：CI 的临时目录是符号链接（macOS /var）或 8.3 短路径（Windows），读取状态按真实路径记录
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'huaye-fs-tools-')));
  ctx = makeCtx();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('先读后改护栏', () => {
  it('没读过的文件拒绝编辑，并告诉模型先读', async () => {
    writeFileSync(join(dir, 'a.txt'), 'hello world\n');
    const r = await run(editFileTool, { path: 'a.txt', old_string: 'hello', new_string: 'hi' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('read_file');
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hello world\n');
  });

  it('读过之后可以编辑，编辑后可以连续再编辑而不必回读', async () => {
    writeFileSync(join(dir, 'a.txt'), 'hello world\n');
    await run(readFileTool, { path: 'a.txt' });
    expect((await run(editFileTool, { path: 'a.txt', old_string: 'hello', new_string: 'hi' })).isError).toBe(
      false,
    );
    expect(
      (await run(editFileTool, { path: 'a.txt', old_string: 'world', new_string: 'there' })).isError,
    ).toBe(false);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('hi there\n');
  });

  it('读取后被外部修改则拒绝编辑，要求重新读取', async () => {
    const p = join(dir, 'a.txt');
    writeFileSync(p, 'one\n');
    await run(readFileTool, { path: 'a.txt' });
    writeFileSync(p, 'one two\n');
    utimesSync(p, new Date(), new Date(Date.now() + 5000));
    const r = await run(editFileTool, { path: 'a.txt', old_string: 'one', new_string: '1' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('重新读取');
    await run(readFileTool, { path: 'a.txt' });
    expect((await run(editFileTool, { path: 'a.txt', old_string: 'one', new_string: '1' })).isError).toBe(
      false,
    );
  });

  it('write_file 覆盖已有文件需先读，新建文件不受限', async () => {
    expect((await run(writeFileTool, { path: 'new/b.txt', content: 'x' })).isError).toBe(false);
    writeFileSync(join(dir, 'c.txt'), 'old');
    const denied = await run(writeFileTool, { path: 'c.txt', content: 'new' });
    expect(denied.isError).toBe(true);
    await run(readFileTool, { path: 'c.txt' });
    expect((await run(writeFileTool, { path: 'c.txt', content: 'new' })).isError).toBe(false);
    // 自己刚写入的文件可以继续覆盖
    expect((await run(writeFileTool, { path: 'new/b.txt', content: 'y' })).isError).toBe(false);
  });

  it('路径大小写与分隔符不同也视为同一文件（Windows）', () => {
    const s = new FileReadState();
    s.set('C:\\Proj\\A.ts', { mtimeMs: 1, size: 1, partial: false });
    expect(s.get('c:/proj/a.ts')).toBeTruthy();
  });
});

describe('edit_file 错误提示', () => {
  beforeEach(async () => {
    writeFileSync(join(dir, 'm.js'), 'function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n');
    await run(readFileTool, { path: 'm.js' });
  });

  it('多处匹配时报出现次数并建议加上下文或 replace_all', async () => {
    const r = await run(editFileTool, { path: 'm.js', old_string: 'return 1;', new_string: 'return 2;' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('2 次');
    expect(r.text).toContain('replace_all');
  });

  it('只有空白不同的时候指出缩进问题', async () => {
    const r = await run(editFileTool, {
      path: 'm.js',
      old_string: 'function a() {\n    return 1;\n}',
      new_string: 'x',
    });
    expect(r.text).toContain('缩进');
  });

  it('首行能找到时给出行号', async () => {
    const r = await run(editFileTool, {
      path: 'm.js',
      old_string: 'function b() {\n  return 3;',
      new_string: 'x',
    });
    expect(r.text).toContain('第 4 行');
  });

  it('保留 CRLF 换行风格', async () => {
    writeFileSync(join(dir, 'w.txt'), 'a\r\nb\r\n');
    await run(readFileTool, { path: 'w.txt' });
    await run(editFileTool, { path: 'w.txt', old_string: 'a\nb', new_string: 'a\nc' });
    expect(readFileSync(join(dir, 'w.txt'), 'utf8')).toBe('a\r\nc\r\n');
  });
});

describe('read_file', () => {
  it('分段读取时说明剩余行数和下一个 offset', async () => {
    writeFileSync(join(dir, 'big.txt'), Array.from({ length: 30 }, (_, i) => `line${i + 1}`).join('\n'));
    const r = await run(readFileTool, { path: 'big.txt', offset: 5, limit: 10 });
    expect(r.text).toContain('     5→line5');
    expect(r.text).toContain('offset=15');
    expect(ctx.readState.get(join(dir, 'big.txt'))?.partial).toBe(true);
  });

  it('空文件明确说明', async () => {
    writeFileSync(join(dir, 'e.txt'), '');
    expect((await run(readFileTool, { path: 'e.txt' })).text).toContain('内容为空');
  });
});

describe('glob / grep', () => {
  beforeEach(() => {
    writeFileSync(join(dir, 'old.ts'), 'const foo = 1;\nconst bar = 2;\n');
    utimesSync(join(dir, 'old.ts'), new Date(1000), new Date(1000));
    writeFileSync(join(dir, 'new.ts'), 'export const foo = 3;\n');
    writeFileSync(join(dir, 'x.py'), 'foo = 4\n');
  });

  it('glob 按修改时间倒序', async () => {
    const r = await run(globTool, { pattern: '**/*.ts' });
    expect(r.text.split('\n')).toEqual(['new.ts', 'old.ts']);
  });

  it('grep 默认只返回文件名，支持 type 过滤', async () => {
    const r = await run(grepTool, { pattern: 'foo', type: 'ts' });
    expect(r.text.split('\n').sort()).toEqual(['new.ts', 'old.ts']);
  });

  it('文件接口能成批读时 grep 用它，不再逐个 stat 和读；结果和逐个读一样', async () => {
    const plain = await run(grepTool, { pattern: 'const|foo|bar', output_mode: 'content' });
    const base = ctx.fs;
    const calls = { many: 0, stat: 0, read: 0 };
    // 文件接口是类的实例，方法在原型上，所以用原型链包一层而不是展开
    const wrapped: GuardedFs = Object.assign(Object.create(base) as GuardedFs, {
      stat: (p: string) => {
        calls.stat += 1;
        return base.stat(p);
      },
      readText: (p: string) => {
        calls.read += 1;
        return base.readText(p);
      },
      // 每次只回前两个：调用方要从没返回的那个接着要
      readMany: async (paths: string[]) => {
        calls.many += 1;
        return Promise.all(paths.slice(0, 2).map(async (path) => ({ path, text: await base.readText(path).catch(() => null) })));
      },
    });
    ctx = { ...ctx, fs: wrapped };
    const batched = await run(grepTool, { pattern: 'const|foo|bar', output_mode: 'content' });
    expect(batched.text).toBe(plain.text);
    expect(batched.text.length).toBeGreaterThan(0);
    expect(calls.many).toBeGreaterThan(1);
    // 只有读取本身经过原来的接口（上面的 readMany 自己调的），grep 没有再逐个 stat
    expect(calls.stat).toBe(0);
  });

  it('grep content 模式带行号与上下文，count 模式计数', async () => {
    const c = await run(grepTool, { pattern: 'bar', output_mode: 'content', context: 1, glob: '**/*.ts' });
    expect(c.text).toContain('old.ts:1- const foo = 1;');
    expect(c.text).toContain('old.ts:2: const bar = 2;');
    const n = await run(grepTool, { pattern: 'const', output_mode: 'count', glob: 'old.ts' });
    expect(n.text).toBe('old.ts:2');
  });

  it('grep 分页', async () => {
    const r = await run(grepTool, { pattern: 'foo', head_limit: 1 });
    expect(r.text).toContain('offset=1');
  });

  it('grep 多行匹配', async () => {
    const r = await run(grepTool, {
      pattern: 'foo = 1;\\nconst bar',
      multiline: true,
      output_mode: 'content',
    });
    expect(r.text).toContain('old.ts:1:');
  });
});
