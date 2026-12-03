import {
  DEFAULT_SETTINGS,
  compactionConfigSchema,
  localizedTextSchema,
  newId,
  type AppSettings,
  type Asset,
  type AuditEntry,
  type CanonicalMessage,
  type CheckpointRecord,
  type CompactionConfig,
  type ConversationRecord,
  type DeckRecord,
  type LocalizedText,
  type McpServerRecord,
  type ModelCapabilities,
  type ModelCapabilityOverrides,
  type ModelRecord,
  type PermissionRule,
  type ProjectRecord,
  type ProviderConfig,
  type ProviderRecord,
  type UsageSummary,
} from '@huaye/shared';
import { openDatabase, transaction, type Db } from './db';

/** 密钥加解密由宿主注入（Electron safeStorage），存储层只保存密文。 */
export interface SecretCodec {
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

export const plainCodec: SecretCodec = { encrypt: (s) => s, decrypt: (s) => s };

type Row = Record<string, unknown>;

const str = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
const num = (v: unknown): number => Number(v ?? 0);
const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== 'string' || v === '') return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

/** 结构化文案引用来自数据库，格式不对（被手改、版本错乱）时当作没有，界面会退回中文原文 */
const localizedRef = (v: unknown): LocalizedText | undefined => {
  const r = localizedTextSchema.safeParse(json<unknown>(v, undefined));
  return r.success ? r.data : undefined;
};

/** 空对象和 undefined 都存为 NULL，读出来就没有 compaction 字段，表示完全跟随全局 */
const compactionColumn = (c: CompactionConfig | undefined): string | null =>
  c && (c.ratio !== undefined || c.maxTokens !== undefined) ? JSON.stringify(c) : null;

/** 被手改成非法值时当作没设置，退回全局 */
const compactionField = (v: unknown): { compaction?: CompactionConfig } => {
  const r = compactionConfigSchema.safeParse(json<unknown>(v, undefined));
  return r.success && (r.data.ratio !== undefined || r.data.maxTokens !== undefined) ? { compaction: r.data } : {};
};

export class Store {
  readonly db: Db;

  constructor(
    file: string,
    private readonly codec: SecretCodec = plainCodec,
  ) {
    this.db = openDatabase(file);
  }

  private closed = false;

