import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorktree, removeWorktree, slugify, worktreeStatus } from './worktree';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir: string;
let repo: string;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const branches = (): string[] => git(repo, 'branch', '--format=%(refname:short)').split('\n');

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [p, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, p)), { recursive: true });
    await writeFile(join(root, p), content);
  }
}

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  git(path, 'init', '-b', 'main');
  // CI 上可能没有全局身份，开发机上可能强制签名
  git(path, 'config', 'user.name', 'test');
  git(path, 'config', 'user.email', 'test@example.com');
  git(path, 'config', 'commit.gpgsign', 'false');
  git(path, 'config', 'core.autocrlf', 'false');
}

function commitAll(cwd: string, message = 'c'): void {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-m', message);
}

const create = (name = 'Fix login', projectPath = repo, branchPrefix = 'huaye/') => createWorktree({ projectPath, name, branchPrefix });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-wt-'));
  repo = join(dir, 'app');
  await initRepo(repo);
  await put(repo, { 'a.txt': 'one\n', '.gitignore': '.env*\nsecrets/\n*.bin\n' });
  commitAll(repo);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('slugify', () => {
  it('只留小写字母、数字和短横线', () => {
    expect(slugify('  Fix: Login/Bug #42! ')).toBe('fix-login-bug-42');
    expect(slugify('../../etc')).toBe('etc');
    expect(slugify('修复登录')).toBe('');
    expect(slugify(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
  });
});

describe('createWorktree', () => {
  it('在新分支上建副本，两边的文件互不影响', async () => {
    const wt = await create();
    expect(wt).toEqual({ path: join(repo, '.huaye', 'worktrees', 'fix-login'), branch: 'huaye/fix-login', copied: 0, skipped: [] });
    expect(git(wt.path, 'branch', '--show-current')).toBe('huaye/fix-login');
    await writeFile(join(wt.path, 'a.txt'), 'two\n');
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('重名、名字为空或是系统保留名时加后缀', async () => {
    await create();
    const again = await create();
    expect(again.branch).toMatch(/^huaye\/fix-login-[a-z0-9]{6}$/);
    git(repo, 'branch', 'huaye/taken');
    expect((await create('taken')).branch).toMatch(/^huaye\/taken-[a-z0-9]{6}$/);
    expect((await create('修复登录')).branch).toMatch(/^huaye\/[a-z0-9]{6}$/);
    expect((await create('con')).branch).toMatch(/^huaye\/con-[a-z0-9]{6}$/);
  });

  it('exclude 不重复追加，保留已有内容', async () => {
    const file = join(repo, '.git', 'info', 'exclude');
    await put(repo, { '.git/info/exclude': 'mine' });
    await create('one');
    await create('two');
    expect(await readFile(file, 'utf8')).toBe('mine\n**/.huaye/worktrees/\n');
  });

  it('旧写法的 exclude 原地换成新的，其他内容不动', async () => {
    await put(repo, { '.git/info/exclude': '# x\r\n.huaye/worktrees/\r\nmine\r\n' });
    await create();
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toBe('# x\r\n**/.huaye/worktrees/\r\nmine\r\n');
  });

  it('项目自己就是 worktree 时写到公共目录的 exclude', async () => {
    const linked = join(dir, 'linked');
    git(repo, 'worktree', 'add', '-b', 'side', linked);
    const wt = await create('x', linked);
    expect(wt.path).toBe(join(linked, '.huaye', 'worktrees', 'x'));
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain('.huaye/worktrees/');
    expect(git(linked, 'status', '--porcelain')).toBe('');
  });

  it('项目是仓库的子目录时，返回副本里对应的子目录', async () => {
    await put(repo, { 'packages/web/index.ts': 'x' });
    commitAll(repo);
    const project = join(repo, 'packages', 'web');
    const wt = await create('sub', project);
    expect(wt.path).toBe(join(project, '.huaye', 'worktrees', 'sub', 'packages', 'web'));
    expect(existsSync(join(wt.path, 'index.ts'))).toBe(true);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    await removeWorktree({ projectPath: project, path: wt.path, branch: wt.branch });
    expect(existsSync(join(project, '.huaye', 'worktrees', 'sub'))).toBe(false);
  });

  it('说清楚为什么建不了', async () => {
    const plain = join(dir, 'plain');
    await mkdir(plain);
    await expect(create('x', plain)).rejects.toThrow('不是 Git 仓库');
    const empty = join(dir, 'empty');
    await initRepo(empty);
    await expect(create('x', empty)).rejects.toThrow('没有任何提交');
    await expect(create('x', repo, '-bad/')).rejects.toThrow('不能用作分支前缀');
    git(repo, 'branch', 'team');
    await expect(create('x', repo, 'team/')).rejects.toThrow('已有分支 team');
  });
});

describe('.worktreeinclude', () => {
  it('只复制被忽略的文件，不越界', async () => {
    await writeFile(join(dir, 'outside.env'), 'no');
    await put(repo, {
      '.env': 'KEY=1',
      'apps/web/.env.local': 'KEY=2',
      'secrets/deep/key.pem': 'pem',
      'untracked.txt': '没被忽略',
      '.worktreeinclude': [
        '\uFEFF# 注释',
        '',
        '.env',
        '**/.env.*',
        'secrets/',
        'untracked.txt',
        'a.txt',
        '../outside.env',
        join(dir, 'outside.env'),
        '/etc/passwd',
      ].join('\r\n'),
    });
    const wt = await create();
    expect(wt.copied).toBe(3);
    expect(wt.skipped).toHaveLength(3);
    expect(await readFile(join(wt.path, '.env'), 'utf8')).toBe('KEY=1');
    expect(await readFile(join(wt.path, 'apps/web/.env.local'), 'utf8')).toBe('KEY=2');
    expect(await readFile(join(wt.path, 'secrets/deep/key.pem'), 'utf8')).toBe('pem');
    expect(existsSync(join(wt.path, 'untracked.txt'))).toBe(false);
    // 复制来的都是被忽略的文件，副本应当仍是干净的
    expect((await worktreeStatus(wt.path)).dirty).toBe(false);
  });

  it('不把别的副本里的文件也复制过来', async () => {
    await put(repo, { '.env': '1', '.worktreeinclude': '**/.env' });
    expect((await create('one')).copied).toBe(1);
    expect((await create('two')).copied).toBe(1);
  });

  it('跳过过大的文件和指向外面的链接', async () => {
    await put(repo, { 'big.bin': '', '.worktreeinclude': '*.bin' });
    await truncate(join(repo, 'big.bin'), 50 * 1024 * 1024 + 1);
    await writeFile(join(dir, 'outside.txt'), 'no');
    // Windows 上没开开发者模式时不能建符号链接
    const linked = await symlink(join(dir, 'outside.txt'), join(repo, 'link.bin')).then(
      () => true,
      () => false,
    );
    const wt = await create();
    expect(wt.copied).toBe(0);
    expect(wt.skipped).toHaveLength(linked ? 2 : 1);
    expect(existsSync(join(wt.path, 'big.bin'))).toBe(false);
    expect(existsSync(join(wt.path, 'link.bin'))).toBe(false);
  });

  it('超过数量上限时停下并说明', async () => {
    await put(repo, Object.fromEntries(Array.from({ length: 2003 }, (_, i) => [`secrets/${i}`, ''])));
    await put(repo, { '.worktreeinclude': 'secrets/' });
    const wt = await create();
    expect(wt.copied).toBe(2000);
    expect(wt.skipped).toEqual(['其余 3 个文件（最多复制 2000 个）']);
  });

  it('合计超过总大小上限的不复制，放得下的继续', async () => {
    await put(repo, { 'secrets/a': 'x'.repeat(60), 'secrets/b': 'x'.repeat(60), 'secrets/c': 'x'.repeat(30), '.worktreeinclude': 'secrets/' });
    const wt = await createWorktree({ projectPath: repo, name: 'x', branchPrefix: 'huaye/', maxCopyBytes: 100 });
    expect(wt.copied).toBe(2);
    expect(wt.skipped).toEqual(['另有 1 个文件（合计最多复制 1 GB）']);
    expect(existsSync(join(wt.path, 'secrets/b'))).toBe(false);
  });
});

describe('worktreeStatus', () => {
  it('统计改动的文件和没推送的提交', async () => {
    const wt = await create();
    expect(await worktreeStatus(wt.path)).toEqual({ exists: true, dirty: false, changedFiles: 0, unpushed: 0 });
    await put(wt.path, { 'a.txt': 'two\n', 'new/b.txt': 'b', 'new/c.txt': 'c' });
    expect(await worktreeStatus(wt.path)).toEqual({ exists: true, dirty: true, changedFiles: 3, unpushed: 0 });
    commitAll(wt.path);
    expect(await worktreeStatus(wt.path)).toEqual({ exists: true, dirty: false, changedFiles: 0, unpushed: 1 });

    git(dir, 'init', '--bare', 'remote.git');
    git(wt.path, 'remote', 'add', 'origin', join(dir, 'remote.git'));
    git(wt.path, 'push', '-u', 'origin', wt.branch);
    expect((await worktreeStatus(wt.path)).unpushed).toBe(0);
  });

  it('目录不在时 exists 为 false；不把原项目的状态当成副本的', async () => {
    const wt = await create();
    await rm(join(wt.path, '.git'));
    await expect(worktreeStatus(wt.path)).rejects.toThrow('不是独立副本');
    await rm(wt.path, { recursive: true });
    expect(await worktreeStatus(wt.path)).toEqual({ exists: false, dirty: false, changedFiles: 0, unpushed: 0 });
  });
});

describe('removeWorktree', () => {
  it('干净的副本连同没有新提交的分支一起删除', async () => {
    const wt = await create();
    await removeWorktree({ projectPath: repo, ...wt });
    expect(existsSync(wt.path)).toBe(false);
    expect(branches()).toEqual(['main']);
  });

  it('分支上有新提交时保留分支', async () => {
    const wt = await create();
    await put(wt.path, { 'a.txt': 'two\n' });
    commitAll(wt.path);
    await removeWorktree({ projectPath: repo, ...wt });
    expect(existsSync(wt.path)).toBe(false);
    expect(branches()).toEqual(['huaye/fix-login', 'main']);
  });

  it('有没提交的改动时报错，什么都不删；force 才丢弃', async () => {
    const wt = await create();
    await put(wt.path, { 'a.txt': 'two\n', 'new.txt': 'n' });
    await expect(removeWorktree({ projectPath: repo, ...wt })).rejects.toThrow('2 个文件没有提交');
    expect(await readFile(join(wt.path, 'a.txt'), 'utf8')).toBe('two\n');
    await removeWorktree({ projectPath: repo, ...wt, force: true });
    expect(existsSync(wt.path)).toBe(false);
    expect(branches()).toEqual(['main']);
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('提交不属于任何分支时不删；force 时先把它们保到一个分支上', async () => {
    const wt = await create();
    git(wt.path, 'checkout', '-q', '--detach');
    // 分离但没有新提交：没有会丢的东西
    expect(await worktreeStatus(wt.path)).not.toHaveProperty('detachedCommits');
    await put(wt.path, { 'a.txt': 'two\n' });
    commitAll(wt.path);
    const sha = git(wt.path, 'rev-parse', 'HEAD');
    expect(await worktreeStatus(wt.path)).toMatchObject({ dirty: false, detachedCommits: 1 });
    await expect(removeWorktree({ projectPath: repo, ...wt })).rejects.toThrow('1 个提交不属于任何分支');
    expect(existsSync(wt.path)).toBe(true);

    await removeWorktree({ projectPath: repo, ...wt, force: true });
    expect(existsSync(wt.path)).toBe(false);
    const rescued = branches().find((b) => b.startsWith('huaye/rescued-'));
    expect(git(repo, 'rev-parse', rescued!)).toBe(sha);
  });

  it('分离头指针但提交在别的分支上时可以直接删', async () => {
    const wt = await create();
    await put(wt.path, { 'a.txt': 'two\n' });
    commitAll(wt.path);
    git(wt.path, 'checkout', '-q', '--detach');
    await removeWorktree({ projectPath: repo, ...wt });
    expect(existsSync(wt.path)).toBe(false);
    expect(branches()).toEqual(['huaye/fix-login', 'main']);
  });

  it('不注销用户其他暂时访问不到的副本', async () => {
    const other = join(dir, 'usb');
    git(repo, 'worktree', 'add', '-q', '-b', 'usb', other);
    const [kept, gone] = [await create('kept'), await create('gone')];
    await rename(other, `${other}-offline`);
    await rm(gone.path, { recursive: true });
    await removeWorktree({ projectPath: repo, ...kept });
    await removeWorktree({ projectPath: repo, ...gone });
    await rename(`${other}-offline`, other);
    expect(git(other, 'status', '--porcelain')).toBe('');
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(2);
    expect(branches()).toEqual(['main', 'usb']);
  });

  it('目录已被手动删除时清掉登记和分支', async () => {
    const wt = await create();
    await rm(wt.path, { recursive: true });
    await removeWorktree({ projectPath: repo, ...wt });
    expect(branches()).toEqual(['main']);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('有进程停在副本目录里也算删除成功', async () => {
    const wt = await create();
    const child = spawn(process.execPath, ['-e', 'console.log(1);setTimeout(()=>{},30000)'], { cwd: wt.path });
    try {
      await new Promise((done) => child.stdout.once('data', done));
      await removeWorktree({ projectPath: repo, ...wt });
      expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
      expect(branches()).toEqual(['main']);
    } finally {
      const exited = new Promise((done) => child.once('exit', done));
      child.kill();
      await exited;
    }
  });

  it('不删副本目录以外的东西', async () => {
    for (const path of [repo, dir, join(repo, 'src'), join(repo, '.huaye', 'worktrees')]) {
      await expect(removeWorktree({ projectPath: repo, path, force: true })).rejects.toThrow('不能删除');
    }
    expect(existsSync(join(repo, 'a.txt'))).toBe(true);
  });
});
