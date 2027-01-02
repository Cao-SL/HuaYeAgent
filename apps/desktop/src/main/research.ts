import { ResearchLedger } from '@huaye/agent-core';
import type { CanonicalMessage, ResearchSummary } from '@huaye/shared';
import { htmlTitle } from '@huaye/tools';
import type { FetchResult, SearchResult } from './web-service';

/** 来源变化最多这么久发一次：几个子代理同时读网页时一秒能有好几个 */
const EMIT_THROTTLE_MS = 500;

interface ResearchWeb {
  fetch(url: string, signal: AbortSignal): Promise<FetchResult>;
  search?: (query: string, signal: AbortSignal) => Promise<SearchResult[]>;
}

export interface ResearchRun {
  /**
   * 给联网服务包一层，读到和搜到的都记进账本。记在这一层而不是工具的结果上：
   * 主代理、子代理、两种引擎的联网最后都走到这里
   */
  track(web: ResearchWeb): ResearchWeb;
  /** 结束前核对引用；返回消息表示要退回给模型 */
  check(text: string): CanonicalMessage | null;
  /** 一轮结束时调用：发最后一次事件，返回要存下来的那一份。之后的变化不再发 */
  finish(text: string): ResearchSummary;
}

/** 一轮研究一份 */
export function createResearchRun(emit: (summary: ResearchSummary) => void): ResearchRun {
  const ledger = new ResearchLedger();
  let sentAt = Number.NEGATIVE_INFINITY;
  let timer: NodeJS.Timeout | undefined;
  let finished = false;

  const send = (): void => {
    timer = undefined;
    sentAt = Date.now();
    emit(ledger.summary(''));
  };
  const changed = (): void => {
    if (finished || timer) return;
    const wait = sentAt + EMIT_THROTTLE_MS - Date.now();
    if (wait <= 0) send();
    else timer = setTimeout(send, wait);
  };

  return {
    track: ({ fetch, search }) => ({
      fetch: async (url, signal) => {
        const r = await fetch(url, signal);
        if (r.status >= 400) return r;
        if (r.unreadable) {
          // 打开了但没有拿到正文（PDF、图片等）：链接是真的，但不能说读过原文
          for (const u of [url, r.finalUrl]) ledger.snippet(u);
        } else if (ledger.read(url, r.finalUrl, r.contentType.includes('html') ? htmlTitle(r.body) : undefined)) changed();
        return r;
      },
      ...(search
        ? {
            search: async (query, signal) => {
              const results = await search(query, signal);
              // 只见过摘要的不在进行中的列表里，不用发事件
              for (const r of results) ledger.snippet(r.url, r.title);
              return results;
            },
          }
        : {}),
    }),
    check: (text) => ledger.check(text),
    finish: (text) => {
      finished = true;
      clearTimeout(timer);
      const summary = ledger.summary(text);
      emit(summary);
      return summary;
    },
  };
}
