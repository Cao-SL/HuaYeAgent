/**
 * 深度研究（M7-10）：一轮里 AI 分头搜索、读取、核对，最后写一份带来源的报告。
 * 宿主记下这一轮实际读取过的网页，结束前核对正文引用的链接——模型凭记忆写出来的链接多半是错的。
 */

/** 输入框里开启研究的命令 */
export const RESEARCH_COMMAND = '/research';
/** 引用了没见过的链接时最多退回几次；再多就不退了，只在来源列表里标出来 */
export const RESEARCH_MAX_CHECKS = 2;
/**
 * 一轮最多记多少个来源。一次搜索就有 8 条左右的摘要，十几个子代理各搜几次就是几百条；
 * 记满后新的摘要不再记，引用它们会被误判成没见过，所以给得宽一些
 */
export const RESEARCH_MAX_SOURCES = 1000;
export const RESEARCH_TITLE_MAX = 200;

/**
 * read：这一轮里读取过原文；snippet：只在搜索结果里见过摘要；
 * unseen：这一轮里没见过——多半是模型凭记忆写的，可能不存在
 */
export type ResearchSourceStatus = 'read' | 'snippet' | 'unseen';

export interface ResearchSource {
  url: string;
  title?: string;
  status: ResearchSourceStatus;
  /** 最后的回答里引用了它 */
  cited: boolean;
}

export interface ResearchSummary {
  /** 先是回答里引用的（按出现顺序），再是读过但没引用的 */
  sources: ResearchSource[];
  /** 因为引用了没见过的链接，退回给模型处理了几次 */
  checks: number;
}

/** 这一轮能不能做研究；不能时界面直接说明原因，不发出去 */
export type ResearchAvailability = 'ok' | 'no-search' | 'no-tools';

/**
 * 比较两个链接是不是同一个网页时用的形式：去掉片段、末尾的斜杠、跟踪参数，主机名小写。
 * 不是合法的 http(s) 链接时返回 null
 */
export function normalizeSourceUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|ref$|spm$)/i.test(key)) u.searchParams.delete(key);
  }
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  const query = u.searchParams.toString();
  return `${u.protocol}//${u.host}${path}${query ? `?${query}` : ''}`;
}

// 链接后面紧跟的标点多半是句子的，不是链接的
const TRAILING = /[.,;:!?'"”’\]}>…⋯]$/;
const count = (s: string, ch: string): number => s.split(ch).length - 1;

function trimTrailing(raw: string): string {
  let url = raw;
  for (;;) {
    if (TRAILING.test(url)) url = url.slice(0, -1);
    // 右括号比左括号多时，多出来的是外面那层括号的；成对的留着（维基百科的地址常见）
    else if (url.endsWith(')') && count(url, ')') > count(url, '(')) url = url.slice(0, -1);
    else return url;
  }
}

/**
 * 取出一段 Markdown 里出现的 http(s) 链接，按出现顺序，去重（按 normalizeSourceUrl）。
 * 代码块和行内代码里的不算：那是示例，不是引用
 */
export function extractLinks(markdown: string): string[] {
  const text = markdown.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string): void => {
    const key = normalizeSourceUrl(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(raw);
  };
  // 先认 Markdown 链接：它的地址以右括号结束，里面可以有成对的括号（维基百科的地址常见）
  const md = /\]\(\s*<?(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))+)>?(?:\s+"[^"]*")?\s*\)/g;
  // 中文里链接后面常常不空格就接着写，遇到中文和全角标点就算链接结束；地址里真有中文时模型一般会写成百分号编码
  const bare = /https?:\/\/[^\s<>"'`\]\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+/g;
  const hits: Array<{ at: number; url: string }> = [];
  const covered: Array<[number, number]> = [];
  for (const m of text.matchAll(md)) {
    hits.push({ at: m.index, url: m[1]! });
    covered.push([m.index, m.index + m[0].length]);
  }
  for (const m of text.matchAll(bare)) {
    if (covered.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const url = trimTrailing(m[0]);
    hits.push({ at: m.index, url });
  }
  for (const h of hits.sort((a, b) => a.at - b.at)) add(h.url);
  return out;
}

export const researchUnseen = (s: ResearchSummary): ResearchSource[] => s.sources.filter((x) => x.cited && x.status === 'unseen');
