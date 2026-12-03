import { describe, expect, it, beforeEach } from 'vitest';
import { newId, type CanonicalMessage } from '@huaye/shared';
import { Store, type SecretCodec } from './store';
import { migrate, schemaVersion } from './db';

const rot: SecretCodec = {
  encrypt: (s) => 'enc:' + [...s].reverse().join(''),
  decrypt: (s) => [...s.slice(4)].reverse().join(''),
};

const msg = (role: CanonicalMessage['role'], text: string, extra?: Partial<CanonicalMessage>): CanonicalMessage => ({
  id: newId('msg'),
  role,
  content: [{ type: 'text', text }],
  createdAt: Date.now(),
  ...extra,
});

describe('Store', () => {
  let s: Store;
  beforeEach(() => {
    s = new Store(':memory:', rot);
  });

  it('migrates to latest version', () => {
    const v = s.db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(v.user_version).toBe(schemaVersion());
  });

  it('settings merge with defaults', () => {
    expect(s.getSettings().theme).toBe('system');
    s.updateSettings({ theme: 'dark', onboarded: true });
    expect(s.getSettings()).toMatchObject({ theme: 'dark', onboarded: true, accent: 'indigo' });
  });

  it('stores provider keys encrypted and exposes only hint', () => {
    const p = s.upsertProvider({ name: 'OpenAI', protocol: 'openai', apiKey: 'sk-test-1234' });
    expect(p.hasKey).toBe(true);
    expect(p.keyHint).toBe('1234');
    const raw = s.db.prepare('SELECT api_key_enc FROM providers').get() as { api_key_enc: string };
    expect(raw.api_key_enc).not.toContain('sk-test');
    expect(s.getProviderConfig(p.id)?.apiKey).toBe('sk-test-1234');
    // undefined 保持原 key
    s.upsertProvider({ id: p.id, name: 'OpenAI 2', protocol: 'openai' });
    expect(s.getProviderConfig(p.id)?.apiKey).toBe('sk-test-1234');
    s.upsertProvider({ id: p.id, name: 'OpenAI 2', protocol: 'openai', apiKey: '' });
    expect(s.getProvider(p.id)?.hasKey).toBe(false);
  });

  it('addModels appends new ids only; refreshModelMetadata updates without adding or deleting', () => {
    const p = s.upsertProvider({ name: 'A', protocol: 'anthropic', apiKey: 'k' });
    const base = { providerId: p.id, contextWindow: 1000, maxOutputTokens: 100, capabilities: { vision: true, tools: true, thinking: false } };
    expect(s.addModels(p.id, [{ ...base, id: 'm1', displayName: 'M1' }, { ...base, id: 'm2', displayName: 'M2' }])).toEqual(['m1', 'm2']);
    // 已存在的跳过，新的排到末尾
    expect(s.addModels(p.id, [{ ...base, id: 'm1', displayName: 'changed' }, { ...base, id: 'custom', displayName: 'custom' }])).toEqual(['custom']);
    expect(s.listModels(p.id).map((m) => [m.id, m.displayName])).toEqual([['m1', 'M1'], ['m2', 'M2'], ['custom', 'custom']]);

    // 清单里没有 custom、多了 m3：不删 custom，也不加 m3
    const n = s.refreshModelMetadata(p.id, [
      { ...base, id: 'm1', displayName: 'M1 new', contextWindow: 5000 },
      { ...base, id: 'm3', displayName: 'M3' },
    ]);
    expect(n).toBe(1);
    expect(s.listModels(p.id).map((m) => [m.id, m.displayName, m.contextWindow])).toEqual([
      ['m1', 'M1 new', 5000],
      ['m2', 'M2', 1000],
      ['custom', 'custom', 1000],
    ]);
    s.deleteProvider(p.id);
    expect(s.listModels()).toHaveLength(0);
  });

  it('capability overrides merge into effective caps and survive metadata refresh', () => {
    const p = s.upsertProvider({ name: 'A', protocol: 'openai', apiKey: 'k' });
    const base = { providerId: p.id, contextWindow: 1000, maxOutputTokens: 100, capabilities: { vision: false, tools: true, thinking: false } };
    s.addModels(p.id, [{ ...base, id: 'qwen', displayName: 'Qwen' }]);
    expect(s.getModel(p.id, 'qwen')?.capabilityOverrides).toBeUndefined();

    s.setModelCapabilityOverrides(p.id, 'qwen', { vision: true });
    expect(s.getModel(p.id, 'qwen')).toMatchObject({ capabilities: { vision: true, tools: true, thinking: false }, capabilityOverrides: { vision: true } });

    // 刷新：识别值更新（thinking 变 true），修正保留
    s.refreshModelMetadata(p.id, [{ ...base, id: 'qwen', displayName: 'Qwen', capabilities: { vision: false, tools: true, thinking: true } }]);
    expect(s.getModel(p.id, 'qwen')).toMatchObject({ capabilities: { vision: true, thinking: true }, capabilityOverrides: { vision: true } });

    // 修正值等于识别值时也保留：用户的明确意图，不随识别结果漂移
    s.setModelCapabilityOverrides(p.id, 'qwen', { vision: true, thinking: false });
    expect(s.getModel(p.id, 'qwen')?.capabilities).toMatchObject({ vision: true, thinking: false });

    s.setModelCapabilityOverrides(p.id, 'qwen', null);
    expect(s.getModel(p.id, 'qwen')).toMatchObject({ capabilities: { vision: false, thinking: true } });
    expect(s.getModel(p.id, 'qwen')?.capabilityOverrides).toBeUndefined();
    const raw = s.db.prepare('SELECT capabilities, capability_overrides FROM models').get() as Record<string, unknown>;
    expect(raw.capability_overrides).toBeNull();
    expect(JSON.parse(String(raw.capabilities))).toEqual({ vision: false, tools: true, thinking: true });
  });

  it('migration drops unused disabled models and keeps the rest as usable', () => {
    const p = s.upsertProvider({ name: 'A', protocol: 'openai', apiKey: 'k' });
    const base = { providerId: p.id, contextWindow: 1000, maxOutputTokens: 100, capabilities: { vision: false, tools: true, thinking: false } };
    const ids = ['on', 'off-unused', 'off-override', 'off-conv', 'off-project', 'off-default', 'off-title', 'off-other-provider-conv'];
    s.addModels(p.id, ids.map((id) => ({ ...base, id, displayName: id })));
    s.db.prepare(`UPDATE models SET enabled = 0 WHERE id LIKE 'off-%'`).run();
    s.setModelCapabilityOverrides(p.id, 'off-override', { vision: true });
    s.createConversation({ providerId: p.id, model: 'off-conv' });
    // 同名模型但属于别的服务商，不算在用
    s.createConversation({ providerId: 'other', model: 'off-other-provider-conv' });
    const proj = s.addProject({ name: 'x', path: 'D:/tmp/x' });
    s.updateProject(proj.id, { providerId: p.id, model: 'off-project' });
    s.updateSettings({ defaultProviderId: p.id, defaultModel: 'off-default', titleModel: 'off-title' });

    // 回退一个版本再迁移，只重放最后一条
    s.db.exec(`PRAGMA user_version = ${schemaVersion() - 1}`);
    migrate(s.db);

    expect(s.listModels(p.id).map((m) => m.id).sort()).toEqual(
      ['on', 'off-override', 'off-conv', 'off-project', 'off-default', 'off-title'].sort(),
    );
    const disabled = s.db.prepare('SELECT COUNT(*) AS n FROM models WHERE enabled = 0').get() as { n: number };
    expect(disabled.n).toBe(0);
  });

  it('settings without thinkingEffort default to medium', () => {
    expect(s.getSettings().thinkingEffort).toBe('medium');
    s.updateSettings({ thinkingEffort: 'high' });
    expect(s.getSettings().thinkingEffort).toBe('high');
  });

  it('conversations, messages, search, truncate, restore', () => {
    const c = s.createConversation({ title: '你好世界' });
    const m1 = msg('user', '第一条 alpha');
    const m2 = msg('assistant', '回复 beta');
    const m3 = msg('user', '第二条 gamma');
    s.appendMessage(c.id, m1);
    s.appendMessage(c.id, m2);
    s.appendMessage(c.id, m3);
    expect(s.listMessages(c.id).map((m) => m.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(s.listConversations({ query: 'beta' })).toHaveLength(1);
    expect(s.listConversations({ query: '世界' })).toHaveLength(1);
    expect(s.listConversations({ query: 'zzz' })).toHaveLength(0);
    const removed = s.truncateFrom(c.id, m2.id);
    expect(removed.map((m) => m.id)).toEqual([m2.id, m3.id]);
    expect(s.listMessages(c.id)).toHaveLength(1);

    const all = s.listMessages(c.id);
    s.deleteConversation(c.id);
    expect(s.listMessages(c.id)).toHaveLength(0);
    s.restoreConversation(c, all);
    expect(s.getConversation(c.id)?.title).toBe('你好世界');
    expect(s.listMessages(c.id)).toHaveLength(1);
  });

  it('pinned conversations sort first and project filter works', () => {
    const prj = s.addProject({ name: 'p', path: 'D:/p' });
    const a = s.createConversation({ title: 'a' });
    const b = s.createConversation({ title: 'b', projectId: prj.id });
    s.updateConversation(a.id, { pinned: true });
    expect(s.listConversations()[0]!.id).toBe(a.id);
    expect(s.listConversations({ projectId: prj.id }).map((c) => c.id)).toEqual([b.id]);
    expect(s.listConversations({ projectId: null }).map((c) => c.id)).toEqual([a.id]);
    // 同路径重复添加返回同一项目
    expect(s.addProject({ name: 'p2', path: 'D:/p' }).id).toBe(prj.id);
  });

  it('stores per-conversation compaction overrides and clears them', () => {
    const c = s.createConversation({ compaction: { ratio: 0.6 } });
    expect(s.getConversation(c.id)?.compaction).toEqual({ ratio: 0.6 });
    s.updateConversation(c.id, { compaction: { maxTokens: 50_000 } });
    expect(s.getConversation(c.id)?.compaction).toEqual({ maxTokens: 50_000 });
    s.updateConversation(c.id, { compaction: undefined });
    expect(s.getConversation(c.id)).not.toHaveProperty('compaction');
    // 被手改成非法值时退回全局，而不是把坏值交给压缩逻辑
    s.db.prepare('UPDATE conversations SET compaction = ? WHERE id = ?').run('{"ratio":3}', c.id);
    expect(s.getConversation(c.id)).not.toHaveProperty('compaction');
  });

  it('usage summary aggregates by model', () => {
    const c = s.createConversation();
    s.appendMessage(c.id, msg('assistant', 'x', { meta: { model: 'gpt', usage: { inputTokens: 10, outputTokens: 5 } } }));
    s.appendMessage(c.id, msg('assistant', 'y', { meta: { model: 'gpt', usage: { inputTokens: 1, outputTokens: 1 } } }));
    expect(s.usageSummary(c.id)).toEqual([{ model: 'gpt', inputTokens: 11, outputTokens: 6, messages: 2 }]);
  });

  it('audit keeps structured refs and tolerates legacy / malformed rows', () => {
    const summaryRef = { key: 'action.shell', params: { command: 'ls' } };
    const reasonRef = { key: 'decision.execAsk', params: { mode: { key: 'decision.mode.ask' } } };
    s.addAudit({ ts: 1, tool: 'shell', kind: 'execute', summary: '执行 ls', summaryRef, verdict: 'ask', reason: '请求模式：执行命令前需要确认', reasonRef });
    // 旧版本写入的记录没有引用列；损坏的 JSON 也不应让列表读取失败
    s.db
      .prepare(`INSERT INTO audit_log(ts, tool, kind, summary, verdict, reason, reason_ref) VALUES(2, 'read_file', 'read', '读取 a', 'allow', 'ok', '{"bad":1}')`)
      .run();
    const [legacy, fresh] = s.listAudit();
    expect(fresh).toMatchObject({ summary: '执行 ls', summaryRef, reasonRef });
    expect(legacy).toMatchObject({ summary: '读取 a', reason: 'ok' });
    expect(legacy!.summaryRef).toBeUndefined();
    expect(legacy!.reasonRef).toBeUndefined();
  });

  it('rules, audit, decks, checkpoints, secrets', () => {
    const r = s.addRule({ effect: 'allow', pattern: 'Shell(git status*)', scope: 'global' });
    expect(s.listRules()).toHaveLength(1);
    s.deleteRule(r.id);
    expect(s.listRules()).toHaveLength(0);

    const id = s.addAudit({ ts: 1, tool: 'shell', kind: 'execute', summary: 'ls', verdict: 'allow', reason: 'ok' });
    s.setAuditOutcome(id, 'ok');
    expect(s.listAudit()[0]).toMatchObject({ tool: 'shell', outcome: 'ok' });

    const d = s.saveDeck({ title: 'T', deck: { slides: [] } });
    const d2 = s.saveDeck({ id: d.id, title: 'T2', deck: { slides: [1] } });
    expect(d2.version).toBe(2);

    s.addCheckpoint({ id: 'ck', conversationId: 'c', runId: 'r', projectRoot: 'D:/p', files: [{ path: 'D:/p/a', blob: null }], createdAt: 1 });
    expect(s.listCheckpoints('c')[0]!.files).toHaveLength(1);

    s.setSecret('tavily', 'tv-secret');
    expect(s.getSecret('tavily')).toBe('tv-secret');
    s.setSecret('tavily', null);
    expect(s.getSecret('tavily')).toBeUndefined();
  });
});
