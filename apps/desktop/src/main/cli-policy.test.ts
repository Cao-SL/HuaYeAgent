import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toInternalCall, type GateCall } from '@huaye/claude-cli';
import { createPermissionChecker } from '@huaye/permissions';
import { createGuardedFs } from '@huaye/sandbox';
import type { PermissionMode } from '@huaye/shared';
import { createBuiltinTools } from '@huaye/tools';
import { createTaskTool, textResult } from '@huaye/agent-core';
import { hostTools } from './cli-host-tools';
import { describeCliCall, expandCliPath, resolveRealPaths } from './cli-policy';

const root = resolve('/work/app');
const tools = createBuiltinTools({ files: true, shell: true, web: true, search: true, image: true, video: false, deck: true });
tools.register(createTaskTool(async () => textResult('')));
const host = hostTools(tools);
const ctx = { cwd: root, projectRoot: root, resolvePath: (p: string) => resolve(root, p) };
const gate = (cliName: string, input: unknown): GateCall => ({ id: 't', cliName, subagent: false, ...toInternalCall(cliName, input) });
const describeCall = (name: string, input: unknown) => describeCliCall(gate(name, input), tools, host, ctx);
const action = (name: string, input: unknown) => {
  const r = describeCall(name, input);
  if (!r.ok) throw new Error(r.error);
  return r.action;
};
const verdict = (name: string, input: unknown, mode: PermissionMode) =>
  createPermissionChecker().check(action(name, input), { mode, projectRoot: root, rules: [] }).verdict;

describe('describeCliCall', () => {
  it.each<[string, unknown, PermissionMode, string]>([
    ['Read', { file_path: 'src/a.ts' }, 'plan', 'allow'],
    ['Edit', { file_path: join(root, 'a.ts'), old_string: 'x', new_string: 'y' }, 'plan', 'deny'],
    ['Edit', { file_path: join(root, 'a.ts'), old_string: 'x', new_string: 'y' }, 'ask', 'ask'],
    ['Write', { file_path: join(root, 'a.ts'), content: '' }, 'auto', 'allow'],
    // 项目外的普通位置。不能用 /etc：在 macOS / Linux 上它是系统目录，任何模式都直接拒绝
    ['Write', { file_path: resolve('/elsewhere/a'), content: '' }, 'auto', 'ask'],
    ['NotebookEdit', { notebook_path: join(root, 'n.ipynb'), new_source: '' }, 'plan', 'deny'],
    ['Bash', { command: 'git status' }, 'plan', 'allow'],
    ['Bash', { command: 'npm publish' }, 'auto', 'ask'],
    ['Bash', { command: 'rm -rf /' }, 'full', 'deny'],
    ['mcp__huaye__web_fetch', { url: 'https://a.test' }, 'auto', 'ask'],
    ['mcp__huaye__generate_image', { prompt: '猫' }, 'ask', 'ask'],
    ['mcp__huaye__generate_image', { prompt: '猫' }, 'auto', 'allow'],
    ['Agent', { description: '调研', prompt: 'x' }, 'plan', 'allow'],
    ['TaskStop', { task_id: '1' }, 'plan', 'allow'],
    // 将来可能出现的工具
    ['BrandNewTool', { x: 1 }, 'plan', 'deny'],
    ['BrandNewTool', { x: 1 }, 'auto', 'ask'],
  ])('%s %j，%s 模式 → %s', (name, input, mode, expected) => {
    expect(verdict(name, input, mode)).toBe(expected);
  });

  // CLI 的 PowerShell 工具只在 Windows 上有，C:\ 也只在 Windows 上是盘符根目录
  it.runIf(process.platform === 'win32')('PowerShell 删盘符根目录，完全模式也拒绝', () => {
    expect(verdict('PowerShell', { command: 'Remove-Item -Recurse -Force C:\\' }, 'full')).toBe('deny');
  });

  it.each([
    ['Read', {}],
    ['Bash', { command: 1 }],
    ['NotebookEdit', {}],
    ['mcp__huaye__generate_image', { prompt: '' }],
    // 没有提供的 MCP 工具，以及冒充内置工具的名字
    ['mcp__other__x', {}],
    ['mcp__huaye__shell', { command: 'ls' }],
  ])('%s %j 说不清楚时报错，不放行', (name, input) => {
    expect(describeCall(name, input).ok).toBe(false);
  });

  it('CLI 特有的参数取值不会被误拒', () => {
    expect(describeCall('Grep', { pattern: 'x', head_limit: 0, '-n': true }).ok).toBe(true);
    expect(describeCall('Bash', { command: 'ls', timeout: 500, run_in_background: true }).ok).toBe(true);
  });

  it.each([
    [{ pattern: '**/*.ts' }, root],
    [{ pattern: 'src/**/*.ts' }, join(root, 'src')],
    [{ pattern: '*.ts', path: '~' }, homedir()],
    [{ pattern: resolve('/etc/**') }, resolve('/etc')],
    [{ pattern: '../*' }, resolve(root, '..')],
    [{ pattern: '~/.ssh/*' }, join(homedir(), '.ssh')],
  ])('Glob %j 的搜索位置', (input, expected) => {
    expect(action('Glob', input).paths).toEqual([expected]);
  });

  it('Grep 的 ~ 按家目录判断', () => {
    expect(action('Grep', { pattern: 'x', path: '~/.ssh' }).paths).toEqual([join(homedir(), '.ssh')]);
    expect(verdict('Grep', { pattern: 'x', path: '~/.ssh' }, 'full')).toBe('deny');
  });
});

