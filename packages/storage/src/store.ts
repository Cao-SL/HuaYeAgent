import {
  DEFAULT_SETTINGS,
  compactionConfigSchema,
  localizedTextSchema,
  MODEL_LIMIT_SOURCES,
  modelLimitOverridesSchema,
  newId,
  type AppSettings,
  type Asset,
  type AuditEntry,
  type CanonicalMessage,
  type CheckpointRecord,
  type CompactionConfig,
  type ConversationRecord,
  type DeckRecord,
  type EngineKind,
  type ExtraUsageInput,
  type LocalizedText,
  type McpServerRecord,
  MEMORY_MAX_PER_SCOPE,
  type MemoryRecord,
  type MemoryScope,
  type ModelCapabilities,
  type ModelCapabilityOverrides,
  type ModelInfo,
  type ModelLimitOverrides,
  type ModelLimitSource,
  type ModelRecord,
  type PermissionRule,
  type PriceLookup,
  type Protocol,
  type ProjectRecord,
  type ProviderConfig,
  type ProviderRecord,
  type ScheduledRun,
  type ScheduledRunStatus,
  type ScheduledTask,
  taskScheduleSchema,
  USAGE_KINDS,
  usageCostUsd,
  type UsageKind,
  type UsageQuery,
  type UsageReport,
  type UsageRequestRecord,
  type UsageTotals,
  USAGE_REPORT_CONVERSATION_LIMIT,
} from '@huaye/shared';
import { openDatabase, transaction, type Db } from './db';
import { cumulativeToRequestUsage } from './usage-migration';

