import { createElement, Fragment, type ReactNode } from 'react';
import { DEFAULT_SETTINGS, formatLocalized, type LocalizedText } from '@huaye/shared';
import { enUS } from './en-US';
import type { Language, MessageKey, MessageParams, Messages } from './types';
import { zhCN } from './zh-CN';

export type { Language, MessageKey, MessageParams, Messages } from './types';

export const DICTIONARIES: Readonly<Record<Language, Messages>> = { 'zh-CN': zhCN, 'en-US': enUS };

export const LANGUAGES: ReadonlyArray<{ id: Language; label: string }> = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'en-US', label: 'English' },
];

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * 当前语言的模块级副本，供 store、toast 等非 React 代码使用。
 * 由 stores/app 订阅 settings.language 同步，因此这里不反向依赖 store（避免循环引用）。
 */
let current: Language = DEFAULT_SETTINGS.language;

export function setLanguage(lang: Language): void {
  current = lang;
}

export function getLanguage(): Language {
  return current;
}

/** 选单复数形式：文案以 `|` 分隔「单数|复数」，只有传了数字 count 才生效 */
function pickPlural(lang: Language, raw: string, params: MessageParams | undefined): string {
  const count = params?.count;
  if (typeof count !== 'number' || !raw.includes('|')) return raw;
  const forms = raw.split('|');
  const one = new Intl.PluralRules(lang).select(count) === 'one';
  return (one ? forms[0] : forms[forms.length - 1]) ?? raw;
}

function lookup(lang: Language, key: MessageKey): string {
  // 运行时兜底：字典由类型保证完整，但 key 可能来自动态拼接，缺失时退回中文再退回 key 本身，界面不至于空白
  return DICTIONARIES[lang][key] ?? zhCN[key] ?? key;
}

export function translate(lang: Language, key: MessageKey, params?: MessageParams): string {
  const raw = pickPlural(lang, lookup(lang, key), params);
  if (!params) return raw;
  return raw.replace(PLACEHOLDER, (m, name: string) => (name in params ? String(params[name]) : m));
}

/**
 * 插值参数可以是 React 节点（如 <Kbd>），用于句中嵌入组件的文案；语序由各语言的模板决定。
 */
export function translateRich(
  lang: Language,
  key: MessageKey,
  params: Readonly<Record<string, ReactNode>>,
): ReactNode {
  const count = params.count;
  const raw = pickPlural(lang, lookup(lang, key), typeof count === 'number' ? { count } : undefined);
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of raw.matchAll(PLACEHOLDER)) {
    const name = m[1]!;
    if (!(name in params)) continue;
    if (m.index > last) out.push(raw.slice(last, m.index));
    out.push(createElement(Fragment, { key: out.length }, params[name]));
    last = m.index + m[0].length;
  }
  if (last < raw.length) out.push(raw.slice(last));
  return out;
}

/**
 * 渲染包内产出的结构化文案（操作摘要、权限原因）。
 * 旧审计记录、第三方工具没有 ref，或 ref 含本版本不认识的 key 时，退回主进程给的中文原文。
 */
export function translateText(lang: Language, ref: LocalizedText | undefined, fallback: string): string {
  if (!ref) return fallback;
  const dict: Readonly<Record<string, string>> = DICTIONARIES[lang];
  return formatLocalized(ref, (k) => (Object.hasOwn(dict, k) ? dict[k] : undefined), lang) ?? fallback;
}

/** 非 React 代码使用：按当前语言翻译 */
export function t(key: MessageKey, params?: MessageParams): string {
  return translate(current, key, params);
}

/** 首次启动的默认语言：系统语言是中文时用中文，否则用英文 */
export function detectLanguage(navigatorLanguage: string | undefined): Language {
  return navigatorLanguage?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
