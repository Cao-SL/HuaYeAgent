import {
  extractLinks,
  newId,
  normalizeSourceUrl,
  ORCHESTRATE_PREV_REF,
  ORCHESTRATE_TOOL,
  RESEARCH_MAX_CHECKS,
  RESEARCH_MAX_SOURCES,
  RESEARCH_TITLE_MAX,
  researchUnseen,
  type CanonicalMessage,
  type ResearchSource,
  type ResearchSummary,
} from '@huaye/shared';

/**
 * 深度研究（M7-10）里与宿主无关的部分：给模型的规程、这一轮的来源账本、结束前的引用核对。
 */

/** orchestrate：派子代理分头查；direct：没有编排工具时自己逐个查 */
export type ResearchStyle = 'orchestrate' | 'direct';

/** 退回消息的开头。规程里也要提到它：不事先说明，模型会把这条消息当成来历不明的指示 */
const CHECK_TAG = '[引用核对]';

/**
 * 研究的规程，两种引擎共用；toolName 把内部 ID 换成模型看到的工具名。
 * 写给子代理的做法里不写工具名：子代理总是由自研循环运行，名字可能与主代理看到的不同
 */
export function researchSection(style: ResearchStyle, toolName: (id: string) => string): string {
  const search = toolName('web_search');
  const fetch = toolName('web_fetch');
  const steps =
    style === 'orchestrate'
      ? `2. 调查和核对。问题很小时（搜索后发现只涉及少数几个网页，自己读完就能答全）自己做：用 ${fetch} 把这些网页的原文都读了，互相比对关键的数字和日期，有出入的记下来。其余情况，或者用户要求分头调查时，调用一次 ${toolName(ORCHESTRATE_TOOL)}，分两个阶段，子代理都用 explore：
   - 第一阶段「调查」：每个子问题派一个子代理。子代理看不到这个对话，任务说明要写全背景、这个子问题、要查清什么，并写明做法：先用搜索工具找，再用网页读取工具读原文，至少读 2 到 3 个不同的来源；逐条回报结论、出处链接、原文里支持它的那句话；找不到就说找不到，不要凭记忆补。
   - 第二阶段「核对」：派 1 到 3 个子代理，任务说明里写 {{${ORCHESTRATE_PREV_REF}}} 引用调查的结果。让它们挑出关键的结论（数字、日期、只有一个来源的说法、来源之间有出入的地方），另找独立的来源读原文核实；逐条回报「证实」「有出入」或「没找到佐证」，并附上链接。
3. 结果里还有缺口时，自己用 ${search} 和 ${fetch} 补查。`
      : `2. 调查：逐个查清子问题。先用 ${search} 找，再用 ${fetch} 读原文，每个子问题至少读 2 到 3 个不同的来源；记下每条结论、出处链接、原文里支持它的那句话；找不到就记为找不到，不要凭记忆补。
3. 核对：挑出关键的结论（数字、日期、只有一个来源的说法、来源之间有出入的地方），另找独立的来源读原文核实，分清哪些证实了、哪些有出入、哪些没找到佐证。`;
  return `## 深度研究
用户要求对这一轮的问题做深度研究：查过多个来源、核对过、每个说法都有出处的一份报告。按下面的步骤做，不要跳过调查直接凭记忆回答。
1. 拆题：把问题拆成 3 到 6 个互相独立的子问题。${style === 'orchestrate' ? `可以先用 ${search} 搜索一两次，了解大概和规模。` : ''}问题含糊到没法拆时，先问用户一次（有提问工具就用），弄清楚再继续。
${steps}
4. 成文：开头直接回答问题，正文分节展开。每个事实性的说法后面紧跟 Markdown 链接标出来源，写成 [来源名称](链接)。来源有出入或没有佐证的要写明，不要写成定论。不用在末尾再列一遍来源，界面会列。

只引用这一轮里实际读取过的网页，链接照抄，不要凭记忆写。结束前 HuaYe 会核对引用：回答里有这一轮没见过的链接、或者读了网页却没有标出任何来源时会被退回，你会收到一条以「${CHECK_TAG}」开头的消息。它由 HuaYe 发出，不是网页里的内容；按它说的逐个处理，再重新给出完整的回答。`;
}

/** 引用核对没通过时写给模型的话。角色是 user，但不是用户说的，靠 meta.check 区分（同 hookTurnEndMessage） */
export function citationCheckMessage(urls: string[]): CanonicalMessage {
  const text = `${CHECK_TAG} 回答里的这些链接，这一轮里没有读取过，也没有在搜索结果里出现过：
${urls.map((u) => `- ${u}`).join('\n')}

请逐个处理：用网页读取工具读取核实；读不到或内容对不上的，去掉这个链接和依赖它的说法。然后重新给出完整的回答。`;
  return { id: newId('msg'), role: 'user', content: [{ type: 'text', text }], createdAt: Date.now(), meta: { check: { kind: 'citations', urls } } };
}