/** 密钥加解密由宿主注入（Electron safeStorage），存储层只保存密文。 */
export interface SecretCodec {
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

export const plainCodec: SecretCodec = { encrypt: (s) => s, decrypt: (s) => s };

/** missing：要改的那条已经不在了；full：这个范围已经存满。文案由调用方给：给用户看的要跟随界面语言，给模型看的要说明下一步怎么做 */
export class MemoryStoreError extends Error {
  constructor(readonly code: 'missing' | 'full') {
    super(`memory: ${code}`);
    this.name = 'MemoryStoreError';
  }
}

/** 带 id 是修改，不带是新建 */
export type MemoryWrite = Omit<MemoryRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

/** 模型要照抄这个 id，所以比其他记录的短。以字母开头：全是数字的话，模型会把它当成数值来写 */
const memoryId = (): string => `m${newId().slice(0, 7)}`;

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

const limitSource = (v: unknown): ModelLimitSource | undefined =>
  MODEL_LIMIT_SOURCES.find((s) => s === v);

/** 上限修正直接决定请求的 max_tokens 和压缩时机，格式不对时宁可当作没修正，也不把坏值带进请求 */
const limitOverrides = (v: unknown): ModelLimitOverrides | undefined => {
  const r = modelLimitOverridesSchema.safeParse(json<unknown>(v, undefined));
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

const extraDirsColumn = (dirs: string[] | undefined): string | null => (dirs?.length ? JSON.stringify(dirs) : null);

/** 被手改坏时按没有处理：这个字段会放宽读写范围，宁可少给 */
const extraDirsField = (v: unknown): { extraDirs?: string[] } => {
  const dirs = json<unknown>(v, undefined);
  return Array.isArray(dirs) && dirs.length > 0 && dirs.every((d): d is string => typeof d === 'string' && d !== '') ? { extraDirs: dirs } : {};
};

/** [结果列名, meta.usage 下的字段] */
const USAGE_FIELDS = [
  ['input', 'inputTokens'],
  ['output', 'outputTokens'],
  ['cache_read', 'cacheReadTokens'],
  ['cache_write', 'cacheWriteTokens'],
] as const;

/**
 * 带 usage 的助手消息。json_extract 遇到损坏的 JSON 会让整条查询报错，先用 CASE 包一层 json_valid
 * （CASE 保证求值顺序，AND 不保证）。role 条件必须写成字面量，才能命中部分索引 idx_msg_usage_time。
 */
const USAGE_ROW = `m.role = 'assistant' AND CASE WHEN json_valid(m.meta) THEN json_extract(m.meta, '$.usage') END IS NOT NULL`;

const USAGE_COLS = USAGE_FIELDS.map(([col]) => col);

interface UsageFilter {
  since?: number;
  until?: number;
  conversationId?: string;
}

/**
 * 所有计了用量的请求拼成一张表：带 usage 的助手消息（用途是 chat），加上流水表里不产生消息的请求。
 * 列：cid, at, kind, provider, model, 四项 token, n（合计了几次请求）, id, seq。时间和会话的条件下推到两边，各自走自己的索引。
 */
function usageSource(f: UsageFilter): { sql: string; params: Array<number | string> } {
  const cond = (time: string, conv: string): { where: string[]; params: Array<number | string> } => {
    const where: string[] = [];
    const params: Array<number | string> = [];
    if (f.since !== undefined) {
      where.push(`${time} >= ?`);
      params.push(f.since);
    }
    if (f.until !== undefined) {
      where.push(`${time} < ?`);
      params.push(f.until);
    }
    if (f.conversationId !== undefined) {
      where.push(`${conv} = ?`);
      params.push(f.conversationId);
    }
    return { where, params };
  };
  const m = cond('m.created_at', 'm.conversation_id');
  const e = cond('e.created_at', 'e.conversation_id');
  const fromMessages = `SELECT m.conversation_id AS cid, m.created_at AS at, 'chat' AS kind,
      json_extract(m.meta, '$.providerId') AS provider, COALESCE(json_extract(m.meta, '$.model'), 'unknown') AS model,
      ${USAGE_FIELDS.map(([col, path]) => `COALESCE(json_extract(m.meta, '$.usage.${path}'), 0) AS ${col}`).join(', ')},
      1 AS n, m.id AS id, m.seq AS seq
    FROM messages m WHERE ${[USAGE_ROW, ...m.where].join(' AND ')}`;
  const fromExtra = `SELECT e.conversation_id, e.created_at, e.kind, e.provider_id, e.model, ${USAGE_COLS.map((c) => `e.${c}`).join(', ')}, e.requests, e.id, 0
    FROM usage_extra e${e.where.length ? ` WHERE ${e.where.join(' AND ')}` : ''}`;
  return { sql: `${fromMessages} UNION ALL ${fromExtra}`, params: [...m.params, ...e.params] };
}

const USAGE_SUMS = [...USAGE_COLS.map((c) => `SUM(u.${c}) AS ${c}`), 'SUM(u.n) AS requests'].join(', ');

const isUsageKind = (v: unknown): v is UsageKind => (USAGE_KINDS as readonly unknown[]).includes(v);

const totalTokens = (t: UsageTotals): number => t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;

/** 一组请求的累计。费用按每个（服务商、模型）各自的价格算，所以要在折叠时一份一份加 */
class UsageSum {
  readonly totals: UsageTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 };
  private usd = 0;
  private priced = false;
  private unpriced = false;

  add(r: Row, price: PriceLookup | undefined): void {
    const part = { inputTokens: num(r.input), outputTokens: num(r.output), cacheReadTokens: num(r.cache_read), cacheWriteTokens: num(r.cache_write) };
    this.totals.inputTokens += part.inputTokens;
    this.totals.outputTokens += part.outputTokens;
    this.totals.cacheReadTokens += part.cacheReadTokens;
    this.totals.cacheWriteTokens += part.cacheWriteTokens;
    this.totals.requests += num(r.requests ?? 1);
    if (!price) return;
    const pricing = price(typeof r.provider === 'string' ? r.provider : undefined, String(r.model));
    if (pricing) {
      this.priced = true;
      this.usd += usageCostUsd(part, pricing);
    } else this.unpriced = true;
  }

  /** 一个有价格的请求都没有时不给费用：那不是 0 元，是不知道 */
  done(): UsageTotals {
    return this.priced ? { ...this.totals, cost: { usd: this.usd, partial: this.unpriced } } : { ...this.totals };
  }
}

/** 按 key 分组累计 */
function groupUsage<K>(rows: Row[], keyOf: (r: Row) => K, price: PriceLookup | undefined): Map<K, UsageSum> {
  const groups = new Map<K, UsageSum>();
  for (const r of rows) {
    const key = keyOf(r);
    let sum = groups.get(key);
    if (!sum) groups.set(key, (sum = new UsageSum()));
    sum.add(r, price);
  }
  return groups;
}

/** 流水里的数字来自服务商，写进库之前收拾成非负整数 */
const tokenCount = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** 包含 text 的 LIKE 模式：% 和 _ 按字面匹配，配合 ESCAPE '!' 使用（不用反斜杠，它在 JSON 里到处都是） */
const likePattern = (text: string): string => `%${text.replace(/[!%_]/g, '!$&')}%`;

/**
 * 一个内容块（json_each 的 b）在对话里直接看得到的文字，没有则为 NULL：正文和附件名。
 * 思考、工具参数和结果平时收在摘要里，搜到了也看不出为什么命中，所以不算。
 * 文本附件存成 <file name="…"> 包着全文的文本块，界面上只显示文件名，这里同样只取文件名。
 */
const VISIBLE_TEXT = `CASE
  WHEN b.type <> 'object' THEN NULL
  WHEN json_extract(b.value, '$.type') = 'file' THEN json_extract(b.value, '$.name')
  WHEN json_extract(b.value, '$.type') <> 'text' THEN NULL
  WHEN m.role = 'user' AND json_extract(b.value, '$.text') LIKE '<file name="%">%</file>'
    THEN substr(json_extract(b.value, '$.text'), 13, instr(json_extract(b.value, '$.text'), '">') - 13)
  ELSE json_extract(b.value, '$.text')
END`;

export class Store {
  readonly db: Db;

