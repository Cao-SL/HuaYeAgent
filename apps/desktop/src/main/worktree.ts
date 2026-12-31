import { execFile } from 'node:child_process';
import { mt } from './i18n';
import { constants, existsSync } from 'node:fs';
import { appendFile, copyFile, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newId } from '@huaye/shared';
import { WORKTREE_COPY_LIMITS, type KeptWorktree, type WorktreeSkip, type WorktreeSkipReason, type WorktreeStatus } from '../shared/api';
import { gitStatus, isGitRepo } from './git';
import { resolveBin } from './resolve-bin';

const WORKTREES_DIR = join('.huaye', 'worktrees');
/** 写进 .git/info/exclude 而不是 .gitignore：副本是本机的事，不该改动仓库里的文件 */
// 只排除副本目录：.huaye 下还有项目说明和技能，那些是要进版本库的
// 开头的 **/ 不能省：中间带斜杠的规则只匹配仓库根，项目是仓库的子目录时就排除不到
const EXCLUDE_ENTRY = '**/.huaye/worktrees/';
const OLD_EXCLUDE_ENTRY = '.huaye/worktrees/';
const INCLUDE_FILE = '.worktreeinclude';
const SLUG_MAX = 40;
const COPY_MAX_BYTES = WORKTREE_COPY_LIMITS.fileMB * 1024 * 1024;
const COPY_MAX_TOTAL_BYTES = WORKTREE_COPY_LIMITS.totalGB * 1024 * 1024 * 1024;
/** 每种跳过原因给界面举几个例子就够，几千个文件名没人看 */
const SKIP_EXAMPLES = 3;
/** Windows 上用这些名字建目录会失败 */
const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/;

class GitError extends Error {}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, reject) => {
    let bin: string;
    try {
      bin = resolveBin('git');
    } catch {
      reject(new GitError('没有找到 Git，请先安装'));
      return;
    }
    execFile(
      bin,
      // 副本的路径比原项目长几十个字符，Windows 上容易越过 260 的限制
      ['-c', 'core.longpaths=true', '-c', 'core.quotepath=false', ...args],
      { cwd, maxBuffer: 100 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' } },
      (err, stdout, stderr) => {
        if (!err) done(stdout);
        else if (err.code === 'ENOENT' && existsSync(cwd)) reject(new GitError('没有找到 Git，请先安装'));
        else reject(new GitError(stderr.trim() || err.message));
      },
    );
  });
}

const succeeds = (cwd: string, args: string[]): Promise<boolean> =>
  git(cwd, args).then(
    () => true,
    () => false,
  );

function createError(e: unknown): Error {
  const raw = e instanceof Error ? e.message : String(e);
  const exists = raw.match(/a branch named '([^']+)' already exists/);
  if (exists) return new Error(mt('worktree.branchExists', { branch: exists[1] ?? '' }));
  const conflict = raw.match(/cannot lock ref '[^']+': 'refs\/heads\/([^']+)' exists/);
  if (conflict) return new Error(mt('worktree.branchConflict', { branch: conflict[1] ?? '' }));
  // git 先打印进度（Preparing worktree…），真正的原因在 fatal / error 那一行
  const line = raw.split('\n').find((l) => /^(fatal|error):/.test(l)) ?? raw.split('\n')[0] ?? raw;
  return new Error(mt('worktree.createFailed', { reason: line.replace(/^(fatal|error):\s*/, '') }));
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, '');
}

function withSuffix(slug: string): string {
  const suffix = newId().slice(0, 6);
  return slug ? `${slug.slice(0, SLUG_MAX - suffix.length - 1).replace(/-+$/, '')}-${suffix}` : suffix;
}

