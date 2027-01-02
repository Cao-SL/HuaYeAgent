import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { MockProvider } from '@huaye/providers';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import { Store } from '@huaye/storage';
import { AgentService } from './agent-service';
import { AssetStore } from './assets';
import { CheckpointManager } from './checkpoints';
import { ClaudeCliService } from './claude-cli-service';
import { MediaService } from './media-service';
import { ProviderService } from './provider-service';
import { RemoteProjects } from './remote-projects';
import { SkillsService } from './skills-service';
import type { WebService } from './web-service';

const sh = findLocalShell('sh');
const FAKE = fileURLToPath(new URL('../../../../packages/claude-cli/src/testing/fake-cli.mjs', import.meta.url));

/** 远程项目里的一轮对话：提示词、工具、撤销、引擎的选择都按远程来；本机 sh 当「远程」 */
describe.skipIf(!sh)('远程项目里的对话（本机 sh 当远程）', { timeout: 60_000 }, () => {
  let dir: string;
  let root: string;
  let store: Store;
  let remote: RemoteProjects;
  let agent: AgentService;
  let events: Array<AgentEvent & { conversationId: string }>;
  const script = (s: string) => runLocalScript(sh!, `cd '${root}' || exit 1\n${s}\n`);
  const idle = () => vi.waitFor(() => expect(agent.activeRuns()).toEqual([]), { timeout: 20_000 });

  const build = (r: RemoteProjects): AgentService =>
    new AgentService({
      store,
      providers: new ProviderService(store),
      assets: new AssetStore(dir, store),
      checkpoints: new CheckpointManager(dir, store, r),
      media: new MediaService(store),
      web: { searchAvailable: () => false, fetch: () => Promise.reject(new Error('没有联网')), search: () => Promise.reject(new Error('没有联网')) } as unknown as WebService,
      skills: new SkillsService(dir),
      cli: new ClaudeCliService(async () => ({ ok: true, version: '2.1.358', command: { path: process.execPath, prefixArgs: [FAKE] } })),
      dataDir: dir,
      broadcast: (e) => events.push(e),
      conversationUpdated: () => undefined,
      returnToComposer: () => false,
      notify: () => undefined,
      hostTools: () => [],
      remote: r,
    });

  const project = () => store.listProjects()[0] ?? store.addProject({ name: 'app', path: `ssh://box${root}` });
  const open = () => {
    const p = store.upsertProvider({ name: 'mock', protocol: 'mock', baseURL: 'mock://fast' });
    return store.createConversation({ title: 't', providerId: p.id, model: 'mock-fast', mode: 'full', projectId: project().id });
  };
  const lastResult = (id: string): { isError: boolean; text: string } => {
    const r = store
      .listMessages(id)
      .flatMap((m) => m.content)
      .filter((b) => b.type === 'tool_result')
      .at(-1);
    return { isError: !!r?.isError, text: r?.content.map((c) => (c.type === 'text' ? c.text : '')).join('') ?? '' };
  };
  const callTool = async (id: string, name: string, input: object) => {
    await agent.send({ conversationId: id, text: `/tool ${name} ${JSON.stringify(input)}` });
    await idle();
    return lastResult(id);
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'huaye-agent-remote-'));
    root = runLocalScript(sh!, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    script(`mkdir -p src && printf 'export const a = 1;\\n' >src/a.ts && printf '# 说明\\n\\n- 暗号：紫藤七号\\n' >AGENTS.md`);
    store = new Store(':memory:');
    events = [];
    remote = new RemoteProjects({ transportFor: () => localShellTransport(sh!) });
    agent = build(remote);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await remote.closeAll();
    store.close();
    if (root) runLocalScript(sh!, `rm -rf '${root}'`);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('提示词按远程写：主机、系统、根目录是远程的，项目说明从远程读到；工具在远程读写和执行', async () => {
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    const c = open();
    const read = await callTool(c.id, 'read_file', { path: 'src/a.ts' });
    expect(read).toMatchObject({ isError: false });
    expect(read.text).toContain('export const a = 1;');

    const system = spy.mock.calls[0]![0].system ?? '';
    expect(system).toContain('远程主机');
    expect(system).toContain('box');
    expect(system).toContain(root);
    expect(system).toContain('暗号：紫藤七号');
    // 本机是 Windows 时也不能把本机的系统、PowerShell 写进去
    expect(system).not.toMatch(/PowerShell|powershell/);
    expect(system).not.toContain('ssh://');

    const run = await callTool(c.id, 'shell', { command: 'pwd && echo CI=$CI' });
    expect(run.text).toContain(root);
    expect(run.text).toContain('CI=1');

    expect(await callTool(c.id, 'edit_file', { path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 2' })).toMatchObject({ isError: false });
    expect(script('cat src/a.ts')).toBe('export const a = 2;\n');
    // 撤销经远程的文件接口写回
    const ck = store.listCheckpoints(c.id)[0]!;
    await new CheckpointManager(dir, store, remote).revert(ck.id);
    expect(script('cat src/a.ts')).toBe('export const a = 1;\n');
  });

  it('模型设成走 Claude CLI：远程项目里这一轮由自研引擎执行，原因记为远程', async () => {
    type Route = { engine: string; fallback?: string; command?: unknown };
    const spy = vi.spyOn(AgentService.prototype as unknown as { chooseEngine(...a: unknown[]): Promise<Route> }, 'chooseEngine');
    // 和「Claude CLI 引擎」那组测试同样的服务商和模型：项目在本机时这里会选 CLI
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    const c = store.createConversation({ title: 't', providerId: p.id, model: 'claude-test', mode: 'full', projectId: project().id });
    await agent.send({ conversationId: c.id, text: '你好' });
    await vi.waitFor(() => expect(spy.mock.results.length).toBeGreaterThan(0), { timeout: 20_000 });
    const route = await (spy.mock.results[0]!.value as Promise<Route>);
    expect(route).toMatchObject({ engine: 'builtin', fallback: 'remote' });
    expect(route.command).toBeUndefined();
    // 后面是向一个连不上的本机端口发请求，不用等它重试完
    agent.stop(c.id);
    await idle();
  });

  it('连不上：这一轮以读得懂的原因结束，消息留着', async () => {
    // 启动不了的程序：相当于这台电脑上没有 ssh
    const down = new RemoteProjects({ transportFor: () => localShellTransport(join(dir, 'no-such-ssh.exe')) });
    const offline = build(down);
    const c = open();
    events.length = 0;
    await offline.send({ conversationId: c.id, text: '/tool read_file {"path":"src/a.ts"}' });
    await vi.waitFor(() => expect(offline.activeRuns()).toEqual([]), { timeout: 20_000 });
    const all = store.listMessages(c.id);
    expect(all.some((m) => m.role === 'user')).toBe(true);
    const text = JSON.stringify([all.at(-1), events.filter((e) => e.conversationId === c.id)]);
    expect(text).toMatch(/没有找到需要的程序|连不上|登录/);
    expect(text).not.toMatch(/\bat .+:\d+:\d+/);
    await down.closeAll();
  });
});