describe('expandCliPath', () => {
  it.each([
    ['~', 'win32', join('/h')],
    ['~/a', 'linux', join('/h', 'a')],
    ['~user/a', 'linux', '~user/a'],
    ['/c/Users/x', 'win32', 'c:/Users/x'],
    ['/cygdrive/d', 'win32', 'd:/'],
    ['/c/Users/x', 'linux', '/c/Users/x'],
    ['  src/a ', 'linux', 'src/a'],
  ] as Array<[string, NodeJS.Platform, string]>)('%s（%s）', (p, platform, expected) => {
    expect(expandCliPath(p, platform, '/h')).toBe(expected);
  });
});

describe('resolveRealPaths', () => {
  let dir: string;
  let project: string;
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'huaye-policy-')));
    project = join(dir, 'app');
    await mkdir(join(project, 'src'), { recursive: true });
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'outside', 'secret.txt'), 's');
    // junction 在 Windows 上不需要管理员权限
    await symlink(join(dir, 'outside'), join(project, 'link'), 'junction');
    await symlink(project, join(dir, 'alias'), 'junction');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const fs = () => createGuardedFs({ cwd: project, readRoots: [], writeRoots: [project] });

  it('普通文件只有字面路径', async () => {
    const f = join(project, 'src', 'a.ts');
    expect(await resolveRealPaths([f], 'write', fs(), project)).toEqual({ check: [f], real: [f] });
  });

  it('经链接读取外部文件：按真实位置判断，请求模式下需要批准', async () => {
    const link = join(project, 'link', 'secret.txt');
    const r = await resolveRealPaths([link], 'read', fs(), project);
    expect(r.check).toEqual([link, join(dir, 'outside', 'secret.txt')]);
    const decision = createPermissionChecker().check({ tool: 'read_file', kind: 'read', summary: '', paths: r.check }, { mode: 'ask', projectRoot: project, rules: [] });
    expect(decision.verdict).toBe('ask');
  });

  it('经链接写到外部：直接拒绝', async () => {
    await expect(resolveRealPaths([join(project, 'link', 'new.txt')], 'write', fs(), project)).rejects.toThrow(/不在允许写入/);
  });

  it('额外的文件夹本身是链接时，里面的文件不误判为外部；外面的仍按真实位置', async () => {
    const extra = join(dir, 'extra');
    await symlink(join(dir, 'outside'), extra, 'junction');
    const guarded = createGuardedFs({ cwd: project, readRoots: [], writeRoots: [project, extra] });
    const f = join(extra, 'new.txt');
    expect(await resolveRealPaths([f], 'write', guarded, project, [extra])).toEqual({ check: [f], real: [join(dir, 'outside', 'new.txt')] });
    const other = join(dir, 'other.txt');
    expect((await resolveRealPaths([other], 'read', guarded, project, [extra])).check).toEqual([other]);
  });

  it('项目根是链接、CLI 给的是真实路径：仍算项目内的文件，只按项目的写法判断和显示', async () => {
    const alias = join(dir, 'alias');
    const real = join(project, 'src', 'a.ts');
    const guarded = createGuardedFs({ cwd: alias, readRoots: [], writeRoots: [alias] });
    const r = await resolveRealPaths([real], 'write', guarded, alias);
    expect(r).toEqual({ check: [join(alias, 'src', 'a.ts')], real: [real] });
    const decision = createPermissionChecker().check({ tool: 'write_file', kind: 'write', summary: '', paths: r.check }, { mode: 'auto', projectRoot: alias, rules: [] });
    expect(decision.verdict).toBe('allow');
    // 两种写法都交过去的话，真实路径那条字面上不在项目里，自动模式下每次写文件都要问
    const literal = createPermissionChecker().check({ tool: 'write_file', kind: 'write', summary: '', paths: [real, ...r.check] }, { mode: 'auto', projectRoot: alias, rules: [] });
    expect(literal.verdict).toBe('ask');
  });

  it('项目里的链接指向项目里的另一处：两种写法都交给权限层', async () => {
    await symlink(join(project, 'src'), join(project, 'inner'), 'junction');
    const viaLink = join(project, 'inner', 'a.ts');
    expect((await resolveRealPaths([viaLink], 'write', fs(), project)).check).toEqual([viaLink, join(project, 'src', 'a.ts')]);
  });

  it('项目根目录本身是链接时不误判为外部', async () => {
    const alias = join(dir, 'alias');
    const f = join(alias, 'src', 'a.ts');
    expect((await resolveRealPaths([f], 'read', fs(), alias)).check).toEqual([f]);
  });
});
