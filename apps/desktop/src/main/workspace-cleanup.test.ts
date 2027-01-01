import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { WorkspaceCleanup } from './workspace-cleanup';
import { createWorktree } from './worktree';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir: string;
let repo: string;
let store: Store;
let parent: ProjectRecord;
let running: string[];
let cleanup: WorkspaceCleanup;
const stopServers = vi.fn<(id: string) => Promise<void>>();
const stopTasks = vi.fn<(id: string) => Promise<void>>();
const onProjectsChanged = vi.fn<() => void>();
const closeTerminals = vi.fn<(id: string) => void>();
let openWindows: number[];
/** 同一个库上再建一个，相当于重新启动应用 */
const start = (): WorkspaceCleanup =>
  new WorkspaceCleanup({
    store,
    activeRuns: () => running.map((conversationId) => ({ conversationId })),
    stopServers,
    stopTasks,
    closeTerminals,
    isWindowOpen: (id) => openWindows.includes(id),
    onProjectsChanged,
  });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const branches = (): string[] => git(repo, 'branch', '--format=%(refname:short)').split('\n');

async function copyOf(name: string): Promise<ProjectRecord> {
  const wt = await createWorktree({ projectPath: repo, name, branchPrefix: 'huaye/' });
  return store.addWorktreeProject(parent.id, { name, path: wt.path, branch: wt.branch });
}
const chatIn = (p: ProjectRecord): ConversationRecord => store.createConversation({ title: 't', projectId: p.id });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-cleanup-'));
  repo = join(dir, 'app');
  await mkdir(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'commit.gpgsign', 'false');
  await writeFile(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'c');
  store = new Store(':memory:');
  parent = store.addProject({ name: 'app', path: repo });
  running = [];
  for (const f of [stopServers, stopTasks]) f.mockReset().mockResolvedValue(undefined);
  onProjectsChanged.mockReset();
  closeTerminals.mockReset();
  openWindows = [1, 2];
  cleanup = start();
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('删除会话', () => {
  it('撤销后，不产生消息的请求的用量（标题、子代理等）也回来', () => {
    const conv = store.createConversation({ title: 't' });
    store.addUsage({ conversationId: conv.id, kind: 'title', providerId: 'p', model: 'small', usage: { inputTokens: 30, outputTokens: 4 } });
    store.addUsage({ conversationId: conv.id, kind: 'subagent', model: 'big', usage: { inputTokens: 200, outputTokens: 40, cacheReadTokens: 1000 }, requests: 3 });
    const before = store.conversationUsage(conv.id);
    expect(before.requests).toBe(4);

    const token = cleanup.deleteConversation(conv);
    expect(store.usageReport().totals.requests).toBe(0);
    cleanup.undoDelete(token);
    expect(store.conversationUsage(conv.id)).toEqual(before);
    expect(store.usageRequests(conv.id).map((r) => r.kind).sort()).toEqual(['subagent', 'title']);
  });

  it('还能撤销时不动副本，撤销后会话回到原来的副本里', async () => {
    const copy = await copyOf('x');
    const conv = chatIn(copy);
    const token = cleanup.deleteConversation(conv);
    expect(store.getConversation(conv.id)).toBeUndefined();
    expect(existsSync(copy.path)).toBe(true);

    expect(cleanup.undoDelete(token)).toMatchObject({ id: conv.id, projectId: copy.id });
    // 撤销过的令牌作废，迟到的收尾不能把正在用的副本删掉
    expect(await cleanup.finalizeDelete(token)).toBeNull();
    expect(existsSync(join(copy.path, 'a.txt'))).toBe(true);
    expect(store.getProject(copy.id)).toBeDefined();
    expect(branches()).toEqual(['huaye/x', 'main']);
  });

  it('不能撤销后清掉干净的副本和它的项目记录，之后撤销无效', async () => {
    const copy = await copyOf('x');
    const conv = chatIn(copy);
    const token = cleanup.deleteConversation(conv);
    expect(await cleanup.finalizeDelete(token)).toBeNull();
    expect(existsSync(copy.path)).toBe(false);
    expect(store.getProject(copy.id)).toBeUndefined();
    expect(branches()).toEqual(['main']);
    expect(stopServers).toHaveBeenCalledWith(copy.id);
    expect(stopTasks).toHaveBeenCalledWith(conv.id);
    expect(closeTerminals).toHaveBeenCalledWith(copy.id);
    expect(onProjectsChanged).toHaveBeenCalledTimes(1);
    expect(cleanup.undoDelete(token)).toBeNull();
  });

  it('有没提交的改动时保留副本和项目记录', async () => {
    const copy = await copyOf('x');
    await writeFile(join(copy.path, 'a.txt'), 'two\n');
    expect(await cleanup.finalizeDelete(cleanup.deleteConversation(chatIn(copy)))).toEqual({ path: copy.path, reason: 'changes', count: 1 });
    expect(existsSync(copy.path)).toBe(true);
    expect(store.getProject(copy.id)).toBeDefined();
    // 副本保留时终端也留着，里面可能有正在做的事
    expect(closeTerminals).not.toHaveBeenCalled();
  });

  it('几个会话共用副本时，只有最后一个收尾；还能撤销的也算在用', async () => {
    const copy = await copyOf('x');
    const [a, b, c] = [chatIn(copy), chatIn(copy), chatIn(copy)];
    store.setConversationArchived(c.id, true);
    const [ta, tb] = [cleanup.deleteConversation(a), cleanup.deleteConversation(b)];
    await cleanup.finalizeDelete(ta);
    expect(existsSync(copy.path)).toBe(true);
    const tc = cleanup.deleteConversation(c);
    await cleanup.finalizeDelete(tb);
    expect(existsSync(copy.path)).toBe(true);
    await cleanup.finalizeDelete(tc);
    expect(existsSync(copy.path)).toBe(false);
  });

  it('运行还没停下来时不清理', async () => {
    const copy = await copyOf('x');
    const conv = chatIn(copy);
    const token = cleanup.deleteConversation(conv);
    running = [conv.id];
    expect(await cleanup.finalizeDelete(token)).toEqual({ path: copy.path, reason: 'busy' });
    expect(existsSync(copy.path)).toBe(true);
  });

  it('普通项目里的会话什么都不清理', async () => {
    expect(await cleanup.finalizeDelete(cleanup.deleteConversation(chatIn(parent)))).toBeNull();
    expect(existsSync(join(repo, 'a.txt'))).toBe(true);
    expect(store.getProject(parent.id)).toBeDefined();
    expect(stopServers).not.toHaveBeenCalled();
  });
});

