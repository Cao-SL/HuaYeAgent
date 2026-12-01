/** 名字里含这些词的环境变量视为密钥，不传给子进程 */
export const SECRET_ENV_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;

/** 让常见工具进入非交互、无颜色、无分页、UTF-8 输出的状态 */
export const FIXED_ENV: Record<string, string> = {
  CI: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  TERM: 'dumb',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1',
};

export interface SanitizeEnvOptions {
  /** 名字命中密钥模式但仍需保留的变量（大小写不敏感） */
  allowlist?: string[];
  /** 调用方显式提供的变量，最后合并、可覆盖固定值 */
  extra?: Record<string, string>;
  /** 固定变量，默认 FIXED_ENV */
  fixed?: Record<string, string>;
  platform?: NodeJS.Platform;
}

/**
 * 清洗环境变量：继承 base 但去掉疑似密钥，再叠加固定值与 extra。
 * Windows 下变量名大小写不敏感（Path / PATH），合并时按不区分大小写去重，避免子进程拿到两份。
 */
export function sanitizeEnv(base: NodeJS.ProcessEnv, opts: SanitizeEnvOptions = {}): Record<string, string> {
  const insensitive = (opts.platform ?? process.platform) === 'win32';
  const allow = new Set((opts.allowlist ?? []).map((n) => n.toUpperCase()));
  const out: Record<string, string> = {};
  const set = (k: string, v: string) => {
    if (insensitive) {
      for (const existing of Object.keys(out)) {
        if (existing !== k && existing.toUpperCase() === k.toUpperCase()) delete out[existing];
      }
    }
    out[k] = v;
  };
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (SECRET_ENV_PATTERN.test(k) && !allow.has(k.toUpperCase())) continue;
    set(k, v);
  }
  for (const [k, v] of Object.entries(opts.fixed ?? FIXED_ENV)) set(k, v);
  for (const [k, v] of Object.entries(opts.extra ?? {})) set(k, v);
  return out;
}