async function pickSlug(projectPath: string, name: string, branchPrefix: string): Promise<string> {
  const base = slugify(name);
  const taken = async (slug: string): Promise<boolean> =>
    existsSync(join(projectPath, WORKTREES_DIR, slug)) ||
    (await succeeds(projectPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branchPrefix}${slug}`]));
  let slug = base && !RESERVED_NAMES.test(base) ? base : withSuffix(base);
  while (await taken(slug)) slug = withSuffix(base);
  return slug;
}

async function excludeFromGit(projectPath: string): Promise<void> {
  // 项目自己也可能是别的仓库的 worktree，那时 .git 是文件；info/exclude 只在公共目录里生效
  const common = resolve(projectPath, (await git(projectPath, ['rev-parse', '--git-common-dir'])).trim());
  const file = join(common, 'info', 'exclude');
  const current = await readFile(file, 'utf8').catch(() => '');
  const lines = current.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(EXCLUDE_ENTRY)) return;
  if (lines.includes(OLD_EXCLUDE_ENTRY)) {
    // 新规则包含旧的，原地换掉，不留两条
    await writeFile(file, current.split('\n').map((l) => (l.trim() === OLD_EXCLUDE_ENTRY ? l.replace(OLD_EXCLUDE_ENTRY, EXCLUDE_ENTRY) : l)).join('\n'));
    return;
  }
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}${EXCLUDE_ENTRY}\n`);
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** 把 .worktreeinclude 列出的、被 git 忽略的文件复制进副本。单个文件出问题只跳过：副本已经建好，不该因此失败 */
async function copyIncluded(from: string, to: string, maxTotalBytes: number): Promise<{ copied: number; skipped: WorktreeSkip[] }> {
  const skips = new Map<WorktreeSkipReason, WorktreeSkip>();
  const skip = (reason: WorktreeSkipReason, names: readonly string[]): void => {
    const entry = skips.get(reason) ?? { reason, count: 0, examples: [] };
    skips.set(reason, entry);
    entry.count += names.length;
    entry.examples.push(...names.slice(0, SKIP_EXAMPLES - entry.examples.length));
  };
  let copied = 0;
  const text = await readFile(join(from, INCLUDE_FILE), 'utf8').catch(() => '');
  const files = new Set<string>();
  const nested = new Set<string>();
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const pattern = line.trim().replace(/\\/g, '/');
    if (!pattern || pattern.startsWith('#')) continue;
    if (pattern.startsWith('/') || /^[a-z]:/i.test(pattern) || pattern.split('/').includes('..')) {
      skip('outside', [pattern]);
      continue;
    }
    try {
      // 匹配交给 git：只列被忽略的文件，glob 规则也不用自己实现一遍
      const out = await git(from, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', `:(glob)${pattern}`]);
      for (const f of out.split('\0')) {
        if (!f) continue;
        // 结尾是 / 的是嵌套仓库，git 不会列出里面的文件。其他独立副本也在其中，但没人想复制它们，不必提
        if (!f.endsWith('/')) files.add(f);
        else if (!f.startsWith('.huaye/worktrees/')) nested.add(f);
      }
    } catch {
      skip('invalid', [pattern]);
    }
  }
  skip('nestedRepo', [...nested]);

  const root = await realpath(from);
  const all = [...files];
  let total = 0;
  for (const rel of all.slice(0, WORKTREE_COPY_LIMITS.files)) {
    const src = join(from, rel);
    try {
      const info = await lstat(src);
      // 符号链接可能指向项目外，复制它等于把外面的内容带进来
      if (!info.isFile() || !inside(root, await realpath(src))) skip('notFile', [rel]);
      else if (info.size > COPY_MAX_BYTES) skip('tooLarge', [rel]);
      else if (total + info.size > maxTotalBytes) skip('overTotal', [rel]);
      else {
        const dest = join(to, rel);
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(src, dest, constants.COPYFILE_FICLONE);
        total += info.size;
        copied++;
      }
    } catch (e) {
      console.warn('[worktree] 没有复制到副本：', rel, e);
      skip('error', [rel]);
    }
  }
  skip('tooMany', all.slice(WORKTREE_COPY_LIMITS.files));
  return { copied, skipped: [...skips.values()].filter((s) => s.count > 0) };
}

export interface CreatedWorktree {
  /** 副本里与原项目对应的目录；项目是仓库的子目录时，它也是副本的子目录 */
  path: string;
  branch: string;
  copied: number;
  skipped: WorktreeSkip[];
}

export async function createWorktree(input: {
  projectPath: string;
  name: string;
  branchPrefix: string;
  /** 复制文件的总大小上限；只有测试会改，免得真的写 1 GB */
  maxCopyBytes?: number;
}): Promise<CreatedWorktree> {
  const { projectPath, name, branchPrefix } = input;
  // isGitRepo 把所有错误都当成「不是仓库」，没装 Git 要单独说清楚
  await git(projectPath, ['--version']);
  if (!(await isGitRepo(projectPath))) throw new Error(mt('worktree.notRepo'));
  // 新版 git 会在空仓库里建出一个没有内容的副本，所以自己先查
  if (!(await succeeds(projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']))) {
    throw new Error(mt('worktree.noCommits'));
  }
  if (!(await succeeds(projectPath, ['check-ref-format', '--branch', `${branchPrefix}x`]))) {
    throw new Error(mt('worktree.badPrefix', { prefix: branchPrefix }));
  }

  const slug = await pickSlug(projectPath, name, branchPrefix);
  const branch = `${branchPrefix}${slug}`;
  const root = join(projectPath, WORKTREES_DIR, slug);
  const prefix = (await git(projectPath, ['rev-parse', '--show-prefix'])).trim();
  await excludeFromGit(projectPath);
  try {
    await git(projectPath, ['worktree', 'add', '-b', branch, root, 'HEAD']);
  } catch (e) {
    throw createError(e);
  }
  // prefix 以 / 结尾，用 resolve 去掉，否则和别处拼出来的同一路径对不上
  const path = resolve(root, prefix);
  // 子目录可能还没提交过，副本里就没有它
  await mkdir(path, { recursive: true });
  return { path, branch, ...(await copyIncluded(projectPath, path, input.maxCopyBytes ?? COPY_MAX_TOTAL_BYTES)) };
}

const countCommits = async (cwd: string, args: string[]): Promise<number> => Number((await git(cwd, ['rev-list', '--count', ...args])).trim());

/** 不在分支上时，只有这个副本的 HEAD 指着的提交数；在分支上时为 0，提交有分支保着 */
async function detachedCommits(path: string): Promise<number> {
  if (await succeeds(path, ['symbolic-ref', '-q', 'HEAD'])) return 0;
  return countCommits(path, ['HEAD', '--not', '--branches', '--remotes']);
}

export async function worktreeStatus(path: string): Promise<WorktreeStatus> {
  if (!existsSync(path)) return { exists: false, dirty: false, changedFiles: 0, unpushed: 0 };
  // 两个都让 git 给成绝对路径：否则一个是绝对的、一个是相对的，Windows 短路径（RUNNER~1）下 git 用长路径、我们拼出来的是短路径，明明是同一个目录却比不上
  const [gitDir, commonDir] = (await git(path, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])).trim().split('\n');
  // 副本的 .git 文件丢了的话，git 会往上找到原项目，报出来的是原项目的状态
  if (!gitDir || resolve(gitDir) === resolve(commonDir ?? '')) throw new Error(mt('worktree.notWorktree'));
  const changedFiles = (await gitStatus(path)).files.length;
  const unpushed = await countCommits(path, ['@{upstream}..HEAD']).catch(async () => {
    // 没有上游分支：只存在于这个分支上的提交都算没推送
    const current = (await git(path, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim();
    return countCommits(path, ['HEAD', '--not', ...(current ? [`--exclude=${current}`] : []), '--branches', '--remotes']);
  });
  const detached = await detachedCommits(path);
  return { exists: true, dirty: changedFiles > 0, changedFiles, unpushed, ...(detached ? { detachedCommits: detached } : {}) };
}

/** 副本自己的根目录。登记的 path 在项目是仓库子目录时指向副本里的子目录 */
function worktreeRoot(projectPath: string, path: string): string {
  const base = join(projectPath, WORKTREES_DIR);
  // 只删自己建的目录：path 来自数据库，指到别处时宁可报错
  if (!inside(base, path)) throw new Error(mt('worktree.notOurs'));
  return join(base, relative(base, path).split(sep)[0]!);
}

export async function removeWorktree(input: { projectPath: string; path: string; branch?: string; force?: boolean }): Promise<void> {
  const { projectPath, path, branch, force = false } = input;
  const root = worktreeRoot(projectPath, path);
  const slug = basename(root);

  if (existsSync(root)) {
    if (!force) {
      const { changedFiles, detachedCommits: detached } = await worktreeStatus(root);
      if (changedFiles > 0) throw new Error(mt('worktree.dirty', { count: changedFiles }));
      if (detached) throw new Error(mt('worktree.detached', { count: detached }));
    } else if (await detachedCommits(root)) {
      // 用户同意丢弃的是没提交的改动；已经提交过的东西留一条分支，万一要用还找得回来
      const sha = (await git(root, ['rev-parse', '--short', 'HEAD'])).trim();
      const prefix = branch?.endsWith(slug) ? branch.slice(0, -slug.length) : '';
      await git(root, ['branch', `${prefix}rescued-${sha}`, 'HEAD']);
    }
    const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir'])).trim();
    try {
      await git(projectPath, ['worktree', 'remove', ...(force ? ['--force'] : []), root]);
    } catch (e) {
      // Windows 上有终端停在副本里时，文件都删了但最外层目录删不掉，git 照样注销这个副本。
      // 登记信息没了就算删除成功，剩下的空目录尽力清理
      if (existsSync(gitDir)) throw new Error(mt('worktree.removeFailed', { reason: (e as Error).message }), { cause: e });
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
    }
  } else {
    // 目录被手动删掉时登记还在，会让下面的删分支失败，所以先清理。
    // 不用 worktree prune：它会把所有暂时访问不到的副本都注销，例如用户放在移动硬盘上的。
    // 已经没有登记时会报错，忽略即可
    await succeeds(projectPath, ['worktree', 'remove', root]);
  }
  if (!branch) return;
  try {
    const own = await countCommits(projectPath, [`refs/heads/${branch}`, '--not', 'HEAD', `--exclude=${branch}`, '--branches']);
    if (own === 0) await git(projectPath, ['branch', '-d', branch]);
  } catch {
    // 分支已经不在、或 git 认为没合并：留着，不强删
  }
}

/**
 * 只在这个副本里、还没合并到别处的提交数。看副本的分支和它现在的 HEAD：在副本里另开分支工作时，提交在后者上。
 * 推送到远端的同名分支不算合并：PR 可能还开着。压缩合并认不出来，会当成没合并，结果是多留一个副本，不会丢东西。
 */
async function unmergedCommits(projectPath: string, root: string, branch?: string): Promise<number> {
  const tips: string[] = [];
  const own = new Set<string>();
  if (branch && (await succeeds(projectPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]))) {
    tips.push(`refs/heads/${branch}`);
    own.add(branch);
  }
  if (existsSync(root)) {
    tips.push((await git(root, ['rev-parse', 'HEAD'])).trim());
    const current = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim();
    if (current) own.add(current);
  }
  if (!tips.length) return 0;
  const names = [...own];
  return countCommits(projectPath, [
    ...tips,
    '--not',
    'HEAD',
    ...names.map((b) => `--exclude=${b}`),
    '--branches',
    ...names.map((b) => `--exclude=*/${b}`),
    '--remotes',
  ]);
}

/**
 * 不再有会话使用这个副本时收尾：里面没有没提交的改动、也没有没合并的提交，才连同登记和分支一起删掉，返回 null；
 * 否则什么都不动，返回保留的原因。不抛错：删除会话、移除项目不该因为清理失败而失败。
 */
export async function releaseWorktree(input: {
  projectPath: string;
  path: string;
  branch?: string;
  /** 确定要删之后、动手之前：停掉还占用着目录的进程 */
  beforeRemove?(): Promise<void>;
}): Promise<KeptWorktree | null> {
  const { projectPath, path, branch } = input;
  let root = path;
  try {
    root = worktreeRoot(projectPath, path);
    // 目录已经被手动删掉时没有什么可保留的，只清登记；没合并的分支由下面的检查留住
    if (existsSync(root)) {
      const { changedFiles } = await worktreeStatus(root);
      if (changedFiles) return { path: root, reason: 'changes', count: changedFiles };
      const commits = await unmergedCommits(projectPath, root, branch);
      if (commits) return { path: root, reason: 'commits', count: commits };
    }
    await input.beforeRemove?.();
    await removeWorktree({ projectPath, path });
  } catch (e) {
    console.warn('[worktree] 没有清理独立副本：', root, e);
    return { path: root, reason: 'failed', detail: e instanceof Error ? e.message : String(e) };
  }
  if (branch) {
    try {
      // 用 -D：-d 只认上游和当前分支，已经合并到别的分支时也会拒绝；有没有合并上面自己查过，删之前再查一次
      if ((await unmergedCommits(projectPath, root, branch)) === 0) await git(projectPath, ['branch', '-D', branch]);
    } catch (e) {
      // 分支已经不在，或正签出在别处：留着，副本本身已经清理完
      console.warn('[worktree] 没有删除分支：', branch, e);
    }
  }
  return null;
}
