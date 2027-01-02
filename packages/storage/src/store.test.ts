import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_MAX_PER_SCOPE, newId, type CanonicalMessage, type Usage } from '@huaye/shared';
import { MemoryStoreError, Store, type MemoryWrite, type SecretCodec } from './store';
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

  it('limit overrides apply on top of auto values and survive metadata refresh', () => {
    const p = s.upsertProvider({ name: 'G', protocol: 'openai', apiKey: 'k' });
    const base = { providerId: p.id, capabilities: { vision: false, tools: true, thinking: false } };
    s.addModels(p.id, [{ ...base, id: 'glm', displayName: 'GLM', contextWindow: 128_000, maxOutputTokens: 8_192, limitsSource: 'default' }]);
    expect(s.getModel(p.id, 'glm')).toMatchObject({ contextWindow: 128_000, limitsSource: 'default' });
    expect(s.getModel(p.id, 'glm')?.limitOverrides).toBeUndefined();

    s.setModelLimitOverrides(p.id, 'glm', { contextWindow: 200_000 });
    expect(s.getModel(p.id, 'glm')).toMatchObject({ contextWindow: 200_000, maxOutputTokens: 8_192, limitOverrides: { contextWindow: 200_000 } });

    s.refreshModelMetadata(p.id, [{ ...base, id: 'glm', displayName: 'GLM', contextWindow: 64_000, maxOutputTokens: 4_096, limitsSource: 'inferred' }]);
    expect(s.getModel(p.id, 'glm')).toMatchObject({ contextWindow: 200_000, maxOutputTokens: 4_096, limitsSource: 'inferred' });

    expect(() => s.setModelLimitOverrides(p.id, 'glm', { contextWindow: 10 })).toThrow();

    s.setModelLimitOverrides(p.id, 'glm', null);
    expect(s.getModel(p.id, 'glm')).toMatchObject({ contextWindow: 64_000 });
    expect(s.getModel(p.id, 'glm')?.limitOverrides).toBeUndefined();

    // 手改出来的坏值当作没有修正
    s.db.prepare("UPDATE models SET limit_overrides = '{\"contextWindow\":-1}'").run();
    expect(s.getModel(p.id, 'glm')).toMatchObject({ contextWindow: 64_000 });
  });

  it('model engine choice survives metadata refresh and can be reset', () => {
    const p = s.upsertProvider({ name: 'A', protocol: 'anthropic', apiKey: 'k' });
    const info = { id: 'm', providerId: p.id, displayName: 'M', contextWindow: 1, maxOutputTokens: 1, capabilities: { vision: false, tools: true, thinking: false } };
    s.addModels(p.id, [info]);
    expect(s.getModel(p.id, 'm')?.engine).toBeUndefined();
    s.setModelEngine(p.id, 'm', 'cli');
    s.refreshModelMetadata(p.id, [{ ...info, displayName: 'M2' }]);
    expect(s.getModel(p.id, 'm')).toMatchObject({ displayName: 'M2', engine: 'cli' });
    s.setModelEngine(p.id, 'm', null);
    expect(s.getModel(p.id, 'm')?.engine).toBeUndefined();
  });

  it('reinferModelLimits recomputes inferred values, keeps provider data, fills legacy sources', () => {
    const oa = s.upsertProvider({ name: 'Gateway', protocol: 'openai', apiKey: 'k' });
    const an = s.upsertProvider({ name: 'Anthropic', protocol: 'anthropic', apiKey: 'k' });
    const caps = { vision: true, tools: true, thinking: true };
    const row = (providerId: string, id: string, contextWindow: number, limitsSource?: 'provider' | 'builtin') => ({
      providerId,
      id,
      displayName: id,
      contextWindow,
      maxOutputTokens: 1_000,
      capabilities: caps,
      ...(limitsSource ? { limitsSource } : {}),
    });
    s.addModels(oa.id, [row(oa.id, 'claude@300k', 1_000_000), row(oa.id, 'same', 50_000), row(oa.id, 'stale', 50_000)]);
    s.addModels(an.id, [row(an.id, 'legacy-remote', 777_000), row(an.id, 'fresh-remote', 900_000, 'provider'), row(an.id, 'x@200k', 900_000, 'provider')]);
    s.setModelLimitOverrides(oa.id, 'stale', { contextWindow: 64_000 });

    const infer = (_protocol: string, id: string) =>
      id.endsWith('@300k')
        ? { contextWindow: 300_000, maxOutputTokens: 1_000, limitsSource: 'suffix' as const }
        : id.endsWith('@200k')
          ? { contextWindow: 200_000, maxOutputTokens: 1_000, limitsSource: 'suffix' as const }
          : id === 'same'
            ? { contextWindow: 50_000, maxOutputTokens: 1_000, limitsSource: 'builtin' as const }
            : { contextWindow: 128_000, maxOutputTokens: 8_192, limitsSource: 'default' as const };
    expect(s.reinferModelLimits(infer)).toBe(5);

    const get = (pid: string, id: string) => s.getModel(pid, id);
    expect(get(oa.id, 'claude@300k')).toMatchObject({ contextWindow: 300_000, limitsSource: 'suffix' });
    expect(get(oa.id, 'same')).toMatchObject({ contextWindow: 50_000, limitsSource: 'builtin' });
    // 自动值重算，修正值不受影响
    expect(get(oa.id, 'stale')).toMatchObject({ contextWindow: 64_000, maxOutputTokens: 8_192, limitsSource: 'default' });
    expect(get(an.id, 'legacy-remote')).toMatchObject({ contextWindow: 777_000, limitsSource: 'provider' });
    expect(get(an.id, 'fresh-remote')).toMatchObject({ contextWindow: 900_000, limitsSource: 'provider' });
    expect(get(an.id, 'x@200k')).toMatchObject({ contextWindow: 200_000, limitsSource: 'suffix' });
    // 再跑一次没有变化
    expect(s.reinferModelLimits(infer)).toBe(0);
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

    // 回退到 M6-13 那条之前再迁移；之后加的列先删掉，重放时才不会重复添加（之后的索引迁移带 IF NOT EXISTS，可重放）
    s.db.exec('ALTER TABLE models DROP COLUMN limit_overrides; ALTER TABLE models DROP COLUMN limits_source; ALTER TABLE models DROP COLUMN engine;');
    s.db.exec('DROP TABLE usage_extra; DROP TABLE memories; DROP TABLE scheduled_runs; DROP TABLE scheduled_tasks; ALTER TABLE conversations DROP COLUMN extra_dirs; ALTER TABLE projects DROP COLUMN branch; ALTER TABLE projects DROP COLUMN parent_id;');
    s.db.exec('ALTER TABLE conversations DROP COLUMN archived_at; ALTER TABLE conversations DROP COLUMN unread;');
    s.db.exec(`PRAGMA user_version = ${schemaVersion() - 9}`);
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

  describe('search', () => {
    /** 每个会话放一条消息，返回命中的标题 */
    const add = (title: string, role: CanonicalMessage['role'], content: CanonicalMessage['content']) => {
      const c = s.createConversation({ title });
      s.appendMessage(c.id, { ...msg(role, ''), content });
    };
    const hits = (query: string) => s.listConversations({ query }).map((c) => c.title).sort();

    it('ignores the JSON structure messages are stored in', () => {
      add('a', 'user', [{ type: 'text', text: '你好' }]);
      add('b', 'assistant', [{ type: 'tool_call', id: 't1', name: 'read_file', input: { path: 'a.ts' } }]);
      for (const q of ['type', 'text', 'tool_call', '"', '{', ':', ',']) expect(hits(q), q).toEqual([]);
      add('c', 'assistant', [{ type: 'text', text: '改了 type 字段' }]);
      expect(hits('type')).toEqual(['c']);
    });

    it('finds quotes, backslashes and line breaks', () => {
      add('a', 'assistant', [{ type: 'text', text: '路径 "C:\\temp\\new"\n第二行\t结束' }]);
      add('b', 'user', [{ type: 'text', text: '无关' }]);
      for (const q of ['"C:', 'C:\\temp\\new', 'new"\n第二行', '行\t结']) expect(hits(q), q).toEqual(['a']);
      // 正文里是换行，不是反斜杠加 n
      expect(hits('\\n第二行')).toEqual([]);
    });

    it('treats % _ and ! literally, in titles too', () => {
      add('a', 'user', [{ type: 'text', text: '进度 100% 了!' }]);
      add('b', 'user', [{ type: 'text', text: '进度 1000 了' }]);
      add('my_file', 'user', [{ type: 'text', text: 'x' }]);
      add('myXfile', 'user', [{ type: 'text', text: 'x' }]);
      expect(hits('100%')).toEqual(['a']);
      expect(hits('了!')).toEqual(['a']);
      expect(hits('%')).toEqual(['a']);
      expect(hits('my_file')).toEqual(['my_file']);
    });

    it('is case-insensitive for latin letters and matches across blocks separately', () => {
      add('a', 'assistant', [
        { type: 'text', text: 'Hello 世界' },
        { type: 'text', text: '第二段' },
      ]);
      expect(hits('hELLO 世')).toEqual(['a']);
      expect(hits('第二')).toEqual(['a']);
      expect(hits('世界第二')).toEqual([]);
    });

    it('skips thinking, tool calls and results; attachments match by name only', () => {
      add('a', 'assistant', [
        { type: 'thinking', text: '暗号甲' },
        { type: 'tool_call', id: 't1', name: 'shell', input: { command: '暗号甲' } },
      ]);
      add('b', 'tool', [{ type: 'tool_result', callId: 't1', name: 'shell', content: [{ type: 'text', text: '暗号甲' }] }]);
      expect(hits('暗号甲')).toEqual([]);

      add('c', 'user', [
        { type: 'text', text: '<file name="销量.csv">\n暗号乙\n</file>' },
        { type: 'file', name: '合同.pdf', mimeType: 'application/pdf', source: { kind: 'asset', assetId: 'x' } },
        { type: 'text', text: '看看这两份' },
      ]);
      expect(hits('暗号乙')).toEqual([]);
      expect(hits('file name')).toEqual([]);
      for (const q of ['销量', '合同.pdf', '两份']) expect(hits(q), q).toEqual(['c']);
    });

    it('survives a damaged row', () => {
      add('a', 'user', [{ type: 'text', text: '找我' }]);
      s.db.prepare(`UPDATE messages SET content = '["找我", 1'`).run();
      add('b', 'user', [{ type: 'text', text: '找我' }]);
      s.db.prepare(`INSERT INTO messages(id, conversation_id, seq, role, content, created_at) SELECT 'odd', id, 9, 'user', '["找我"]', 0 FROM conversations WHERE title = 'a'`).run();
      expect(hits('找我')).toEqual(['b']);
    });
  });

  it('lists every conversation unless a limit is given', () => {
    s.db.exec('BEGIN');
    for (let i = 0; i < 620; i++) s.createConversation({ title: `会话 ${i}`, archivedAt: i % 2 ? 1 : undefined });
    s.db.exec('COMMIT');
    expect(s.listConversations()).toHaveLength(620);
    expect(s.listConversations({ query: '会话' })).toHaveLength(620);
    expect(s.listConversations({ limit: 10 })).toHaveLength(10);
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

  it('worktree projects inherit run settings, point to their parent and go away with it', () => {
    const parent = s.addProject({ name: 'p', path: 'D:/p', mode: 'plan' });
    expect(parent).not.toHaveProperty('parentId');
    s.updateProject(parent.id, { sandbox: 'docker', network: false, providerId: 'prv', model: 'm' });
    const input = { name: 'fix', path: 'D:/p/.huaye/worktrees/fix', branch: 'huaye/fix' };
    const wt = s.addWorktreeProject(parent.id, input);
    expect(wt).toMatchObject({ ...input, parentId: parent.id, mode: 'plan', sandbox: 'docker', network: false, providerId: 'prv', model: 'm' });
    expect(s.updateProject(wt.id, { name: 'renamed' })).toMatchObject({ parentId: parent.id, branch: 'huaye/fix' });
    // 同一路径的旧记录被重新登记，不会报唯一约束错误
    expect(s.addWorktreeProject(parent.id, { ...input, branch: 'huaye/fix-2' })).toMatchObject({ id: wt.id, name: 'fix', branch: 'huaye/fix-2' });
    expect(() => s.addWorktreeProject('gone', input)).toThrow();

    const other = s.addProject({ name: 'other', path: 'D:/other' });
    const conv = s.createConversation({ projectId: wt.id });
    s.removeProject(parent.id);
    expect(s.listProjects().map((p) => p.id)).toEqual([other.id]);
    expect(s.getConversation(conv.id)?.projectId).toBeUndefined();
  });

  it('archive and unread change neither updatedAt nor other fields', () => {
    const c = s.createConversation({ title: 'a', pinned: true });
    expect(c.unread).toBe(false);
    expect(c).not.toHaveProperty('archivedAt');
    s.db.prepare('UPDATE conversations SET updated_at = 1000 WHERE id = ?').run(c.id);

    const before = Date.now();
    const archived = s.setConversationArchived(c.id, true);
    expect(archived.archivedAt).toBeGreaterThanOrEqual(before);
    expect(s.setConversationUnread(c.id, true)).toEqual({ ...archived, unread: true });
    expect(archived).toMatchObject({ title: 'a', pinned: true, updatedAt: 1000 });
    // 归档的仍在列表里，由界面过滤
    expect(s.listConversations().map((x) => x.id)).toEqual([c.id]);

    // 改名等普通更新不能把这两个字段冲掉
    expect(s.updateConversation(c.id, { title: 'b' })).toMatchObject({ archivedAt: archived.archivedAt, unread: true });

    expect(s.setConversationArchived(c.id, false)).not.toHaveProperty('archivedAt');
    expect(s.setConversationUnread(c.id, false)).toMatchObject({ unread: false, updatedAt: 1000 });
    expect(() => s.setConversationArchived('nope', true)).toThrow('会话不存在');
    expect(() => s.setConversationUnread('nope', true)).toThrow('会话不存在');
  });

  it('undo delete restores archive and unread state', () => {
    const c = s.createConversation({ title: 'a' });
    s.setConversationArchived(c.id, true);
    const full = s.setConversationUnread(c.id, true);
    s.deleteConversation(c.id);
    s.restoreConversation(full, []);
    expect(s.getConversation(c.id)).toEqual(full);
  });

  it('migration treats existing conversations as read and not archived', () => {
    const c = s.createConversation({ title: 'old' });
    s.db.exec('DROP TABLE usage_extra; DROP TABLE memories; DROP TABLE scheduled_runs; DROP TABLE scheduled_tasks; ALTER TABLE conversations DROP COLUMN extra_dirs; ALTER TABLE projects DROP COLUMN branch; ALTER TABLE projects DROP COLUMN parent_id;');
    s.db.exec('ALTER TABLE conversations DROP COLUMN archived_at; ALTER TABLE conversations DROP COLUMN unread;');
    s.db.exec(`PRAGMA user_version = ${schemaVersion() - 5}`);
    migrate(s.db);
    expect(s.getConversation(c.id)).toEqual(c);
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

  describe('usage', () => {
    // 2026-12-01 23:30 UTC = 12-02 07:30 东八区
    const T = Date.UTC(2026, 11, 1, 23, 30);
    const HOUR = 3_600_000;
    const reply = (createdAt: number, model: string | undefined, usage: Usage) =>
      msg('assistant', 'r', { createdAt, meta: { ...(model ? { model } : {}), usage } });

    let a: string;
    let b: string;
    beforeEach(() => {
      a = s.createConversation({ title: '会话 A' }).id;
      b = s.createConversation({ title: '会话 B' }).id;
      s.appendMessage(a, msg('user', 'q', { createdAt: T }));
      s.appendMessage(a, reply(T, 'claude', { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 20 }));
      s.appendMessage(a, reply(T + HOUR, 'claude', { inputTokens: 1, outputTokens: 2, cacheReadTokens: 130 }));
      s.appendMessage(b, reply(T + 48 * HOUR, 'gpt', { inputTokens: 50, outputTokens: 50 }));
      // 没有 usage 的助手消息、模型缺失、损坏的 meta 都不应让统计出错
      s.appendMessage(b, msg('assistant', 'no usage', { createdAt: T }));
      s.appendMessage(b, reply(T + 48 * HOUR, undefined, { inputTokens: 3, outputTokens: 0 }));
      s.db.prepare("UPDATE messages SET meta = '{bad' WHERE id = (SELECT id FROM messages WHERE conversation_id = ? AND meta IS NULL AND role = 'assistant')").run(b);
    });

    it('reports totals, days, models and conversations', () => {
      const r = s.usageReport({ tzOffsetMinutes: 480 });
      expect(r.totals).toEqual({ inputTokens: 64, outputTokens: 57, cacheReadTokens: 230, cacheWriteTokens: 20, requests: 4 });
      expect(r.byDay.map((d) => [d.day, d.requests])).toEqual([
        ['2026-12-02', 2],
        ['2026-12-04', 2],
      ]);
      expect(r.byModel.map((m) => [m.model, m.requests])).toEqual([
        ['claude', 2],
        ['gpt', 1],
        ['unknown', 1],
      ]);
      expect(r.byConversation.map((c) => [c.title, c.requests, c.lastAt])).toEqual([
        ['会话 A', 2, T + HOUR],
        ['会话 B', 2, T + 48 * HOUR],
      ]);
    });

    it('groups days by the given timezone and filters by time range', () => {
      expect(s.usageReport({ tzOffsetMinutes: 0 }).byDay[0]!.day).toBe('2026-12-01');
      const r = s.usageReport({ since: T + 24 * HOUR });
      expect(r.totals.requests).toBe(2);
      expect(r.byConversation.map((c) => c.title)).toEqual(['会话 B']);
      expect(s.usageReport({ until: T + HOUR }).totals.requests).toBe(1);
      expect(s.usageReport({ since: T + 100 * HOUR })).toEqual({
        totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 },
        byDay: [],
        byModel: [],
        byConversation: [],
        byKind: [],
      });
    });

    it('sums a conversation and lists its requests newest first', () => {
      expect(s.conversationUsage(a)).toEqual({ inputTokens: 11, outputTokens: 7, cacheReadTokens: 230, cacheWriteTokens: 20, requests: 2 });
      const reqs = s.usageRequests(a);
      expect(reqs.map((x) => [x.createdAt, x.cacheReadTokens, x.cacheWriteTokens])).toEqual([
        [T + HOUR, 130, 0],
        [T, 100, 20],
      ]);
      expect(s.usageRequests(b).map((x) => x.model)).toEqual(['unknown', 'gpt']);
      expect(s.usageRequests(a, 1)).toHaveLength(1);
    });

    describe('不产生助手消息的请求（M7-18）', () => {
      const ZERO = { cacheReadTokens: 0, cacheWriteTokens: 0 };
      beforeEach(() => {
        s.addUsage({ conversationId: a, kind: 'title', providerId: 'p1', model: 'small', usage: { inputTokens: 30, outputTokens: 4 }, at: T + HOUR });
        s.addUsage({ conversationId: a, kind: 'subagent', providerId: 'p1', model: 'claude', usage: { inputTokens: 200, outputTokens: 40, cacheReadTokens: 1000 }, requests: 3, at: T + HOUR });
      });

      it('计入合计、按天、按模型、按会话，并按用途分开', () => {
        const r = s.usageReport({ tzOffsetMinutes: 480 });
        expect(r.totals).toEqual({ inputTokens: 294, outputTokens: 101, cacheReadTokens: 1230, cacheWriteTokens: 20, requests: 8 });
        expect(r.byKind).toEqual([
          { kind: 'chat', inputTokens: 64, outputTokens: 57, cacheReadTokens: 230, cacheWriteTokens: 20, requests: 4 },
          { kind: 'subagent', inputTokens: 200, outputTokens: 40, cacheReadTokens: 1000, cacheWriteTokens: 0, requests: 3 },
          { kind: 'title', inputTokens: 30, outputTokens: 4, ...ZERO, requests: 1 },
        ]);
        expect(r.byModel.map((m) => [m.model, m.requests])).toEqual([
          ['claude', 5],
          ['gpt', 1],
          ['small', 1],
          ['unknown', 1],
        ]);
        expect(r.byDay.map((d) => [d.day, d.requests])).toEqual([
          ['2026-12-02', 6],
          ['2026-12-04', 2],
        ]);
        expect(r.byConversation.map((c) => [c.title, c.requests, c.lastAt])).toEqual([
          ['会话 A', 6, T + HOUR],
          ['会话 B', 2, T + 48 * HOUR],
        ]);
        // 每种分法加起来都等于合计
        const tokens = (list: Array<{ inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }>) =>
          list.reduce((n, x) => n + x.inputTokens + x.outputTokens + x.cacheReadTokens + x.cacheWriteTokens, 0);
        for (const group of [r.byDay, r.byModel, r.byConversation, r.byKind]) expect(tokens(group)).toBe(tokens([r.totals]));
      });

      it('时间范围同样作用于流水', () => {
        expect(s.usageReport({ since: T + 24 * HOUR }).byKind.map((k) => k.kind)).toEqual(['chat']);
        expect(s.usageReport({ until: T + HOUR }).totals.requests).toBe(1);
      });

      it('会话累计和逐次请求里都有，带用途', () => {
        expect(s.conversationUsage(a)).toEqual({ inputTokens: 241, outputTokens: 51, cacheReadTokens: 1230, cacheWriteTokens: 20, requests: 6 });
        const reqs = s.usageRequests(a);
        expect(reqs.map((x) => x.kind).sort()).toEqual(['chat', 'chat', 'subagent', 'title']);
        expect(reqs.at(-1)).toMatchObject({ kind: 'chat', createdAt: T });
        expect(new Set(reqs.map((x) => x.id)).size).toBe(4);
      });

      it('全是 0 的不记；会话不存在的不记也不报错；数字收拾成非负整数', () => {
        const before = s.usageReport().totals.requests;
        s.addUsage({ conversationId: a, kind: 'quick', model: 'm', usage: { inputTokens: 0, outputTokens: 0 } });
        s.addUsage({ conversationId: 'gone', kind: 'quick', model: 'm', usage: { inputTokens: 5, outputTokens: 5 } });
        expect(s.usageReport().totals.requests).toBe(before);
        s.addUsage({ conversationId: b, kind: 'review', model: '', usage: { inputTokens: 1.6, outputTokens: -3, cacheReadTokens: Number.NaN }, requests: 0 });
        expect(s.usageRequests(b)[0]).toMatchObject({ kind: 'review', model: 'unknown', inputTokens: 2, outputTokens: 0, cacheReadTokens: 0 });
        expect(s.usageReport().totals.requests).toBe(before + 1);
      });

      it('跟着会话一起删除；撤销删除时一起回来', () => {
        const conv = s.getConversation(a)!;
        const messages = s.listMessages(a);
        const extra = s.listExtraUsage(a);
        expect(extra.map((e) => [e.kind, e.requests])).toEqual([
          ['title', 1],
          ['subagent', 3],
        ]);
        const full = s.conversationUsage(a);
        s.deleteConversation(a);
        expect(s.conversationUsage(a).requests).toBe(0);
        expect(s.db.prepare('SELECT COUNT(*) AS n FROM usage_extra').get()).toEqual({ n: 0 });
        s.restoreConversation(conv, messages, extra);
        expect(s.conversationUsage(a)).toEqual(full);
      });

      it('估算费用：按每个模型各自的价格；没有价格的不当成 0', () => {
        const price = (_provider: string | undefined, model: string) =>
          model === 'claude' ? { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 } : model === 'small' ? { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } : undefined;
        const r = s.usageReport({ tzOffsetMinutes: 480 }, price);
        // claude：消息 (11 入 + 7 出 + 230 读 + 20 写) + 子代理 (200 入 + 40 出 + 1000 读)；small：30 入 + 4 出
        const claude = (211 * 10 + 47 * 50 + 1230 * 1 + 20 * 12.5) / 1e6;
        const small = (30 * 1 + 4 * 5) / 1e6;
        expect(r.totals.cost?.partial).toBe(true);
        expect(r.totals.cost?.usd).toBeCloseTo(claude + small, 12);
        expect(r.byModel.find((m) => m.model === 'claude')?.cost).toEqual({ usd: expect.closeTo(claude, 12), partial: false });
        expect(r.byModel.find((m) => m.model === 'gpt')?.cost).toBeUndefined();
        expect(r.byKind.find((k) => k.kind === 'title')?.cost).toEqual({ usd: expect.closeTo(small, 12), partial: false });
        expect(r.byKind.find((k) => k.kind === 'chat')?.cost?.partial).toBe(true);
        expect(r.byConversation.find((c) => c.title === '会话 B')?.cost).toBeUndefined();
        expect(r.byDay.map((d) => d.cost?.partial)).toEqual([false, undefined]);

        expect(s.conversationUsage(a, price).cost).toEqual({ usd: expect.closeTo(claude + small, 12), partial: false });
        expect(s.conversationUsage(b, price).cost).toBeUndefined();
        const reqs = s.usageRequests(a, undefined, price);
        expect(reqs.find((x) => x.kind === 'title')?.costUsd).toBeCloseTo(small, 12);
        expect(s.usageRequests(b, undefined, price).every((x) => x.costUsd === undefined)).toBe(true);
        // 不传价格时完全没有费用字段
        expect(s.usageReport().totals).not.toHaveProperty('cost');
      });

      it('价格查找拿得到记录里的服务商', () => {
        const asked: Array<[string | undefined, string]> = [];
        s.conversationUsage(a, (provider, model) => {
          asked.push([provider, model]);
          return undefined;
        });
        expect(asked).toContainEqual(['p1', 'small']);
        expect(asked).toContainEqual(['p1', 'claude']);
        // 消息里没记服务商的旧数据
        expect(asked).toContainEqual([undefined, 'claude']);
      });
    });

    it('旧数据库升级后有流水表，原有的用量数字不变', () => {
      const before = s.usageReport({ tzOffsetMinutes: 480 });
      s.db.exec(`DROP TABLE usage_extra; PRAGMA user_version = ${schemaVersion() - 1}`);
      migrate(s.db);
      expect(s.usageReport({ tzOffsetMinutes: 480 })).toEqual(before);
      s.addUsage({ conversationId: a, kind: 'title', model: 'small', usage: { inputTokens: 1, outputTokens: 1 } });
      expect(s.conversationUsage(a).requests).toBe(3);
    });

    it('uses the partial index for time-range queries', () => {
      const plan = s.db
        .prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages m WHERE m.role = 'assistant' AND m.created_at >= ?")
        .all(0) as Array<{ detail: string }>;
      expect(plan.map((p) => p.detail).join(' ')).toContain('idx_msg_usage_time');
    });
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

  it('scheduled tasks: create, overwrite, last run, delete cascades runs', () => {
    const task = s.upsertScheduledTask({
      name: '日报',
      prompt: '整理昨天的提交',
      projectId: 'prj_1',
      providerId: 'p',
      model: 'm',
      mode: 'auto',
      schedule: { kind: 'daily', hour: 9, minute: 0 },
      enabled: true,
    });
    expect(task).toMatchObject({ name: '日报', projectId: 'prj_1', enabled: true, schedule: { kind: 'daily', hour: 9, minute: 0 } });
    expect(task.lastRunAt).toBeUndefined();

    s.setScheduledTaskLastRun(task.id, 123);
    // 整体覆盖：没给的可选字段清空，上次运行时间和创建时间不受影响
    const edited = s.upsertScheduledTask({ id: task.id, name: '周报', prompt: 'x', mode: 'plan', schedule: { kind: 'cron', expr: '0 9 * * 1' }, enabled: false });
    expect(edited).toMatchObject({ id: task.id, name: '周报', mode: 'plan', enabled: false, lastRunAt: 123, createdAt: task.createdAt });
    expect(edited.projectId).toBeUndefined();
    expect(edited.model).toBeUndefined();
    expect(s.listScheduledTasks()).toEqual([edited]);

    s.addScheduledRun({ taskId: task.id, status: 'started', conversationId: 'c1', scheduledFor: 5, startedAt: 10 });
    s.addScheduledRun({ taskId: task.id, status: 'skipped', reason: 'previous-running', startedAt: 20 });
    // 同一毫秒写入的两条也要新的在前
    s.addScheduledRun({ taskId: task.id, status: 'failed', reason: 'boom', startedAt: 20 });
    const runs = s.listScheduledRuns(task.id);
    expect(runs.map((r) => r.status)).toEqual(['failed', 'skipped', 'started']);
    expect(runs[2]).toMatchObject({ conversationId: 'c1', scheduledFor: 5 });
    expect(runs[1]!.scheduledFor).toBeUndefined();
    expect(s.listScheduledRuns(task.id, 1)).toHaveLength(1);

    s.deleteScheduledTask(task.id);
    expect(s.getScheduledTask(task.id)).toBeUndefined();
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM scheduled_runs').get()).toMatchObject({ n: 0 });
  });

  it('conversation extra dirs: create, replace, clear, damaged value, survives update and undo delete', () => {
    expect(s.createConversation({ title: 'a' })).not.toHaveProperty('extraDirs');

    const c = s.createConversation({ title: 'b', extraDirs: ['D:/lib'] });
    expect(c.extraDirs).toEqual(['D:/lib']);
    const changed = s.setConversationExtraDirs(c.id, ['D:/lib', 'D:/docs']);
    expect(changed.extraDirs).toEqual(['D:/lib', 'D:/docs']);
    expect(changed.updatedAt).toBe(c.updatedAt);
    expect(s.updateConversation(c.id, { title: 'c' }).extraDirs).toEqual(['D:/lib', 'D:/docs']);

    s.deleteConversation(c.id);
    s.restoreConversation(changed, []);
    expect(s.getConversation(c.id)?.extraDirs).toEqual(['D:/lib', 'D:/docs']);
    expect(s.setConversationExtraDirs(c.id, [])).not.toHaveProperty('extraDirs');

    for (const bad of ['{oops', '"D:/x"', '[1]', '[""]']) {
      s.db.prepare('UPDATE conversations SET extra_dirs = ? WHERE id = ?').run(bad, c.id);
      expect(s.getConversation(c.id)).not.toHaveProperty('extraDirs');
    }
    expect(() => s.setConversationExtraDirs('nope', [])).toThrow();
  });

  it('scheduled runs: last started by write order, last handled schedule up to a time', () => {
    const task = s.upsertScheduledTask({ name: 'a', prompt: 'b', mode: 'ask', schedule: { kind: 'manual' }, enabled: true });
    expect(s.lastStartedRun(task.id)).toBeUndefined();
    expect(s.lastHandledSchedule(task.id, 1000)).toBeUndefined();
    s.addScheduledRun({ taskId: task.id, status: 'started', conversationId: 'future', scheduledFor: 900, startedAt: 900 });
    s.addScheduledRun({ taskId: task.id, status: 'started', conversationId: 'now', scheduledFor: 100, startedAt: 100 });
    s.addScheduledRun({ taskId: task.id, status: 'skipped', scheduledFor: 200, startedAt: 200 });
    expect(s.lastStartedRun(task.id)?.conversationId).toBe('now');
    expect(s.lastHandledSchedule(task.id, 500)).toBe(200);
    expect(s.lastHandledSchedule(task.id, 900)).toBe(900);
  });

  it('scheduled task with a damaged schedule degrades to manual', () => {
    const task = s.upsertScheduledTask({ name: 'a', prompt: 'b', mode: 'ask', schedule: { kind: 'hourly', minute: 1 }, enabled: true });
    s.db.prepare(`UPDATE scheduled_tasks SET schedule = '{"kind":"hourly","minute":99}' WHERE id = ?`).run(task.id);
    expect(s.getScheduledTask(task.id)!.schedule).toEqual({ kind: 'manual' });
  });

  describe('memories', () => {
    const note = (o: Partial<MemoryWrite> = {}): MemoryWrite => ({ scope: 'global', type: 'user', title: '称呼', description: '', content: '叫我小林', source: 'user', ...o });
    const touch = (id: string, ts: number) => s.db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(ts, id);
    afterEach(() => vi.useRealTimers());

    it('旧数据库升级后有这张表，原有数据不动', () => {
      const c = s.createConversation({ title: 'old' });
      s.db.exec(`DROP TABLE usage_extra; DROP TABLE memories; PRAGMA user_version = ${schemaVersion() - 2}`);
      migrate(s.db);
      expect(s.listMemories()).toEqual([]);
      expect(s.saveMemory(note()).title).toBe('称呼');
      expect(s.getConversation(c.id)).toEqual(c);
    });

    it('新建：id 短，没有的字段不出现；全局的不记项目', () => {
      const m = s.saveMemory(note({ projectId: 'ignored' }));
      expect(m.id).toMatch(/^m[a-z0-9]{7}$/);
      expect(m).toEqual({ id: m.id, ...note(), createdAt: m.createdAt, updatedAt: m.createdAt });
      expect(m).not.toHaveProperty('projectId');
      expect(m).not.toHaveProperty('conversationId');
      const p = s.saveMemory(note({ scope: 'project', projectId: 'p1', source: 'ai', conversationId: 'c1' }));
      expect(s.getMemory(p.id)).toMatchObject({ scope: 'project', projectId: 'p1', source: 'ai', conversationId: 'c1' });
    });

    it('修改：整条覆盖，创建时间不变；要改的那条不在时报错', () => {
      vi.useFakeTimers({ now: 1000 });
      const m = s.saveMemory(note({ source: 'ai', conversationId: 'c1' }));
      vi.setSystemTime(2000);
      const next = s.saveMemory(note({ id: m.id, title: '新标题', content: '新内容' }));
      expect(next).toEqual({ ...note({ title: '新标题', content: '新内容' }), id: m.id, createdAt: 1000, updatedAt: 2000 });
      expect(s.listMemories()).toEqual([next]);
      expect(() => s.saveMemory(note({ id: 'nope' }))).toThrow(new MemoryStoreError('missing'));
    });

    it('按范围取：全局的加指定项目的，最近修改的在前', () => {
      const g = s.saveMemory(note());
      const a = s.saveMemory(note({ scope: 'project', projectId: 'a' }));
      const b = s.saveMemory(note({ scope: 'project', projectId: 'b' }));
      touch(g.id, 1);
      touch(a.id, 3);
      touch(b.id, 2);
      expect(s.listMemories().map((m) => m.id)).toEqual([a.id, b.id, g.id]);
      expect(s.listMemoriesFor('a').map((m) => m.id)).toEqual([a.id, g.id]);
      expect(s.listMemoriesFor().map((m) => m.id)).toEqual([g.id]);
    });

    it('删除后能原样放回；重复放回不会盖掉之后的修改', () => {
      const m = s.saveMemory(note({ scope: 'project', projectId: 'a', source: 'ai', conversationId: 'c1' }));
      expect(s.deleteMemory(m.id)).toEqual(m);
      expect(s.deleteMemory(m.id)).toBeUndefined();
      s.restoreMemory(m);
      expect(s.listMemories()).toEqual([m]);
      const edited = s.saveMemory(note({ id: m.id, content: '改过' }));
      s.restoreMemory(m);
      expect(s.listMemories()).toEqual([edited]);
    });

    it('每个范围各自有上限：满了不能新建、挪入或放回，但能修改', () => {
      const full = new MemoryStoreError('full');
      const all = Array.from({ length: MEMORY_MAX_PER_SCOPE }, (_, i) => s.saveMemory(note({ title: `${i}` })));
      expect(() => s.saveMemory(note())).toThrow(full);
      const p = s.saveMemory(note({ scope: 'project', projectId: 'a' }));
      expect(() => s.saveMemory(note({ id: p.id }))).toThrow(full);
      expect(s.getMemory(p.id)).toEqual(p);
      expect(s.saveMemory(note({ id: all[0]!.id, title: '改' })).title).toBe('改');

      const gone = s.deleteMemory(all[1]!.id)!;
      s.saveMemory(note({ title: '补位' }));
      expect(() => s.restoreMemory(gone)).toThrow(full);
      expect(s.listMemoriesFor()).toHaveLength(MEMORY_MAX_PER_SCOPE);
    });

    it('项目从列表移除后记忆还在', () => {
      const p = s.addProject({ name: 'x', path: 'D:/tmp/x' });
      s.saveMemory(note({ scope: 'project', projectId: p.id }));
      s.removeProject(p.id);
      expect(s.listMemories()).toHaveLength(1);
    });
  });
});
