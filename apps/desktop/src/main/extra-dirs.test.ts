import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EXTRA_DIRS_MAX } from '../shared/api';
import { checkExtraDir, ExtraDirError, normalizeDir, resolveExtraDir, resolveExtraDirs, usableExtraDirs } from './extra-dirs';

const p = (s: string) => resolve(s);
const base = { main: p('/work/app'), others: [p('/work/lib')], home: p('/users/me') };

describe('checkExtraDir', () => {
  it.each([
    ['/work/docs', undefined],
    ['/work/app-two', undefined],
    ['/users/me/notes', undefined],
    ['/', 'root'],
    ['/users/me', 'home'],
    ['/users', 'home'],
    ['/users/me/.ssh', 'sensitive'],
    ['/users/me/.aws/sso', 'sensitive'],
    ['/work/app', 'insideMain'],
    ['/work/app/src', 'insideMain'],
    ['/work', 'containsMain'],
    ['/work/lib', 'duplicate'],
    ['/work/lib/src', 'overlap'],
  ])('%s → %s', (dir, issue) => {
    expect(checkExtraDir(p(dir), base)?.issue).toBe(issue);
  });

  it('包含已添加的文件夹也算互相包含，并指出是哪个', () => {
    const others = [p('/data/a/b')];
    expect(checkExtraDir(p('/data/a'), { ...base, others })).toEqual({ issue: 'overlap', other: others[0] });
  });

  it('数量上限；重复的先说重复', () => {
    const others = Array.from({ length: EXTRA_DIRS_MAX }, (_, i) => p(`/data/${i}`));
    expect(checkExtraDir(p('/data/new'), { ...base, others })?.issue).toBe('tooMany');
    expect(checkExtraDir(p('/data/new'), { ...base, others: others.slice(1) })).toBeNull();
    expect(checkExtraDir(others[0]!, { ...base, others })?.issue).toBe('duplicate');
  });
});

describe('读取磁盘的检查', () => {
  let dir: string;
  let main: string;
  let home: string;
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'huaye-dirs-')));
    main = join(dir, 'app');
    home = join(dir, 'home');
    for (const d of ['app/src', 'lib/src', 'docs', 'home/notes']) await mkdir(join(dir, d), { recursive: true });
    await writeFile(join(dir, 'file.txt'), '');
    await symlink(home, join(dir, 'to-home'), 'junction');
    await symlink(join(main, 'src'), join(dir, 'to-src'), 'junction');
  });
  afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  afterEach(() => vi.restoreAllMocks());
  const issue = (input: string, others: string[] = []) =>
    resolveExtraDir(input, main, others, home).then(
      () => null,
      (e: unknown) => (e instanceof ExtraDirError ? e.issue : e),
    );

  it('返回规范化的路径', async () => {
    expect(await resolveExtraDir(join(dir, 'docs', '..', 'lib') + path.sep, main, [], home)).toBe(join(dir, 'lib'));
  });

  it('相对路径、不存在、是文件：拒绝', async () => {
    expect(await issue('lib')).toBe('notAbsolute');
    expect(await issue(join(dir, 'nope'))).toBe('notFound');
    expect(await issue(join(dir, 'file.txt'))).toBe('notFound');
  });

  it('按链接的真实位置再查一遍', async () => {
    expect(await issue(join(dir, 'to-home'))).toBe('home');
    expect(await issue(join(dir, 'to-src'))).toBe('insideMain');
  });

  it('一组文件夹：互相包含时整体失败；没有主文件夹时不允许', async () => {
    expect(await resolveExtraDirs([join(dir, 'lib'), join(dir, 'docs')], main, home)).toEqual([join(dir, 'lib'), join(dir, 'docs')]);
    await expect(resolveExtraDirs([join(dir, 'lib'), join(dir, 'lib', 'src')], main, home)).rejects.toMatchObject({ issue: 'overlap' });
    await expect(resolveExtraDirs([join(dir, 'lib')], undefined, home)).rejects.toMatchObject({ issue: 'noFolder' });
    expect(await resolveExtraDirs([], undefined, home)).toEqual([]);
  });

  it('运行前：不再合规的跳过，其余照常', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await usableExtraDirs(main, [join(dir, 'gone'), main, join(dir, 'lib')], home)).toEqual([join(dir, 'lib')]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(await usableExtraDirs(main, undefined, home)).toEqual([]);
  });

  it('原因按界面语言给出', async () => {
    const e = await resolveExtraDir(join(dir, 'nope'), main, [], home).catch((x: unknown) => x as ExtraDirError);
    if (!(e instanceof ExtraDirError)) throw new Error('应当拒绝');
    expect(e.message).toBe(`找不到这个文件夹：${join(dir, 'nope')}`);
    expect(e.text('en-US')).toContain('can’t be found');
  });

  it.runIf(process.platform === 'win32')('盘符统一为大写', () => {
    expect(normalizeDir('d:\\a\\')).toBe('D:\\a');
  });
});