describe('撤销提示没走完就不在了', () => {
  it('窗口关掉后收尾它的删除，别的窗口里还能撤销的不动', async () => {
    const [a, b] = [await copyOf('a'), await copyOf('b')];
    cleanup.deleteConversation(chatIn(a), 1);
    const tb = cleanup.deleteConversation(chatIn(b), 2);
    expect(await cleanup.finishDeletes()).toEqual([]);
    expect(existsSync(a.path)).toBe(true);
    openWindows = [2];
    await cleanup.finishDeletes();
    expect(existsSync(a.path)).toBe(false);
    expect(existsSync(b.path)).toBe(true);
    expect(cleanup.undoDelete(tb)).toMatchObject({ projectId: b.id });
  });

  it('窗口重新加载后收尾它自己的删除，保留的副本报告给它', async () => {
    const copy = await copyOf('x');
    await writeFile(join(copy.path, 'new.txt'), 'n');
    cleanup.deleteConversation(chatIn(copy), 1);
    expect(await cleanup.finishDeletes(2)).toEqual([]);
    expect(await cleanup.finishDeletes(1)).toEqual([{ path: copy.path, reason: 'changes', count: 1 }]);
    expect(await cleanup.finishDeletes(1)).toEqual([]);
  });

  it('应用退出后，下次启动接着收尾；撤销过的、已经收尾的不会再处理', async () => {
    const [clean, dirty, undone, done] = [await copyOf('clean'), await copyOf('dirty'), await copyOf('undone'), await copyOf('done')];
    await writeFile(join(dirty.path, 'new.txt'), 'n');
    cleanup.deleteConversation(chatIn(clean), 1);
    cleanup.deleteConversation(chatIn(dirty), 1);
    cleanup.undoDelete(cleanup.deleteConversation(chatIn(undone), 1));
    await writeFile(join(done.path, 'new.txt'), 'n');
    await cleanup.finalizeDelete(cleanup.deleteConversation(chatIn(done), 1));

    expect(await start().finishDeletes(1)).toEqual([{ path: dirty.path, reason: 'changes', count: 1 }]);
    expect(existsSync(clean.path)).toBe(false);
    expect(store.getProject(clean.id)).toBeUndefined();
    expect(existsSync(undone.path)).toBe(true);
    expect(await start().finishDeletes(1)).toEqual([]);
  });
});

describe('移除项目', () => {
  it('干净的副本清掉，有内容的保留并报告；项目文件不动', async () => {
    const [clean, dirty, ahead] = [await copyOf('clean'), await copyOf('dirty'), await copyOf('ahead')];
    const conv = chatIn(clean);
    await writeFile(join(dirty.path, 'new.txt'), 'n');
    await writeFile(join(ahead.path, 'a.txt'), 'two\n');
    git(ahead.path, 'commit', '-qam', 'work');
    // 没清理成功也不能让移除本身失败
    stopServers.mockRejectedValueOnce(new Error('stuck'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const kept = await cleanup.removeProject(parent.id);
    warn.mockRestore();
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(
      expect.arrayContaining([
        { path: dirty.path, reason: 'changes', count: 1 },
        { path: ahead.path, reason: 'commits', count: 1 },
      ]),
    );
    expect(existsSync(clean.path)).toBe(false);
    expect(existsSync(join(dirty.path, 'new.txt'))).toBe(true);
    expect(branches()).toEqual(['huaye/ahead', 'huaye/dirty', 'main']);
    expect(store.listProjects()).toEqual([]);
    expect(existsSync(join(repo, 'a.txt'))).toBe(true);
    // 会话还在，只是不再属于任何项目
    expect(store.getConversation(conv.id)?.projectId).toBeUndefined();
  });

  it('副本里的会话正在运行时保留副本', async () => {
    const copy = await copyOf('x');
    running = [chatIn(copy).id];
    expect(await cleanup.removeProject(parent.id)).toEqual([{ path: copy.path, reason: 'busy' }]);
    expect(existsSync(copy.path)).toBe(true);
  });

  it('移除后再撤销删除会话，会话仍能恢复，只是没有项目', async () => {
    const conv = chatIn(parent);
    const token = cleanup.deleteConversation(conv);
    await cleanup.removeProject(parent.id);
    expect(cleanup.undoDelete(token)).toMatchObject({ id: conv.id });
    expect(store.getConversation(conv.id)?.projectId).toBeUndefined();
  });
});
