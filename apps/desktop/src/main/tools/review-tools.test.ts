import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolRegistry, type ToolContext, type ToolOutput } from '@huaye/agent-core';
import type { ReviewBlock } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { hostToolName, hostTools } from '../cli-host-tools';
import type { HostTool } from './index';
import { reviewTools } from './review-tools';

const root = resolve('/work/app');
const tool = (projectRoot = root): HostTool => reviewTools({ conversationId: 'c', projectRoot })[0]!;
const finding = { file: 'src/a.ts', line: 3, severity: 'high', title: '标题', detail: '说明' };

/** 与两种引擎一致：先按 schema 解析，再执行 */
function run(input: unknown, projectRoot = root): Promise<ToolOutput> {
  const t = tool(projectRoot);
  // 这个工具不使用上下文
  return t.execute(t.inputSchema.parse(input), {} as ToolContext<ToolServices>);
}
const blockOf = (out: ToolOutput): ReviewBlock => {
  const [b] = out.display ?? [];
  if (b?.type !== 'review') throw new Error('没有审查结果');
  return b;
};
const textOf = (out: ToolOutput): string => out.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

describe('report_review', () => {
  it('is only offered when a project is open', () => {
    expect(reviewTools({ conversationId: 'c', projectRoot: null })).toEqual([]);
  });

  it('shows the findings with distinct ids', async () => {
    const out = await run({ summary: '总体可以', findings: [finding, { ...finding, line: undefined, severity: 'low' }] });
    const block = blockOf(out);
    expect(block.summary).toBe('总体可以');
    expect(block.findings[0]).toMatchObject(finding);
    expect(block.findings[1]!.line).toBeUndefined();
    expect(new Set(block.findings.map((f) => f.id)).size).toBe(2);
    expect(textOf(out)).toContain('2 个问题');
  });

  it('accepts a review without findings', async () => {
    const out = await run({ findings: [] });
    expect(blockOf(out)).toEqual({ type: 'review', findings: [] });
    expect(textOf(out)).toContain('没有发现问题');
  });

  it('turns absolute paths inside the project into relative ones', async () => {
    const outside = resolve('/other/b.ts');
    const block = blockOf(await run({ findings: [{ ...finding, file: resolve(root, 'src/a.ts') }, { ...finding, file: outside }, { ...finding, file: './src/c.ts' }] }));
    expect(block.findings.map((f) => f.file)).toEqual(['src/a.ts', outside.replace(/\\/g, '/'), 'src/c.ts']);
  });

  it('rejects malformed input', () => {
    const { inputSchema } = tool();
    const bad = [
      {},
      { findings: [{ ...finding, severity: 'critical' }] },
      { findings: [{ ...finding, line: 0 }] },
      { findings: [{ ...finding, title: ' ' }] },
      { findings: [{ ...finding, detail: 'x'.repeat(4001) }] },
      { findings: Array.from({ length: 51 }, () => finding) },
    ];
    for (const input of bad) expect(inputSchema.safeParse(input).success, JSON.stringify(input).slice(0, 80)).toBe(false);
  });

  it('is exposed to the Claude CLI engine', () => {
    const registry = new ToolRegistry<ToolServices>().register(tool());
    expect(hostTools(registry).has(hostToolName('report_review'))).toBe(true);
  });
});

describe('report_review：项目根与文件路径写法不同，但指向同一位置', () => {
  let dir: string;
  let long: string;
  let link: string;

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'huaye-review-')));
    long = join(dir, 'a long project name');
    link = join(dir, 'link');
    mkdirSync(join(long, 'src'), { recursive: true });
    writeFileSync(join(long, 'src', 'a.ts'), '');
    symlinkSync(long, link, 'junction');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const shown = async (projectRoot: string, ...files: string[]): Promise<string[]> =>
    blockOf(await run({ findings: files.map((file) => ({ ...finding, file })) }, projectRoot)).findings.map((f) => f.file);
  const slash = (p: string): string => p.replace(/\\/g, '/');

  it('根在链接之下、文件是真实路径，或者反过来；文件已被删掉也一样', async () => {
    expect(await shown(link, join(long, 'src', 'a.ts'), join(long, 'src', 'gone.ts'))).toEqual(['src/a.ts', 'src/gone.ts']);
    expect(await shown(long, join(link, 'src', 'a.ts'))).toEqual(['src/a.ts']);
  });

  it.runIf(process.platform === 'win32')('Windows：根是 8.3 短路径，或文件是短路径', async (t) => {
    // cmd 的 %~s 给出短路径；经环境变量传入，免得和命令本身的引号混在一起
    const short = execSync('for %I in ("%HUAYE_P%") do @echo %~sI', { encoding: 'utf8', env: { ...process.env, HUAYE_P: long } }).trim();
    // 盘上可以关掉短名生成，此时拿到的仍是长路径
    if (!/~\d/.test(basename(short))) return t.skip();
    expect(await shown(short, join(long, 'src', 'a.ts'))).toEqual(['src/a.ts']);
    expect(await shown(long, join(short, 'src', 'a.ts'))).toEqual(['src/a.ts']);
  });

  it('名字以 .. 开头的文件算项目内', async () => {
    expect(await shown(long, join(long, '..notes.ts'))).toEqual(['..notes.ts']);
  });

  it('项目外的文件仍给完整路径，经项目内的链接指到外面的也是', async () => {
    mkdirSync(join(dir, 'outside'));
    symlinkSync(join(dir, 'outside'), join(long, 'escape'), 'junction');
    const outside = [join(dir, 'outside', 'b.ts'), join(long, 'escape', 'b.ts')];
    expect(await shown(link, ...outside)).toEqual(outside.map(slash));
  });
});
