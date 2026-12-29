import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, ConversationRecord } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { AgentService } from './agent-service';
import { AssetStore } from './assets';
import { CheckpointManager } from './checkpoints';
import { ClaudeCliService } from './claude-cli-service';
import { MediaService } from './media-service';
import { ProviderService } from './provider-service';
import { SkillsService } from './skills-service';
import type { WebService } from './web-service';

let dir: string;
let store: Store;
let agent: AgentService;
let updates: ConversationRecord[];
let onEvent: (e: AgentEvent & { conversationId: string }) => void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-agent-'));
  store = new Store(':memory:');
  updates = [];
  onEvent = () => undefined;
  agent = new AgentService({
    store,
    providers: new ProviderService(store),
    assets: new AssetStore(dir, store),
    checkpoints: new CheckpointManager(dir, store),
    media: new MediaService(store),
    // 真实实现依赖 electron 的 net；这里用不到网页工具
    web: { searchAvailable: () => false } as unknown as WebService,
    skills: new SkillsService(dir),
    cli: new ClaudeCliService(),
    dataDir: dir,
    broadcast: (e) => onEvent(e),
    conversationUpdated: (c) => updates.push(c),
    notify: () => undefined,
  });
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

/** 标题已定，免得运行结束后还有一次生成标题的请求在后台跑 */
const conversation = (baseURL: string) => {
  const p = store.upsertProvider({ name: 'mock', protocol: 'mock', baseURL });
  return store.createConversation({ title: 't', providerId: p.id, model: 'mock-fast' });
};
const idle = () => vi.waitFor(() => expect(agent.activeRuns()).toEqual([]), { timeout: 10_000 });

describe('运行结束标未读', () => {
  it('正常答完：标未读并广播', async () => {
    const c = conversation('mock://fast');
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(store.getConversation(c.id)?.unread).toBe(true);
    expect(updates.at(-1)).toMatchObject({ id: c.id, unread: true });
  });

  it('没能开始就出错：同样标未读', async () => {
    const c = store.createConversation({ title: 't' });
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(updates.at(-1)).toMatchObject({ id: c.id, unread: true });
  });

  it('用户手动停止：不标', async () => {
    const c = conversation('mock://slow');
    onEvent = (e) => {
      if (e.type === 'text_delta') agent.stop(c.id);
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd?.reason).toBe('cancelled');
    expect(store.getConversation(c.id)?.unread).toBe(false);
    expect(updates.some((u) => u.unread)).toBe(false);
  });

  it('运行期间会话被删除：不报错', async () => {
    const c = store.createConversation({ title: 't' });
    onEvent = (e) => {
      if (e.type === 'run_end') store.deleteConversation(c.id);
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(updates.some((u) => u.unread)).toBe(false);
  });
});
