import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import { gitBranches, gitCheckout, gitCommit, gitInit, gitShow, gitSnapshot, gitStage, gitStatus, gitUnstage, isGitRepo, remoteGit, type GitRun } from './git';
import { RemoteProjects } from './remote-projects';

const sh = findLocalShell('sh');

/** 提交说明里各种会被 shell 解释的字符：经远程跑时一个都不能变 */
const MESSAGE = `第一行：it's "quoted" $HOME \`date\` \\n 100%\n\n第二段；&& | > < * ? # !\n`;

describe('本机的 git', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'huaye-git-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

  it('不是仓库：状态说不是，概况没有；初始化之后是', async () => {
    expect(await gitStatus(dir)).toEqual({ isRepo: false, files: [] });
    expect(await gitSnapshot(dir)).toBeUndefined();
    await gitInit(dir);
    await writeFile(join(dir, 'a.txt'), 'one\n');
    const st = await gitStatus(dir);
    expect(st.isRepo).toBe(true);
    expect(st.files).toEqual([{ path: 'a.txt', index: '?', worktree: '?' }]);
    expect(await gitSnapshot(dir)).toContain('a.txt');
  });
});

describe.skipIf(!sh)('远程的 git（本机 sh 当远程）', { timeout: 120_000 }, () => {
  let root: string;
  let remote: RemoteProjects;
  let run: GitRun;
  const script = (s: string) => runLocalScript(sh!, `cd '${root}' || exit 1\n${s}\n`);

  beforeAll(async () => {
    root = runLocalScript(sh!, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    remote = new RemoteProjects({ transportFor: () => localShellTransport(sh!) });
    const rt = await remote.runtime({ kind: 'ssh', host: 'box', root });
    run = remoteGit(remote.executorOf(rt), rt.root);
  });
  afterAll(async () => {
    await remote.closeAll();
    if (root) runLocalScript(sh!, `rm -rf '${root}'`);
  });

  it('从不是仓库到提交、切分支，整条路都在远程的目录里', async () => {
    expect(await isGitRepo(run)).toBe(false);
    expect(await gitStatus(run)).toEqual({ isRepo: false, files: [] });
    expect(await gitSnapshot(run)).toBeUndefined();

    await gitInit(run);
    // 提交要有作者；只写进这个临时仓库
    script(`git config user.name tester && git config user.email tester@example.invalid && git config commit.gpgsign false`);
    script(`printf 'one\\n' >a.txt && mkdir -p 'dir with space' && printf 'x\\n' >'dir with space/它 的.txt'`);

    const before = await gitStatus(run);
    expect(before.isRepo).toBe(true);
    expect(before.files.map((f) => [f.path, f.index, f.worktree]).sort()).toEqual([
      ['a.txt', '?', '?'],
      ['dir with space/它 的.txt', '?', '?'],
    ]);

    await gitStage(run, ['a.txt', 'dir with space/它 的.txt']);
    expect((await gitStatus(run)).files.every((f) => f.index === 'A')).toBe(true);
    await gitUnstage(run, ['dir with space/它 的.txt']);
    expect((await gitStatus(run)).files.find((f) => f.path.startsWith('dir'))).toMatchObject({ index: '?' });

    await gitCommit(run, MESSAGE);
    expect(script('git log -1 --format=%B')).toBe(`${MESSAGE}\n`);
    expect(await gitShow(run, 'HEAD', 'a.txt')).toBe('one\n');
    // 没有的版本或文件给空串，不抛错
    expect(await gitShow(run, 'HEAD', 'nope.txt')).toBe('');

    script(`printf 'two\\n' >a.txt`);
    expect((await gitStatus(run)).files.find((f) => f.path === 'a.txt')).toMatchObject({ index: ' ', worktree: 'M' });
    await gitStage(run, ['a.txt']);
    expect(await gitShow(run, '', 'a.txt')).toBe('two\n');

    const main = (await gitBranches(run)).current;
    await gitCheckout(run, 'feat/x');
    expect(await gitBranches(run)).toEqual({ current: 'feat/x', all: ['feat/x', main].sort() });
    await gitCheckout(run, main);
    expect((await gitBranches(run)).current).toBe(main);

    const snap = await gitSnapshot(run);
    expect(snap).toContain(`## ${main}`);
    expect(snap).toContain('最近提交');
  });

  it('git 报的错原样带回来', async () => {
    await expect(run(['checkout', 'no-such-branch-xyz'])).rejects.toThrow(/no-such-branch-xyz/);
  });
});

describe('远程连不上和「不是仓库」要分开', () => {
  const answered = (message: string, exitCode = 128): Error => Object.assign(new Error(message), { exitCode });

  it('git 自己答了不是仓库：认英文的提示；提示是别的语言时再问一次工作区', async () => {
    const english: GitRun = async () => Promise.reject(answered('fatal: not a git repository (or any of the parent directories): .git'));
    expect(await gitStatus(english)).toEqual({ isRepo: false, files: [] });

    const asked: string[][] = [];
    const localized: GitRun = async (args) => {
      asked.push(args);
      return Promise.reject(answered('致命错误：不是 git 仓库'));
    };
    expect(await gitStatus(localized)).toEqual({ isRepo: false, files: [] });
    expect(asked.map((a) => a.at(-1))).toEqual(['--untracked-files=all', '--is-inside-work-tree']);
  });

  it('连不上：状态、对比都报错，不说成「不是仓库」「文件是新加的」', async () => {
    const down: GitRun = async () => Promise.reject(new Error('ssh: connect to host box port 22: Connection refused'));
    await expect(gitStatus(down)).rejects.toThrow('Connection refused');
    await expect(gitShow(down, 'HEAD', 'a.txt')).rejects.toThrow('Connection refused');
    // wsl.exe 启动失败、远程没装 git 也有退出码，但不是 git 的回答
    await expect(gitStatus(async () => Promise.reject(answered('sh: git: command not found', 127)))).rejects.toThrow('command not found');
    await expect(gitShow(async () => Promise.reject(answered('There is no distribution with the supplied name.', 4294967295)), 'HEAD', 'a.txt')).rejects.toThrow('no distribution');
    // 这个版本里没有这个文件（git 答的）：空串
    expect(await gitShow(async () => Promise.reject(answered("fatal: path 'a.txt' does not exist in 'HEAD'")), 'HEAD', 'a.txt')).toBe('');
  });

  it('是仓库但取状态失败（比如索引坏了）：把 git 的话报出来', async () => {
    const broken: GitRun = async (args) => (args.includes('rev-parse') ? 'true\n' : Promise.reject(answered('fatal: index file corrupt')));
    await expect(gitStatus(broken)).rejects.toThrow('index file corrupt');
  });
});