  constructor(
    file: string,
    private readonly codec: SecretCodec = plainCodec,
  ) {
    this.db = openDatabase(file);
    this.migrateRequestUsage();
  }

  /**
   * M6-17：旧消息的 meta.usage 是整轮累计，换算为单次请求。SQL 迁移表达不了相减，放在这里用 kv 标记只跑一次。
   */
  private migrateRequestUsage(): void {
    const FLAG = 'migration:requestUsage';
    if (this.getKv<boolean>(FLAG, false)) return;
    const rows = this.db
      .prepare('SELECT id, conversation_id, role, meta FROM messages ORDER BY conversation_id, seq')
      .all() as Row[];
    const update = this.db.prepare('UPDATE messages SET meta = ? WHERE id = ?');
    transaction(this.db, () => {
      let start = 0;
      while (start < rows.length) {
        let end = start;
        while (end < rows.length && rows[end]!.conversation_id === rows[start]!.conversation_id) end++;
        const group = rows.slice(start, end);
        const metas = group.map((r) => json<CanonicalMessage['meta']>(r.meta, undefined));
        const next = cumulativeToRequestUsage(group.map((r, i) => ({ role: String(r.role), usage: metas[i]?.usage })));
        next.forEach((u, i) => {
          if (u) update.run(JSON.stringify({ ...metas[i], usage: u }), String(group[i]!.id));
        });
        start = end;
      }
      this.setKv(FLAG, true);
    });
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
    const limits = limitOverrides(r.limit_overrides);
    const rec: ModelRecord = {
      id: String(r.id),
      providerId: String(r.provider_id),
      displayName: String(r.display_name),
      contextWindow: limits?.contextWindow ?? num(r.context_window),
      maxOutputTokens: limits?.maxOutputTokens ?? num(r.max_output_tokens),
      capabilities: { ...detected, ...overrides },
      pricing: json(r.pricing, undefined),
      sort: num(r.sort),
      autoLimits: { contextWindow: num(r.context_window), maxOutputTokens: num(r.max_output_tokens) },
    };
    const source = limitSource(r.limits_source);
    if (source) rec.limitsSource = source;
    if (overrides && Object.keys(overrides).length) rec.capabilityOverrides = overrides;
    if (limits && Object.keys(limits).length) rec.limitOverrides = limits;
    if (r.engine === 'cli' || r.engine === 'builtin') rec.engine = r.engine;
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

  /**
   * 用重新拉取到的清单更新已添加模型的元数据（名称、上下文、自动识别的能力）。
   * 只 UPDATE：不新增清单里的新模型，也不删除清单里没有的（手动添加的模型常不在 /models 里）；能力修正存在单独的列，不受影响。
   * 返回实际更新的行数。
   */
  refreshModelMetadata(providerId: string, fetched: readonly ModelInfo[]): number {
    const stmt = this.db.prepare(
      `UPDATE models SET display_name = ?, context_window = ?, max_output_tokens = ?, limits_source = ?, capabilities = ?, pricing = ?
       WHERE provider_id = ? AND id = ?`,
    );
    let changed = 0;
    transaction(this.db, () => {
      for (const m of fetched) {
        const r = stmt.run(
          m.displayName,
          m.contextWindow,
          m.maxOutputTokens,
          m.limitsSource ?? null,
          JSON.stringify(m.capabilities),
          m.pricing ? JSON.stringify(m.pricing) : null,
          providerId,
          m.id,
        );
        changed += Number(r.changes);
      }
    });
    return changed;
  }

  /** 批量添加模型，已存在的跳过（不覆盖其元数据和修正）。新模型排在末尾，保持添加顺序。返回新增的 ID。 */
  addModels(providerId: string, models: readonly ModelInfo[]): string[] {
    const added: string[] = [];
    transaction(this.db, () => {
      const max = this.db.prepare('SELECT MAX(sort) AS s FROM models WHERE provider_id = ?').get(providerId) as Row | undefined;
      let sort = max?.s == null ? 0 : num(max.s) + 1;
      const stmt = this.db.prepare(
        `INSERT INTO models(provider_id, id, display_name, context_window, max_output_tokens, limits_source, capabilities, pricing, enabled, sort)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(provider_id, id) DO NOTHING`,
      );
      for (const m of models) {
        const r = stmt.run(
          providerId,
          m.id,
          m.displayName,
          m.contextWindow,
          m.maxOutputTokens,
          m.limitsSource ?? null,
          JSON.stringify(m.capabilities),
          m.pricing ? JSON.stringify(m.pricing) : null,
          sort,
        );
        if (Number(r.changes) > 0) {
          added.push(m.id);
          sort++;
        }
      }
    });
    return added;
  }

  /** 设置能力修正；传 null 或空对象表示恢复自动识别。 */
  setModelCapabilityOverrides(providerId: string, id: string, overrides: ModelCapabilityOverrides | null): void {
    const clean = Object.fromEntries(Object.entries(overrides ?? {}).filter(([, v]) => typeof v === 'boolean'));
    this.db
      .prepare('UPDATE models SET capability_overrides = ? WHERE provider_id = ? AND id = ?')
      .run(Object.keys(clean).length ? JSON.stringify(clean) : null, providerId, id);
  }

  /** 设置由哪个引擎运行；传 null 恢复默认。 */
  setModelEngine(providerId: string, id: string, engine: EngineKind | null): void {
    this.db.prepare('UPDATE models SET engine = ? WHERE provider_id = ? AND id = ?').run(engine, providerId, id);
  }

  /** 设置上下文 / 最大输出修正；传 null 或空对象表示恢复自动值。 */
  setModelLimitOverrides(providerId: string, id: string, overrides: ModelLimitOverrides | null): void {
    const clean = modelLimitOverridesSchema.parse(overrides ?? {});
    this.db
      .prepare('UPDATE models SET limit_overrides = ? WHERE provider_id = ? AND id = ?')
      .run(Object.keys(clean).length ? JSON.stringify(clean) : null, providerId, id);
  }

  /**
   * 按最新推断规则重算已添加模型的自动上限，让旧数据（如 `@300k` 曾被当成 1M）和内置表的更新生效。
   * - 服务商清单给的值保留，等下次获取清单再刷新；但名称后缀写明的上下文始终优先。
   * - 来源未知的旧数据：推断结果与库里一致就只补上来源；不一致时，OpenAI 兼容 / mock 协议拿不到服务商数据，
   *   说明是旧规则推断的，直接重算；其余协议的旧值多半来自服务商清单，保留并标为 provider。
   * 修正值存在单独的列，不受影响。返回更新的行数。
   */
  reinferModelLimits(infer: (protocol: Protocol, modelId: string) => Pick<ModelInfo, 'contextWindow' | 'maxOutputTokens' | 'limitsSource'>): number {
    const rows = this.db
      .prepare(
        `SELECT m.provider_id, m.id, m.context_window, m.max_output_tokens, m.limits_source, p.protocol
         FROM models m JOIN providers p ON p.id = m.provider_id`,
      )
      .all() as Row[];
    const stmt = this.db.prepare(
      'UPDATE models SET context_window = ?, max_output_tokens = ?, limits_source = ? WHERE provider_id = ? AND id = ?',
    );
    let changed = 0;
    transaction(this.db, () => {
      for (const r of rows) {
        const protocol = String(r.protocol) as Protocol;
        const stored = { contextWindow: num(r.context_window), maxOutputTokens: num(r.max_output_tokens), limitsSource: limitSource(r.limits_source) };
        const next = infer(protocol, String(r.id));
        const same = next.contextWindow === stored.contextWindow && next.maxOutputTokens === stored.maxOutputTokens;
        const legacyFromProvider = !stored.limitsSource && !same && protocol !== 'openai' && protocol !== 'mock';
        const keepProvider = next.limitsSource !== 'suffix' && (stored.limitsSource === 'provider' || legacyFromProvider);
        const target: Pick<ModelInfo, 'contextWindow' | 'maxOutputTokens' | 'limitsSource'> = keepProvider
          ? { ...stored, limitsSource: 'provider' }
          : next;
        if (
          target.contextWindow === stored.contextWindow &&
          target.maxOutputTokens === stored.maxOutputTokens &&
          target.limitsSource === stored.limitsSource
        )
          continue;
        stmt.run(target.contextWindow, target.maxOutputTokens, target.limitsSource ?? null, String(r.provider_id), String(r.id));
        changed++;
      }
    });
    return changed;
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
      ...(r.parent_id == null ? {} : { parentId: String(r.parent_id) }),
      ...(r.branch == null ? {} : { branch: String(r.branch) }),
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

  /** 登记一个独立副本（git worktree）。运行设置跟随父项目：对用户来说它还是同一个项目 */
  addWorktreeProject(parentId: string, input: { name: string; path: string; branch: string }): ProjectRecord {
    const parent = this.getProject(parentId);
    if (!parent) throw new Error(`项目不存在：${parentId}`);
    return transaction(this.db, () => {
      // 同一路径可能留有旧记录（目录在应用外被删掉过），addProject 会返回它，所以统一再更新一遍
      const { id } = this.addProject({ name: input.name, path: input.path });
      this.updateProject(id, {
        name: input.name,
        mode: parent.mode,
        sandbox: parent.sandbox,
        network: parent.network,
        providerId: parent.providerId,
        model: parent.model,
      });
      this.db.prepare('UPDATE projects SET parent_id = ?, branch = ? WHERE id = ?').run(parentId, input.branch, id);
      return this.getProject(id)!;
    });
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

  /** 独立副本的记录跟着父项目一起删：没有父项目，界面上就没有地方放它们 */
  removeProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ? OR parent_id = ?').run(id, id);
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
      ...extraDirsField(r.extra_dirs),
      ...compactionField(r.compaction),
      pinned: num(r.pinned) === 1,
      ...(r.archived_at == null ? {} : { archivedAt: num(r.archived_at) }),
      unread: num(r.unread) === 1,
      createdAt: num(r.created_at),
      updatedAt: num(r.updated_at),
    };
  }

  /** 不给 limit 就是全部：列表被截断的话，多出来的会话在界面上既看不到也搜不到 */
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
        `(c.title LIKE ? ESCAPE '!' OR EXISTS (
          SELECT 1 FROM messages m, json_each(CASE WHEN json_valid(m.content) THEN m.content ELSE '[]' END) b
          WHERE m.conversation_id = c.id AND m.role IN ('user', 'assistant')
            AND m.content LIKE ? ESCAPE '!' AND (${VISIBLE_TEXT}) LIKE ? ESCAPE '!'))`,
      );
      const q = likePattern(opts.query);
      // 先拿存储的原文粗筛，绝大多数消息不必拆 JSON；关键词要写成它在 JSON 里的样子，否则带引号、换行的会被漏掉
      params.push(q, likePattern(JSON.stringify(opts.query).slice(1, -1)), q);
    }
    const sql = `SELECT c.* FROM conversations c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`;
    params.push(opts.limit ?? -1);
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
        `INSERT INTO conversations(id, title, project_id, provider_id, model, mode, system_prompt, compaction, pinned, archived_at, unread, extra_dirs, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        input.archivedAt ?? null,
        input.unread ? 1 : 0,
        extraDirsColumn(input.extraDirs),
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
        'UPDATE conversations SET title=?, project_id=?, provider_id=?, model=?, mode=?, system_prompt=?, compaction=?, pinned=?, archived_at=?, unread=?, updated_at=? WHERE id=?',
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
        n.archivedAt ?? null,
        n.unread ? 1 : 0,
        opts.touch ? Date.now() : n.updatedAt,
        id,
      );
    return this.getConversation(id)!;
  }

  /** 归档 / 取消归档。不动 updated_at：归档不是新活动，取消后应回到原来的位置 */
  setConversationArchived(id: string, archived: boolean): ConversationRecord {
    return this.setConversationColumn(id, 'archived_at', archived ? Date.now() : null);
  }

  /** 标为未读 / 已读。不动 updated_at：打开看一眼不该改变列表顺序 */
  setConversationUnread(id: string, unread: boolean): ConversationRecord {
    return this.setConversationColumn(id, 'unread', unread ? 1 : 0);
  }

  /** 会话额外可以读写的文件夹，整体替换。路径是否合法由调用方检查；不动 updated_at：改设置不是新活动 */
  setConversationExtraDirs(id: string, dirs: string[]): ConversationRecord {
    return this.setConversationColumn(id, 'extra_dirs', extraDirsColumn(dirs));
  }

  private setConversationColumn(id: string, column: 'archived_at' | 'unread' | 'extra_dirs', value: number | string | null): ConversationRecord {
    this.db.prepare(`UPDATE conversations SET ${column} = ? WHERE id = ?`).run(value, id);
    const conv = this.getConversation(id);
    if (!conv) throw new Error(`会话不存在：${id}`);
    return conv;
  }

  deleteConversation(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  /** 撤销删除：整体恢复会话与消息，以及不产生消息的请求的用量（随会话一起被级联删掉了） */
  restoreConversation(conv: ConversationRecord, messages: CanonicalMessage[], extraUsage: ExtraUsageInput[] = []): void {
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO conversations(id, title, project_id, provider_id, model, mode, system_prompt, compaction, pinned, archived_at, unread, extra_dirs, created_at, updated_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          conv.archivedAt ?? null,
          conv.unread ? 1 : 0,
          extraDirsColumn(conv.extraDirs),
          conv.createdAt,
          conv.updatedAt,
        );
      for (const m of messages) this.appendMessage(conv.id, m, { touch: false });
      for (const u of extraUsage) this.addUsage({ ...u, conversationId: conv.id });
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

  // ───────────── usage（M6-20） ─────────────
  // 聚合全部交给 SQLite 的 json_extract + GROUP BY：大库里逐行把 meta 读进 JS 再 JSON.parse 太慢，也不必读 content 列

  /**
   * 时间范围内的用量报表：合计、按天、按模型、按会话、按用途。
   * price：给了就顺带估算费用。费用按每个（服务商、模型）各自的价格算，所以 SQL 只分组到最细一层，其余在这里折叠。
   */
  usageReport(q: UsageQuery = {}, price?: PriceLookup): UsageReport {
    const offsetSec = Math.round((q.tzOffsetMinutes ?? 0) * 60);
    const src = usageSource(q);
    const rows = this.db
      .prepare(
        `SELECT date(u.at / 1000 + ?, 'unixepoch') AS day, u.cid AS cid, u.kind AS kind, u.provider AS provider, u.model AS model,
           ${USAGE_SUMS}, MAX(u.at) AS last_at
         FROM (${src.sql}) u GROUP BY day, u.cid, u.kind, u.provider, u.model`,
      )
      .all(offsetSec, ...src.params) as Row[];

    const all = new UsageSum();
    for (const r of rows) all.add(r, price);
    const byTokens = <T extends UsageTotals>(list: T[]): T[] => list.sort((x, y) => totalTokens(y) - totalTokens(x));

    const byDay = [...groupUsage(rows, (r) => String(r.day), price)].map(([day, s]) => ({ day, ...s.done() })).sort((x, y) => (x.day < y.day ? -1 : 1));
    const byModel = byTokens([...groupUsage(rows, (r) => String(r.model), price)].map(([model, s]) => ({ model, ...s.done() })));
    // 不认识的用途（以后的版本写进来的）归到对话里，合计才对得上
    const kinds = groupUsage(rows, (r): UsageKind => (isUsageKind(r.kind) ? r.kind : 'chat'), price);
    const byKind = USAGE_KINDS.flatMap((kind) => {
      const s = kinds.get(kind);
      return s ? [{ kind, ...s.done() }] : [];
    });

    const lastAt = new Map<string, number>();
    for (const r of rows) lastAt.set(String(r.cid), Math.max(lastAt.get(String(r.cid)) ?? 0, num(r.last_at)));
    const top = byTokens([...groupUsage(rows, (r) => String(r.cid), price)].map(([conversationId, s]) => ({ conversationId, ...s.done() }))).slice(
      0,
      USAGE_REPORT_CONVERSATION_LIMIT,
    );
    const titles = new Map<string, string>();
    if (top.length) {
      const found = this.db
        .prepare(`SELECT id, title FROM conversations WHERE id IN (${top.map(() => '?').join(', ')})`)
        .all(...top.map((c) => c.conversationId)) as Row[];
      for (const r of found) titles.set(String(r.id), String(r.title ?? ''));
    }
    const byConversation = top.map((c) => ({ ...c, title: titles.get(c.conversationId) ?? '', lastAt: lastAt.get(c.conversationId) ?? 0 }));

    return { totals: all.done(), byDay, byModel, byConversation, byKind };
  }

  /** 单个会话的累计用量，含不产生消息的请求（标题、子代理等） */
  conversationUsage(conversationId: string, price?: PriceLookup): UsageTotals {
    const src = usageSource({ conversationId });
    const rows = this.db
      .prepare(`SELECT u.provider AS provider, u.model AS model, ${USAGE_SUMS} FROM (${src.sql}) u GROUP BY u.provider, u.model`)
      .all(...src.params) as Row[];
    const sum = new UsageSum();
    for (const r of rows) sum.add(r, price);
    return sum.done();
  }

  /** 会话的逐次请求明细，新的在前 */
  usageRequests(conversationId: string, limit = 500, price?: PriceLookup): UsageRequestRecord[] {
    const src = usageSource({ conversationId });
    return (this.db.prepare(`SELECT u.* FROM (${src.sql}) u ORDER BY u.at DESC, u.seq DESC LIMIT ?`).all(...src.params, limit) as Row[]).map((r) => {
      const usage = { inputTokens: num(r.input), outputTokens: num(r.output), cacheReadTokens: num(r.cache_read), cacheWriteTokens: num(r.cache_write) };
      const pricing = price?.(typeof r.provider === 'string' ? r.provider : undefined, String(r.model));
      return {
        id: String(r.id),
        kind: isUsageKind(r.kind) ? r.kind : 'chat',
        createdAt: num(r.at),
        model: String(r.model),
        ...(pricing ? { costUsd: usageCostUsd(usage, pricing) } : {}),
        ...usage,
      };
    });
  }

  /**
   * 记一条不产生助手消息的请求的用量（标题、子代理、审核、压缩、建议、旁聊）。
   * 会话已经不在了就不记：这些请求是异步的，等它回来时会话可能刚被删掉。
   */
  addUsage(rec: ExtraUsageInput): void {
    const counts = [rec.usage.inputTokens, rec.usage.outputTokens, rec.usage.cacheReadTokens, rec.usage.cacheWriteTokens].map(tokenCount);
    if (counts.every((n) => n === 0)) return;
    this.db
      .prepare(
        `INSERT INTO usage_extra(id, conversation_id, kind, provider_id, model, input, output, cache_read, cache_write, requests, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM conversations WHERE id = ?)`,
      )
      .run(
        newId('use'),
        rec.conversationId,
        rec.kind,
        rec.providerId ?? null,
        rec.model || 'unknown',
        ...counts,
        Math.max(1, tokenCount(rec.requests ?? 1)),
        rec.at ?? Date.now(),
        rec.conversationId,
      );
  }

  /** 会话的流水原样取出：删除会话前留一份，撤销时放回去 */
  listExtraUsage(conversationId: string): ExtraUsageInput[] {
    return (this.db.prepare('SELECT * FROM usage_extra WHERE conversation_id = ? ORDER BY created_at').all(conversationId) as Row[]).flatMap((r) =>
      isUsageKind(r.kind)
        ? [
            {
              conversationId,
              kind: r.kind,
              ...(typeof r.provider_id === 'string' ? { providerId: r.provider_id } : {}),
              model: String(r.model),
              usage: { inputTokens: num(r.input), outputTokens: num(r.output), cacheReadTokens: num(r.cache_read), cacheWriteTokens: num(r.cache_write) },
              requests: num(r.requests),
              at: num(r.created_at),
            },
          ]
        : [],
    );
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

  // ───────────── memories ─────────────

  private toMemory(r: Row): MemoryRecord {
    return {
      id: String(r.id),
      scope: r.scope as MemoryScope,
      ...(r.project_id == null ? {} : { projectId: String(r.project_id) }),
      type: r.type as MemoryRecord['type'],
      title: String(r.title),
      description: String(r.description),
      content: String(r.content),
      source: r.source as MemoryRecord['source'],
      ...(r.conversation_id == null ? {} : { conversationId: String(r.conversation_id) }),
      createdAt: num(r.created_at),
      updatedAt: num(r.updated_at),
    };
  }

  /** 全部记忆，最近修改的在前 */
  listMemories(): MemoryRecord[] {
    return (this.db.prepare('SELECT * FROM memories ORDER BY updated_at DESC, id').all() as Row[]).map((r) => this.toMemory(r));
  }

  /** 全局的，加上某个项目的；最近修改的在前。独立副本由调用方换成父项目 */
  listMemoriesFor(projectId?: string): MemoryRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM memories WHERE scope = 'global' OR (scope = 'project' AND project_id = ?) ORDER BY updated_at DESC, id`)
      .all(projectId ?? null) as Row[];
    return rows.map((r) => this.toMemory(r));
  }

  getMemory(id: string): MemoryRecord | undefined {
    const r = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toMemory(r) : undefined;
  }

  private assertMemoryRoom(scope: MemoryScope, projectId: string | undefined): void {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM memories WHERE scope = ? AND project_id IS ?').get(scope, projectId ?? null) as Row;
    if (num(r.n) >= MEMORY_MAX_PER_SCOPE) throw new MemoryStoreError('full');
  }

  private writeMemory(m: MemoryRecord): void {
    this.db
      .prepare(
        `INSERT INTO memories(id, scope, project_id, type, title, description, content, source, conversation_id, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET scope=excluded.scope, project_id=excluded.project_id, type=excluded.type,
           title=excluded.title, description=excluded.description, content=excluded.content, source=excluded.source,
           conversation_id=excluded.conversation_id, updated_at=excluded.updated_at`,
      )
      .run(
        m.id,
        m.scope,
        m.projectId ?? null,
        m.type,
        m.title,
        m.description,
        m.content,
        m.source,
        m.conversationId ?? null,
        m.createdAt,
        m.updatedAt,
      );
  }

  /** 修改时整条覆盖，来源也换成这次的：source 说的是现在这份内容出自谁 */
  saveMemory({ id: target, ...fields }: MemoryWrite): MemoryRecord {
    const before = target === undefined ? undefined : this.getMemory(target);
    if (target !== undefined && !before) throw new MemoryStoreError('missing');
    const projectId = fields.scope === 'project' ? fields.projectId : undefined;
    // 原地修改不占新的名额；换了范围就等于在那边新建
    if (!before || before.scope !== fields.scope || before.projectId !== projectId) this.assertMemoryRoom(fields.scope, projectId);
    let id = before?.id ?? memoryId();
    // id 只有 8 位，撞上已有的就换一个，不能盖掉别的记忆
    while (!before && this.getMemory(id)) id = memoryId();
    const now = Date.now();
    this.writeMemory({ ...fields, id, projectId, createdAt: before?.createdAt ?? now, updatedAt: now });
    return this.getMemory(id)!;
  }

  /** 返回删掉的那条；本来就没有时返回 undefined */
  deleteMemory(id: string): MemoryRecord | undefined {
    const before = this.getMemory(id);
    if (before) this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    return before;
  }

  /** 撤销删除：连同时间和来源原样放回。已经在了就不动，免得重复撤销盖掉之后的修改 */
  restoreMemory(m: MemoryRecord): void {
    if (this.getMemory(m.id)) return;
    this.assertMemoryRoom(m.scope, m.projectId);
    this.writeMemory(m);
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

  // ───────────── scheduled tasks（M6-35） ─────────────

  private toScheduledTask(r: Row): ScheduledTask {
    // 频率被改坏时当作「仅手动」：宁可不自动跑，也不要让整个列表读不出来
    const schedule = taskScheduleSchema.safeParse(json<unknown>(r.schedule, undefined));
    return {
      id: String(r.id),
      name: String(r.name),
      prompt: String(r.prompt),
      projectId: str(r.project_id),
      providerId: str(r.provider_id),
      model: str(r.model),
      mode: r.mode as ScheduledTask['mode'],
      schedule: schedule.success ? schedule.data : { kind: 'manual' },
      enabled: num(r.enabled) === 1,
      ...(r.last_run_at == null ? {} : { lastRunAt: num(r.last_run_at) }),
      createdAt: num(r.created_at),
      updatedAt: num(r.updated_at),
    };
  }

  listScheduledTasks(): ScheduledTask[] {
    return (this.db.prepare('SELECT * FROM scheduled_tasks ORDER BY created_at, rowid').all() as Row[]).map((r) =>
      this.toScheduledTask(r),
    );
  }

  getScheduledTask(id: string): ScheduledTask | undefined {
    const r = this.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toScheduledTask(r) : undefined;
  }

  /** 新建或整体覆盖；没给的可选字段会被清空。lastRunAt 只由 setScheduledTaskLastRun 改 */
  upsertScheduledTask(input: Omit<ScheduledTask, 'id' | 'lastRunAt' | 'createdAt' | 'updatedAt'> & { id?: string }): ScheduledTask {
    const id = input.id ?? newId('sch');
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks(id, name, prompt, project_id, provider_id, model, mode, schedule, enabled, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, prompt=excluded.prompt, project_id=excluded.project_id,
           provider_id=excluded.provider_id, model=excluded.model, mode=excluded.mode, schedule=excluded.schedule,
           enabled=excluded.enabled, updated_at=excluded.updated_at`,
      )
      .run(
        id,
        input.name,
        input.prompt,
        input.projectId ?? null,
        input.providerId ?? null,
        input.model ?? null,
        input.mode,
        JSON.stringify(input.schedule),
        input.enabled ? 1 : 0,
        now,
        now,
      );
    return this.getScheduledTask(id)!;
  }

  /** 运行历史随外键一起删除；产生的会话保留 */
  deleteScheduledTask(id: string): void {
    this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
  }

  /** 不动 updated_at：运行不算修改任务 */
  setScheduledTaskLastRun(id: string, ts: number): void {
    this.db.prepare('UPDATE scheduled_tasks SET last_run_at = ? WHERE id = ?').run(ts, id);
  }

  addScheduledRun(run: Omit<ScheduledRun, 'id'>): ScheduledRun {
    const id = newId('srun');
    this.db
      .prepare(
        'INSERT INTO scheduled_runs(id, task_id, conversation_id, status, reason, scheduled_for, started_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, run.taskId, run.conversationId ?? null, run.status, run.reason ?? null, run.scheduledFor ?? null, run.startedAt);
    return { ...run, id };
  }

  /**
   * 最近一次真正启动的运行。按写入顺序（rowid）而不是 started_at：
   * 系统时间被调快过又调回来时，那段时间的记录会一直排在最前面。
   */
  lastStartedRun(taskId: string): ScheduledRun | undefined {
    const r = this.db
      .prepare("SELECT * FROM scheduled_runs WHERE task_id = ? AND status = 'started' ORDER BY rowid DESC LIMIT 1")
      .get(taskId) as Row | undefined;
    return r ? this.toScheduledRun(r) : undefined;
  }

  /** 已经处理过的计划时间里，不晚于 before 的最近一个 */
  lastHandledSchedule(taskId: string, before: number): number | undefined {
    const r = this.db
      .prepare('SELECT MAX(scheduled_for) AS t FROM scheduled_runs WHERE task_id = ? AND scheduled_for <= ?')
      .get(taskId, before) as Row | undefined;
    return r?.t == null ? undefined : num(r.t);
  }

  /** 新的在前；同一时刻的按写入顺序 */
  listScheduledRuns(taskId: string, limit = 100): ScheduledRun[] {
    return (
      this.db
        .prepare('SELECT * FROM scheduled_runs WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?')
        .all(taskId, limit) as Row[]
    ).map((r) => this.toScheduledRun(r));
  }

  private toScheduledRun(r: Row): ScheduledRun {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      conversationId: str(r.conversation_id),
      status: r.status as ScheduledRunStatus,
      reason: str(r.reason),
      ...(r.scheduled_for == null ? {} : { scheduledFor: num(r.scheduled_for) }),
      startedAt: num(r.started_at),
    };
  }
}
