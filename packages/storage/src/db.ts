import { DatabaseSync } from 'node:sqlite';

/**
 * 迁移按顺序追加，永不修改已发布的条目。user_version 记录已应用的数量。
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    protocol TEXT NOT NULL,
    base_url TEXT,
    openai_api TEXT,
    extra_headers TEXT,
    api_key_enc TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE models (
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    context_window INTEGER NOT NULL,
    max_output_tokens INTEGER NOT NULL,
    capabilities TEXT NOT NULL,
    pricing TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider_id, id)
  );
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    mode TEXT NOT NULL DEFAULT 'auto',
    sandbox TEXT NOT NULL DEFAULT 'host-restricted',
    network INTEGER NOT NULL DEFAULT 1,
    provider_id TEXT,
    model TEXT,
    created_at INTEGER NOT NULL,
    last_opened_at INTEGER NOT NULL
  );
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    provider_id TEXT,
    model TEXT,
    mode TEXT NOT NULL DEFAULT 'ask',
    system_prompt TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_conv_updated ON conversations(updated_at DESC);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    meta TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_msg_conv ON messages(conversation_id, seq);
  CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    name TEXT,
    conversation_id TEXT,
    prompt TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_assets_conv ON assets(conversation_id);
  CREATE TABLE decks (
    id TEXT PRIMARY KEY,
    conversation_id TEXT,
    title TEXT NOT NULL,
    deck TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE permission_rules (
    id TEXT PRIMARY KEY,
    effect TEXT NOT NULL,
    pattern TEXT NOT NULL,
    scope TEXT NOT NULL,
    scope_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    conversation_id TEXT,
    run_id TEXT,
    tool TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT NOT NULL,
    outcome TEXT,
    detail TEXT
  );
  CREATE INDEX idx_audit_ts ON audit_log(ts DESC);
  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    message_id TEXT,
    project_root TEXT NOT NULL,
    files TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_ckpt_conv ON checkpoints(conversation_id, created_at);
  `,
  `
  CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    transport TEXT NOT NULL,
    command TEXT,
    args TEXT,
    env TEXT,
    url TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  `,
  // 操作摘要 / 判定原因的结构化引用（LocalizedText JSON），界面按语言渲染；旧记录为 NULL，退回中文原文
  `
  ALTER TABLE audit_log ADD COLUMN summary_ref TEXT;
  ALTER TABLE audit_log ADD COLUMN reason_ref TEXT;
  `,
  // 用户对模型能力的手动修正（ModelCapabilityOverrides JSON）；capabilities 列仍保存自动识别值，刷新列表时只覆盖后者
  `
  ALTER TABLE models ADD COLUMN capability_overrides TEXT;
  `,
  // 会话级压缩设置（CompactionConfig JSON）；NULL 表示跟随全局
  `
  ALTER TABLE conversations ADD COLUMN compaction TEXT;
  `,
  // M6-13：模型改为按需添加，不再有启用开关。旧数据里停用的模型多半是「拉取时全量塞进来、用户懒得要」的，
  // 没修正过能力、也没被会话 / 项目 / 默认设置引用的直接删掉；其余保留并视为可用。
  // enabled 列保留不删，避免重建表；读取时不再使用。
  `
  DELETE FROM models
  WHERE enabled = 0
    AND capability_overrides IS NULL
    AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.provider_id = models.provider_id AND c.model = models.id)
    AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.provider_id = models.provider_id AND p.model = models.id)
    AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key IN ('defaultModel', 'titleModel') AND s.value = json_quote(models.id));
  UPDATE models SET enabled = 1;
  `,
  // M6-16：用户对上下文 / 最大输出的手动修正（ModelLimitOverrides JSON），以及自动值的来源（ModelLimitSource）。
  // context_window / max_output_tokens 仍只存自动值，刷新清单时只覆盖它们；limits_source 为 NULL 是旧数据，启动时由主进程补算
  `
  ALTER TABLE models ADD COLUMN limit_overrides TEXT;
  ALTER TABLE models ADD COLUMN limits_source TEXT;
  `,
  // M6-20：使用记录按时间范围聚合助手消息；部分索引只收助手消息，避免时间范围查询全表扫。
  // IF NOT EXISTS：并行分支合并时迁移顺序可能调整，重复执行也无害
  `
  CREATE INDEX IF NOT EXISTS idx_msg_usage_time ON messages(created_at) WHERE role = 'assistant';
  `,
  // M6-27：用户为模型手动选择的引擎（cli / builtin）；NULL 表示跟随默认
  `
  ALTER TABLE models ADD COLUMN engine TEXT;
  `,
  // M6-29：侧栏的归档与未读。已有会话一律算未归档、已读，免得升级后满屏未读标记
  `
  ALTER TABLE conversations ADD COLUMN archived_at INTEGER;
  ALTER TABLE conversations ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
  `,
  // 独立副本（git worktree）登记为带 parent_id 的项目：文件、终端、Git、权限都按项目工作，不用另一套路径逻辑。
  // extra_dirs 是会话额外可以读写的文件夹（JSON 数组，绝对路径）
  `
  ALTER TABLE projects ADD COLUMN parent_id TEXT;
  ALTER TABLE projects ADD COLUMN branch TEXT;
  ALTER TABLE conversations ADD COLUMN extra_dirs TEXT;
  `,
  // 本地定时任务与运行历史。schedule 为 TaskSchedule JSON；跳过的运行也记一条（status = skipped，reason 说明原因）
  `
  CREATE TABLE scheduled_tasks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    project_id TEXT,
    provider_id TEXT,
    model TEXT,
    mode TEXT NOT NULL DEFAULT 'auto',
    schedule TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE scheduled_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
    conversation_id TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    scheduled_for INTEGER,
    started_at INTEGER NOT NULL
  );
  CREATE INDEX idx_sched_runs_task ON scheduled_runs(task_id, started_at DESC);
  `,
  // M7-02：跨会话的记忆。不给 project_id / conversation_id 加外键：项目从列表里移除、会话删掉之后，记下的内容还要留着
  `
  CREATE TABLE memories (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    project_id TEXT,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    source TEXT NOT NULL,
    conversation_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_memories_scope ON memories(scope, project_id);
  `,
  // M7-18：不产生助手消息的模型请求（标题、子代理、审核、压缩、建议、旁聊）的用量。
  // 产生消息的请求仍记在 messages.meta.usage 里，报表把两边拼起来。跟着会话一起删：和消息里的用量一致
  `
  CREATE TABLE usage_extra (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    provider_id TEXT,
    model TEXT NOT NULL,
    input INTEGER NOT NULL DEFAULT 0,
    output INTEGER NOT NULL DEFAULT 0,
    cache_read INTEGER NOT NULL DEFAULT 0,
    cache_write INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_usage_extra_time ON usage_extra(created_at);
  CREATE INDEX idx_usage_extra_conv ON usage_extra(conversation_id, created_at);
  `,
];

export type Db = DatabaseSync;

export function openDatabase(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

export function schemaVersion(): number {
  return MIGRATIONS.length;
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