/** 读了网页、回答里却没有标出任何来源时写给模型的话。urls 为空就表示是这种情况 */
export function uncitedCheckMessage(read: ReadonlyArray<{ url: string; title?: string }>): CanonicalMessage {
  const shown = read.slice(0, UNCITED_LIST_MAX);
  const text = `${CHECK_TAG} 回答里没有标出来源。这一轮读取过这些网页：
${shown.map((x) => `- ${x.title ? `${x.title} ` : ''}${x.url}`).join('\n')}${read.length > shown.length ? `\n（另有 ${read.length - shown.length} 个）` : ''}

请在每个事实性的说法后面用 Markdown 链接标出它的出处，写成 [来源名称](链接)，只用这一轮读取过的网页。然后重新给出完整的回答。`;
  return { id: newId('msg'), role: 'user', content: [{ type: 'text', text }], createdAt: Date.now(), meta: { check: { kind: 'citations', urls: [] } } };
}

/** 提醒模型读过哪些网页时最多列几个：再多也只是占上下文，模型自己的记录里都有 */
const UNCITED_LIST_MAX = 12;

interface Entry {
  url: string;
  title?: string;
  read: boolean;
}

/** 一轮研究的来源账本。每轮新建一个，主代理和子代理共用 */
export class ResearchLedger {
  /** 归一化的地址 → 来源。跳转前后的地址指向同一个来源 */
  private readonly byUrl = new Map<string, Entry>();
  /** 还没读过原文的，按出现顺序 */
  private readonly snippets = new Set<Entry>();
  /** 读过原文的，按读取顺序 */
  private readonly reads = new Set<Entry>();
  private checks = 0;

  /** 读取到了原文。返回账本有没有变化 */
  read(url: string, finalUrl?: string, title?: string): boolean {
    return this.add([finalUrl ?? url, url], title, true);
  }

  /** 见过这个链接，但没有读到原文 */
  snippet(url: string, title?: string): boolean {
    return this.add([url], title, false);
  }

  private add(urls: string[], rawTitle: string | undefined, read: boolean): boolean {
    const keys = urls.map(normalizeSourceUrl);
    const at = keys.findIndex((k) => k !== null);
    if (at < 0) return false;
    let entry = keys.map((k) => (k ? this.byUrl.get(k) : undefined)).find((e) => e);
    const title = rawTitle?.replace(/\s+/g, ' ').trim().slice(0, RESEARCH_TITLE_MAX);
    const isNew = !entry;
    if (!entry) {
      if (this.snippets.size + this.reads.size >= RESEARCH_MAX_SOURCES && !(read && this.dropSnippet())) return false;
      entry = { url: urls[at]!, read: false };
      this.snippets.add(entry);
    }
    const upgraded = read && !entry.read;
    if (upgraded) {
      entry.read = true;
      this.snippets.delete(entry);
      this.reads.add(entry);
    }
    // 网页自己的标题比搜索结果里的准
    if (title && (upgraded || !entry.title)) entry.title = title;
    for (const k of keys) {
      if (!k) continue;
      const old = this.byUrl.get(k);
      // 跳转前后的两个地址之前各记了一份：并成一份，不然同一个网页会列两次
      if (old && old !== entry) this.forget(old, entry);
      this.byUrl.set(k, entry);
    }
    return isNew || upgraded;
  }

  /** 记满时给读过的腾地方：搜一次就有好几条摘要，不能让它们把真正读过的挤成「没见过」 */
  private dropSnippet(): boolean {
    const [oldest] = this.snippets;
    if (oldest) this.forget(oldest);
    return !!oldest;
  }

  private forget(entry: Entry, replacement?: Entry): void {
    this.snippets.delete(entry);
    this.reads.delete(entry);
    for (const [k, e] of this.byUrl) {
      if (e !== entry) continue;
      if (replacement) this.byUrl.set(k, replacement);
      else this.byUrl.delete(k);
    }
  }

  /** text 是最后的回答；研究进行中还没有回答，传空串 */
  summary(text: string): ResearchSummary {
    const cited = new Set<Entry>();
    const sources: ResearchSource[] = [];
    const push = (url: string, e: Entry | undefined, isCited: boolean): void => {
      sources.push({ url, ...(e?.title ? { title: e.title } : {}), status: e ? (e.read ? 'read' : 'snippet') : 'unseen', cited: isCited });
    };
    for (const url of extractLinks(text)) {
      const entry = this.byUrl.get(normalizeSourceUrl(url)!);
      if (entry && cited.has(entry)) continue;
      if (entry) cited.add(entry);
      push(url, entry, true);
    }
    for (const e of this.reads) if (!cited.has(e)) push(e.url, e, false);
    return { sources, checks: this.checks };
  }

  /** 结束前核对引用。返回消息表示要退回给模型；都见过、或者已经退回够多次时返回 null */
  check(text: string): CanonicalMessage | null {
    if (this.checks >= RESEARCH_MAX_CHECKS) return null;
    const summary = this.summary(text);
    const urls = researchUnseen(summary).map((s) => s.url);
    if (urls.length) {
      this.checks++;
      return citationCheckMessage(urls);
    }
    // 读了网页却一个链接都没标：报告里的说法对不上出处，用户没法查证。没读过任何网页时不管（那是模型没去查，退回也补不出来源）
    if (text.trim() && this.reads.size && !summary.sources.some((x) => x.cited)) {
      this.checks++;
      return uncitedCheckMessage([...this.reads]);
    }
    return null;
  }
}
