import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import type { ApprovalRequest, GuardedFs } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { CheckpointManager } from './checkpoints';
import { readRemoteApprovalTarget } from './files';
import { RemoteProjects, type RemoteLocation } from './remote-projects';

const sh = findLocalShell('sh');
const C = 'cnv_remote';

/** 远程项目的撤销：快照、撤销、对比都经远程的文件接口，快照内容存在本机 */
describe.skipIf(!sh)('检查点——远程项目（本机 sh 当远程）', { timeout: 60_000 }, () => {
  let dataDir: string;
  let root: string;
  let location: RemoteLocation;
  let place: string;
  let store: Store;
  let remote: RemoteProjects;
  let ck: CheckpointManager;
  let base: GuardedFs;
  const script = (s: string) => runLocalScript(sh!, `cd '${root}' || exit 1\n${s}\n`);
  const fsFor = (runId: string) => ck.wrapFs(base, { conversationId: C, runId, projectRoot: place });

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'huaye-ckpt-remote-'));
    root = runLocalScript(sh!, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    script(`mkdir -p src && printf 'one\\ntwo\\n' >src/a.ts && printf 'gone\\n' >del.txt && printf 'same\\n' >same.txt`);
    location = { kind: 'ssh', host: 'box', root };
    place = `ssh://box${root}`;
    store = new Store(':memory:');
    remote = new RemoteProjects({ transportFor: () => localShellTransport(sh!) });
    ck = new CheckpointManager(dataDir, store, remote);
    base = await remote.fs(location);
  });
  afterAll(async () => {
    await remote.closeAll();
    store.close();
    if (root) runLocalScript(sh!, `rm -rf '${root}'`);
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('改、建、删之后：合计按相对路径列出，能逐个对比，撤销后远程的文件回到原样', async () => {
    const fs = fsFor('r1');
    await fs.writeText('src/a.ts', 'one\nTWO\nthree\n');
    await fs.writeText('src/new.ts', 'n\n');
    await fs.remove('del.txt');
    // 写回一样的内容不算改动
    await fs.writeText('same.txt', 'same\n');
    ck.endRun('r1');

    const all = store.listCheckpoints(C);
    expect(all).toHaveLength(1);
    expect(all[0]!.projectRoot).toBe(place);
    // 记的是远程的绝对路径，不是位置串，也不是本机路径
    expect(all[0]!.files.map((f) => f.path).sort()).toEqual([`${root}/del.txt`, `${root}/same.txt`, `${root}/src/a.ts`, `${root}/src/new.ts`]);

    const sum = await ck.summary(C);
    expect(sum.files.map((f) => [f.relPath, f.status, f.added, f.removed]).sort()).toEqual([
      ['del.txt', 'deleted', 0, 1],
      ['src/a.ts', 'modified', 2, 1],
      ['src/new.ts', 'added', 1, 0],
    ]);
    expect((await ck.list(C))[0]!.relFiles.sort()).toEqual(['del.txt', 'same.txt', 'src/a.ts', 'src/new.ts']);
    expect(await ck.diff(all[0]!.id, `${root}/src/a.ts`)).toEqual({ before: 'one\ntwo\n', after: 'one\nTWO\nthree\n' });

    expect(await ck.revert(all[0]!.id)).toEqual({ restored: 4 });
    expect(script('cat src/a.ts del.txt same.txt; ls src')).toBe('one\ntwo\ngone\nsame\na.ts\n');
    expect(store.listCheckpoints(C)).toEqual([]);
  });

  it('同一个文件在远程区分大小写：A.ts 和 a.ts 各记各的', async () => {
    const fs = fsFor('r2');
    script(`printf lower >case.txt`);
    await fs.writeText('case.txt', 'x');
    await fs.writeText('CASE.txt', 'y');
    ck.endRun('r2');
    const files = store.listCheckpoints(C)[0]!.files;
    // Git Bash 下面的文件系统不分大小写，两个名字是同一个文件；快照记录仍然是两条
    expect(files.map((f) => f.path).sort()).toEqual([`${root}/CASE.txt`, `${root}/case.txt`]);
    await ck.revert(store.listCheckpoints(C)[0]!.id);
  });

  it('没有配置远程连接的检查点管理器：远程项目的撤销报「暂不支持」，不去碰本机路径', async () => {
    const fs = fsFor('r3');
    await fs.writeText('src/a.ts', 'changed\n');
    ck.endRun('r3');
    const id = store.listCheckpoints(C)[0]!.id;
    const bare = new CheckpointManager(dataDir, store);
    await expect(bare.revert(id)).rejects.toThrow('远程项目');
    // 合计里这个文件照样列出，只是数不出行数
    expect((await bare.summary(C)).files.map((f) => [f.relPath, f.status])).toEqual([['src/a.ts', 'modified']]);
    await ck.revert(id);
    expect(script('cat src/a.ts')).toBe('one\ntwo\n');
  });

  it('写文件的审批预览：会被覆盖的内容从远程读，还没有的文件是 null', async () => {
    const ask = (path: string): ApprovalRequest => ({
      id: 'q1',
      runId: 'r',
      conversationId: C,
      callId: 'c1',
      reason: '',
      action: { kind: 'write', tool: 'write_file', summary: '', paths: [path] },
    });
    expect(await readRemoteApprovalTarget(base, ask(`${root}/src/a.ts`))).toEqual({ content: 'one\ntwo\n', binary: false, size: 8 });
    expect(await readRemoteApprovalTarget(base, ask(`${root}/src/none.ts`))).toBeNull();
    script("printf 'a\\000b' >src/bin.dat");
    expect(await readRemoteApprovalTarget(base, ask(`${root}/src/bin.dat`))).toEqual({ content: '', binary: true, size: 3 });
    // 审批里的路径不是远程的绝对路径时不去读（比如 Windows 路径混进来）
    await expect(readRemoteApprovalTarget(base, ask('C:\\x\\a.ts'))).rejects.toThrow('no file to preview');
    await expect(readRemoteApprovalTarget(base, undefined)).rejects.toThrow('no file to preview');
  });
});