  close(): void {
    // 幂等：退出流程里可能被多处调用（不依赖 DatabaseSync.isOpen，旧版 Node 没有）
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  // ───────────── settings ─────────────

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Row[];
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) out[String(r.key)] = json(r.value, null);
    return out as unknown as AppSettings;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const stmt = this.db.prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    transaction(this.db, () => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) this.db.prepare('DELETE FROM settings WHERE key = ?').run(k);
        else stmt.run(k, JSON.stringify(v));
      }
    });
    return this.getSettings();
  }

  /** 非设置类的键值（如窗口状态、搜索 key 密文） */
  getKv<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(`kv:${key}`) as Row | undefined;
    return r ? json(r.value, fallback) : fallback;
  }

  setKv(key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(`kv:${key}`, JSON.stringify(value));
  }

  getSecret(key: string): string | undefined {
    const enc = this.getKv<string | null>(`secret:${key}`, null);
    return enc ? this.codec.decrypt(enc) : undefined;
  }

  setSecret(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(`kv:secret:${key}`);
    else this.setKv(`secret:${key}`, this.codec.encrypt(value));
  }

  // ───────────── providers & models ─────────────

  private toProvider(r: Row): ProviderRecord {
    const enc = String(r.api_key_enc ?? '');
    let hint: string | undefined;
    if (enc) {
      try {
        hint = this.codec.decrypt(enc).slice(-4);
      } catch {
        hint = undefined;
      }
    }
    return {
      id: String(r.id),
      name: String(r.name),
      protocol: r.protocol as ProviderRecord['protocol'],
      baseURL: str(r.base_url),
      openaiApi: str(r.openai_api) as ProviderRecord['openaiApi'],
      extraHeaders: json<Record<string, string> | undefined>(r.extra_headers, undefined),
      enabled: num(r.enabled) === 1,
      hasKey: enc !== '',
      keyHint: hint,
      sort: num(r.sort),
      createdAt: num(r.created_at),
    };
  }

  listProviders(): ProviderRecord[] {
    return (this.db.prepare('SELECT * FROM providers ORDER BY sort, created_at').all() as Row[]).map((r) =>
      this.toProvider(r),
    );
  }

  getProvider(id: string): ProviderRecord | undefined {
    const r = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toProvider(r) : undefined;
  }

  /** 主进程内部使用：带明文 key 的完整配置 */
  getProviderConfig(id: string): ProviderConfig | undefined {
    const r = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Row | undefined;
    if (!r) return undefined;
    const p = this.toProvider(r);
    const enc = String(r.api_key_enc ?? '');
    return {
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseURL: p.baseURL,
      openaiApi: p.openaiApi,
      extraHeaders: p.extraHeaders,
      enabled: p.enabled,
      apiKey: enc ? this.codec.decrypt(enc) : '',
    };
  }

  upsertProvider(input: {
    id?: string;
    name: string;
    protocol: ProviderRecord['protocol'];
    baseURL?: string;
    openaiApi?: 'chat' | 'responses';
    extraHeaders?: Record<string, string>;
    enabled?: boolean;
    /** undefined = 保持原 key；空串 = 清除 */
    apiKey?: string;
  }): ProviderRecord {
    const id = input.id ?? newId('prv');
    const existing = this.db.prepare('SELECT api_key_enc, sort FROM providers WHERE id = ?').get(id) as
      | Row
      | undefined;
    const enc =
      input.apiKey === undefined
        ? String(existing?.api_key_enc ?? '')
        : input.apiKey === ''
          ? ''
          : this.codec.encrypt(input.apiKey);
    const maxSort = (this.db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM providers').get() as Row).m;
    this.db
      .prepare(
        `INSERT INTO providers(id, name, protocol, base_url, openai_api, extra_headers, api_key_enc, enabled, sort, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, protocol=excluded.protocol, base_url=excluded.base_url,
           openai_api=excluded.openai_api, extra_headers=excluded.extra_headers, api_key_enc=excluded.api_key_enc,
           enabled=excluded.enabled`,
      )
      .run(
        id,
        input.name,
        input.protocol,
        input.baseURL || null,
        input.openaiApi ?? null,
        input.extraHeaders ? JSON.stringify(input.extraHeaders) : null,
        enc,
        input.enabled === false ? 0 : 1,
        existing ? num(existing.sort) : num(maxSort) + 1,
        Date.now(),
      );
    return this.getProvider(id)!;
  }

  deleteProvider(id: string): void {
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
  }

  private toModel(r: Row): ModelRecord {
    const detected = json<ModelCapabilities>(r.capabilities, { vision: false, tools: false, thinking: false });
    const overrides = json<ModelCapabilityOverrides | undefined>(r.capability_overrides, undefined);
    const rec: ModelRecord = {
      id: String(r.id),
      providerId: String(r.provider_id),
      displayName: String(r.display_name),
      contextWindow: num(r.context_window),
      maxOutputTokens: num(r.max_output_tokens),
      capabilities: { ...detected, ...overrides },
      pricing: json(r.pricing, undefined),
      enabled: num(r.enabled) === 1,
      sort: num(r.sort),
    };
    if (overrides && Object.keys(overrides).length) rec.capabilityOverrides = overrides;
    return rec;
  }

  listModels(providerId?: string): ModelRecord[] {
    const rows = providerId
      ? this.db.prepare('SELECT * FROM models WHERE provider_id = ? ORDER BY sort, id').all(providerId)
      : this.db.prepare('SELECT * FROM models ORDER BY provider_id, sort, id').all();
    return (rows as Row[]).map((r) => this.toModel(r));
  }

  getModel(providerId: string, id: string): ModelRecord | undefined {
    const r = this.db.prepare('SELECT * FROM models WHERE provider_id = ? AND id = ?').get(providerId, id) as
      | Row
      | undefined;
    return r ? this.toModel(r) : undefined;
  }

  /** 用拉取到的模型列表替换（保留已有的 enabled 状态与能力修正） */
  replaceModels(providerId: string, models: Array<Omit<ModelRecord, 'enabled' | 'sort'> & { enabled?: boolean }>): void {
    transaction(this.db, () => {
      const prev = new Map(this.listModels(providerId).map((m) => [m.id, m]));
      this.db.prepare('DELETE FROM models WHERE provider_id = ?').run(providerId);
      const stmt = this.db.prepare(
        `INSERT INTO models(provider_id, id, display_name, context_window, max_output_tokens, capabilities, pricing, enabled, sort, capability_overrides)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      models.forEach((m, i) => {
        const old = prev.get(m.id);
        const enabled = old?.enabled ?? m.enabled ?? true;
        stmt.run(
          providerId,
          m.id,
          m.displayName,
          m.contextWindow,
          m.maxOutputTokens,
          JSON.stringify(m.capabilities),
          m.pricing ? JSON.stringify(m.pricing) : null,
          enabled ? 1 : 0,
          i,
          old?.capabilityOverrides ? JSON.stringify(old.capabilityOverrides) : null,
        );
      });
    });
  }

  /**
   * `capabilities` 必须是自动识别值：不要把 getModel 读出的记录（生效值）原样写回，否则手动修正会固化成识别值。
   * 能力修正不在这里改，见 setModelCapabilityOverrides。
   */
  upsertModel(m: Omit<ModelRecord, 'sort'> & { sort?: number }): void {
    this.db
      .prepare(
        `INSERT INTO models(provider_id, id, display_name, context_window, max_output_tokens, capabilities, pricing, enabled, sort)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, id) DO UPDATE SET display_name=excluded.display_name, context_window=excluded.context_window,
           max_output_tokens=excluded.max_output_tokens, capabilities=excluded.capabilities, pricing=excluded.pricing,
           enabled=excluded.enabled`,
      )
      .run(
        m.providerId,
        m.id,
        m.displayName,
        m.contextWindow,
        m.maxOutputTokens,
        JSON.stringify(m.capabilities),
        m.pricing ? JSON.stringify(m.pricing) : null,
        m.enabled ? 1 : 0,
        m.sort ?? 999,
      );
  }

  setModelEnabled(providerId: string, id: string, enabled: boolean): void {
    this.db.prepare('UPDATE models SET enabled = ? WHERE provider_id = ? AND id = ?').run(enabled ? 1 : 0, providerId, id);
  }

  /** 设置能力修正；传 null 或空对象表示恢复自动识别。 */
  setModelCapabilityOverrides(providerId: string, id: string, overrides: ModelCapabilityOverrides | null): void {
    const clean = Object.fromEntries(Object.entries(overrides ?? {}).filter(([, v]) => typeof v === 'boolean'));
    this.db
      .prepare('UPDATE models SET capability_overrides = ? WHERE provider_id = ? AND id = ?')
      .run(Object.keys(clean).length ? JSON.stringify(clean) : null, providerId, id);
  }

  deleteModel(providerId: string, id: string): void {
    this.db.prepare('DELETE FROM models WHERE provider_id = ? AND id = ?').run(providerId, id);
  }

  // ───────────── projects ─────────────

  private toProject(r: Row): ProjectRecord {
    return {
      id: String(r.id),
      name: String(r.name),
      path: String(r.path),
      mode: r.mode as ProjectRecord['mode'],
      sandbox: r.sandbox as ProjectRecord['sandbox'],
      network: num(r.network) === 1,
      providerId: str(r.provider_id),
      model: str(r.model),
      createdAt: num(r.created_at),
      lastOpenedAt: num(r.last_opened_at),
    };
  }

  listProjects(): ProjectRecord[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY last_opened_at DESC').all() as Row[]).map((r) =>
      this.toProject(r),
    );
  }

  getProject(id: string): ProjectRecord | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toProject(r) : undefined;
  }

  addProject(input: { name: string; path: string; mode?: ProjectRecord['mode'] }): ProjectRecord {
    const existing = this.db.prepare('SELECT * FROM projects WHERE path = ?').get(input.path) as Row | undefined;
    if (existing) {
      this.touchProject(String(existing.id));
      return this.getProject(String(existing.id))!;
    }
    const id = newId('prj');
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO projects(id, name, path, mode, sandbox, network, created_at, last_opened_at) VALUES(?, ?, ?, ?, ?, 1, ?, ?)',
      )
      .run(id, input.name, input.path, input.mode ?? 'auto', 'host-restricted', now, now);
    return this.getProject(id)!;
  }

  updateProject(id: string, patch: Partial<Omit<ProjectRecord, 'id' | 'createdAt'>>): ProjectRecord {
    const cur = this.getProject(id);
    if (!cur) throw new Error(`项目不存在：${id}`);
    const n = { ...cur, ...patch };
    this.db
      .prepare(
        'UPDATE projects SET name=?, path=?, mode=?, sandbox=?, network=?, provider_id=?, model=?, last_opened_at=? WHERE id=?',
      )
      .run(n.name, n.path, n.mode, n.sandbox, n.network ? 1 : 0, n.providerId ?? null, n.model ?? null, n.lastOpenedAt, id);
    return this.getProject(id)!;
  }

  touchProject(id: string): void {
    this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(Date.now(), id);
  }

  removeProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ───────────── conversations & messages ─────────────

  private toConversation(r: Row): ConversationRecord {
    return {
      id: String(r.id),
      title: String(r.title),
      projectId: str(r.project_id),
      providerId: str(r.provider_id),
      model: str(r.model),
      mode: r.mode as ConversationRecord['mode'],
      systemPrompt: str(r.system_prompt),
      ...compactionField(r.compaction),
      pinned: num(r.pinned) === 1,
      createdAt: num(r.created_at),
      updatedAt: num(r.updated_at),
    };
  }

  listConversations(opts: { projectId?: string | null; query?: string; limit?: number } = {}): ConversationRecord[] {
    const where: string[] = [];
    const params: Array<string | number | null> = [];
    if (opts.projectId !== undefined) {
      if (opts.projectId === null) where.push('c.project_id IS NULL');
      else {
        where.push('c.project_id = ?');
        params.push(opts.projectId);
      }
    }
    if (opts.query) {
      where.push(
        '(c.title LIKE ? OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.content LIKE ?))',
      );
      const q = `%${opts.query}%`;
      params.push(q, q);
    }
    const sql = `SELECT c.* FROM conversations c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`;
    params.push(opts.limit ?? 500);
    return (this.db.prepare(sql).all(...params) as Row[]).map((r) => this.toConversation(r));
  }

  getConversation(id: string): ConversationRecord | undefined {
    const r = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toConversation(r) : undefined;
  }

  createConversation(input: Partial<Omit<ConversationRecord, 'id' | 'createdAt' | 'updatedAt'>> = {}): ConversationRecord {
    const id = newId('cnv');
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO conversations(id, title, project_id, provider_id, model, mode, system_prompt, compaction, pinned, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title ?? '新对话',
        input.projectId ?? null,
        input.providerId ?? null,
        input.model ?? null,
        input.mode ?? 'ask',
        input.systemPrompt ?? null,
        compactionColumn(input.compaction),
        input.pinned ? 1 : 0,
        now,
        now,
      );
    return this.getConversation(id)!;
  }

  updateConversation(
    id: string,
    patch: Partial<Omit<ConversationRecord, 'id' | 'createdAt'>>,
    opts: { touch?: boolean } = {},
  ): ConversationRecord {
    const cur = this.getConversation(id);
    if (!cur) throw new Error(`会话不存在：${id}`);
    const n = { ...cur, ...patch };
    this.db
      .prepare(
        'UPDATE conversations SET title=?, project_id=?, provider_id=?, model=?, mode=?, system_prompt=?, compaction=?, pinned=?, updated_at=? WHERE id=?',
      )
      .run(
        n.title,
        n.projectId ?? null,
        n.providerId ?? null,
        n.model ?? null,
        n.mode,
        n.systemPrompt ?? null,
        compactionColumn(n.compaction),
        n.pinned ? 1 : 0,
        opts.touch ? Date.now() : n.updatedAt,
        id,
      );
    return this.getConversation(id)!;
  }

  deleteConversation(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  /** 撤销删除：整体恢复会话与消息 */
  restoreConversation(conv: ConversationRecord, messages: CanonicalMessage[]): void {
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO conversations(id, title, project_id, provider_id, model, mode, system_prompt, compaction, pinned, created_at, updated_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          conv.id,
          conv.title,
          conv.projectId ?? null,
          conv.providerId ?? null,
          conv.model ?? null,
          conv.mode,
          conv.systemPrompt ?? null,
          compactionColumn(conv.compaction),
          conv.pinned ? 1 : 0,
          conv.createdAt,
          conv.updatedAt,
        );
      for (const m of messages) this.appendMessage(conv.id, m, { touch: false });
    });
  }

  private toMessage(r: Row): CanonicalMessage {
    return {
      id: String(r.id),
      role: r.role as CanonicalMessage['role'],
      content: json(r.content, []),
      createdAt: num(r.created_at),
      meta: json(r.meta, undefined),
    };
  }

  listMessages(conversationId: string): CanonicalMessage[] {
    return (
      this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]
    ).map((r) => this.toMessage(r));
  }

  appendMessage(conversationId: string, msg: CanonicalMessage, opts: { touch?: boolean } = {}): void {
    const seq = num(
      (
        this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE conversation_id = ?').get(
          conversationId,
        ) as Row
      ).m,
    );
    this.db
      .prepare('INSERT INTO messages(id, conversation_id, seq, role, content, meta, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(
        msg.id,
        conversationId,
        seq + 1,
        msg.role,
        JSON.stringify(msg.content),
        msg.meta ? JSON.stringify(msg.meta) : null,
        msg.createdAt,
      );
    if (opts.touch !== false) {
      this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), conversationId);
    }
  }

  updateMessage(msg: CanonicalMessage): void {
    this.db
      .prepare('UPDATE messages SET content = ?, meta = ? WHERE id = ?')
      .run(JSON.stringify(msg.content), msg.meta ? JSON.stringify(msg.meta) : null, msg.id);
  }

  /** 删除某条消息及其之后的所有消息（编辑重发 / 重新生成） */
  truncateFrom(conversationId: string, messageId: string): CanonicalMessage[] {
    const r = this.db.prepare('SELECT seq FROM messages WHERE id = ? AND conversation_id = ?').get(
      messageId,
      conversationId,
    ) as Row | undefined;
    if (!r) return [];
    const removed = (
      this.db
        .prepare('SELECT * FROM messages WHERE conversation_id = ? AND seq >= ? ORDER BY seq')
        .all(conversationId, num(r.seq)) as Row[]
    ).map((x) => this.toMessage(x));
    this.db.prepare('DELETE FROM messages WHERE conversation_id = ? AND seq >= ?').run(conversationId, num(r.seq));
    return removed;
  }

  usageSummary(conversationId?: string): UsageSummary[] {
    const rows = (
      conversationId
        ? this.db.prepare("SELECT meta FROM messages WHERE role = 'assistant' AND conversation_id = ?").all(conversationId)
        : this.db.prepare("SELECT meta FROM messages WHERE role = 'assistant'").all()
    ) as Row[];
    const map = new Map<string, UsageSummary>();
    for (const r of rows) {
      const meta = json<CanonicalMessage['meta']>(r.meta, undefined);
      if (!meta?.usage) continue;
      const model = meta.model ?? 'unknown';
      const s = map.get(model) ?? { model, inputTokens: 0, outputTokens: 0, messages: 0 };
      s.inputTokens += meta.usage.inputTokens;
      s.outputTokens += meta.usage.outputTokens;
      s.messages += 1;
      map.set(model, s);
    }
    return [...map.values()].sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
  }

  // ───────────── assets ─────────────

  private toAsset(r: Row): Asset {
    return {
      id: String(r.id),
      kind: r.kind as Asset['kind'],
      mimeType: String(r.mime_type),
      path: String(r.path),
      size: num(r.size),
      name: str(r.name),
      conversationId: str(r.conversation_id),
      prompt: str(r.prompt),
      createdAt: num(r.created_at),
    };
  }

  addAsset(a: Asset): Asset {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO assets(id, kind, mime_type, path, size, name, conversation_id, prompt, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, a.kind, a.mimeType, a.path, a.size, a.name ?? null, a.conversationId ?? null, a.prompt ?? null, a.createdAt);
    return a;
  }

  getAsset(id: string): Asset | undefined {
    const r = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toAsset(r) : undefined;
  }

  listAssets(opts: { kind?: Asset['kind'][]; conversationId?: string; limit?: number } = {}): Asset[] {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts.kind?.length) {
      where.push(`kind IN (${opts.kind.map(() => '?').join(',')})`);
      params.push(...opts.kind);
    }
    if (opts.conversationId) {
      where.push('conversation_id = ?');
      params.push(opts.conversationId);
    }
    params.push(opts.limit ?? 500);
    return (
      this.db
        .prepare(`SELECT * FROM assets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`)
        .all(...params) as Row[]
    ).map((r) => this.toAsset(r));
  }

  deleteAsset(id: string): void {
    this.db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  }

  // ───────────── decks ─────────────

  private toDeck(r: Row): DeckRecord {
    return {
      id: String(r.id),
      conversationId: str(r.conversation_id),
      title: String(r.title),
      deck: json(r.deck, null),
      version: num(r.version),
      createdAt: num(r.created_at),
      updatedAt: num(r.updated_at),
    };
  }

  saveDeck(input: { id?: string; conversationId?: string; title: string; deck: unknown }): DeckRecord {
    const id = input.id ?? newId('deck');
    const now = Date.now();
    const cur = this.getDeck(id);
    if (cur) {
      this.db
        .prepare('UPDATE decks SET title = ?, deck = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(input.title, JSON.stringify(input.deck), now, id);
    } else {
      this.db
        .prepare(
          'INSERT INTO decks(id, conversation_id, title, deck, version, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, ?)',
        )
        .run(id, input.conversationId ?? null, input.title, JSON.stringify(input.deck), now, now);
    }
    return this.getDeck(id)!;
  }

  getDeck(id: string): DeckRecord | undefined {
    const r = this.db.prepare('SELECT * FROM decks WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toDeck(r) : undefined;
  }

  listDecks(conversationId?: string): DeckRecord[] {
    const rows = conversationId
      ? this.db.prepare('SELECT * FROM decks WHERE conversation_id = ? ORDER BY updated_at DESC').all(conversationId)
      : this.db.prepare('SELECT * FROM decks ORDER BY updated_at DESC').all();
    return (rows as Row[]).map((r) => this.toDeck(r));
  }

  // ───────────── permission rules ─────────────

  listRules(): PermissionRule[] {
    return (this.db.prepare('SELECT * FROM permission_rules ORDER BY created_at').all() as Row[]).map((r) => ({
      id: String(r.id),
      effect: r.effect as PermissionRule['effect'],
      pattern: String(r.pattern),
      scope: r.scope as PermissionRule['scope'],
      scopeId: str(r.scope_id),
      createdAt: num(r.created_at),
    }));
  }

  addRule(rule: Omit<PermissionRule, 'id' | 'createdAt'>): PermissionRule {
    const r: PermissionRule = { ...rule, id: newId('rule'), createdAt: Date.now() };
    this.db
      .prepare('INSERT INTO permission_rules(id, effect, pattern, scope, scope_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(r.id, r.effect, r.pattern, r.scope, r.scopeId ?? null, r.createdAt);
    return r;
  }

  deleteRule(id: string): void {
    this.db.prepare('DELETE FROM permission_rules WHERE id = ?').run(id);
  }

  // ───────────── audit ─────────────

  addAudit(e: Omit<AuditEntry, 'id'>): number {
    const res = this.db
      .prepare(
        `INSERT INTO audit_log(ts, conversation_id, run_id, tool, kind, summary, verdict, reason, outcome, detail, summary_ref, reason_ref)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.ts,
        e.conversationId ?? null,
        e.runId ?? null,
        e.tool,
        e.kind,
        e.summary,
        e.verdict,
        e.reason,
        e.outcome ?? null,
        e.detail === undefined ? null : JSON.stringify(e.detail),
        e.summaryRef ? JSON.stringify(e.summaryRef) : null,
        e.reasonRef ? JSON.stringify(e.reasonRef) : null,
      );
    return Number(res.lastInsertRowid);
  }

  setAuditOutcome(id: number, outcome: NonNullable<AuditEntry['outcome']>): void {
    this.db.prepare('UPDATE audit_log SET outcome = ? WHERE id = ?').run(outcome, id);
  }

  listAudit(opts: { limit?: number; conversationId?: string } = {}): AuditEntry[] {
    const rows = (
      opts.conversationId
        ? this.db
            .prepare('SELECT * FROM audit_log WHERE conversation_id = ? ORDER BY id DESC LIMIT ?')
            .all(opts.conversationId, opts.limit ?? 500)
        : this.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(opts.limit ?? 500)
    ) as Row[];
    return rows.map((r) => ({
      id: num(r.id),
      ts: num(r.ts),
      conversationId: str(r.conversation_id),
      runId: str(r.run_id),
      tool: String(r.tool),
      kind: String(r.kind),
      summary: String(r.summary),
      summaryRef: localizedRef(r.summary_ref),
      verdict: r.verdict as AuditEntry['verdict'],
      reason: String(r.reason),
      reasonRef: localizedRef(r.reason_ref),
      outcome: str(r.outcome) as AuditEntry['outcome'],
      detail: json(r.detail, undefined),
    }));
  }

  // ───────────── checkpoints ─────────────

  addCheckpoint(c: CheckpointRecord): void {
    this.db
      .prepare(
        'INSERT INTO checkpoints(id, conversation_id, run_id, message_id, project_root, files, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
      )
      .run(c.id, c.conversationId, c.runId, c.messageId ?? null, c.projectRoot, JSON.stringify(c.files), c.createdAt);
  }

  updateCheckpointFiles(id: string, files: CheckpointRecord['files']): void {
    this.db.prepare('UPDATE checkpoints SET files = ? WHERE id = ?').run(JSON.stringify(files), id);
  }

  listCheckpoints(conversationId: string): CheckpointRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM checkpoints WHERE conversation_id = ? ORDER BY created_at')
        .all(conversationId) as Row[]
    ).map((r) => ({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      runId: String(r.run_id),
      messageId: str(r.message_id),
      projectRoot: String(r.project_root),
      files: json(r.files, []),
      createdAt: num(r.created_at),
    }));
  }

  deleteCheckpoint(id: string): void {
    this.db.prepare('DELETE FROM checkpoints WHERE id = ?').run(id);
  }

  // ───────────── MCP servers ─────────────

  listMcpServers(): McpServerRecord[] {
    return (this.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at').all() as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      transport: r.transport as McpServerRecord['transport'],
      command: str(r.command),
      args: json(r.args, undefined),
      env: json(r.env, undefined),
      url: str(r.url),
      enabled: num(r.enabled) === 1,
      createdAt: num(r.created_at),
    }));
  }

  upsertMcpServer(s: Omit<McpServerRecord, 'id' | 'createdAt'> & { id?: string }): McpServerRecord {
    const id = s.id ?? newId('mcp');
    this.db
      .prepare(
        `INSERT INTO mcp_servers(id, name, transport, command, args, env, url, enabled, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, transport=excluded.transport, command=excluded.command,
           args=excluded.args, env=excluded.env, url=excluded.url, enabled=excluded.enabled`,
      )
      .run(
        id,
        s.name,
        s.transport,
        s.command ?? null,
        s.args ? JSON.stringify(s.args) : null,
        s.env ? JSON.stringify(s.env) : null,
        s.url ?? null,
        s.enabled ? 1 : 0,
        Date.now(),
      );
    return this.listMcpServers().find((x) => x.id === id)!;
  }

  deleteMcpServer(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  }
}
