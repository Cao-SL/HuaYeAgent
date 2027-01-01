import type { ResearchSource, ResearchSummary } from '@huaye/shared';

/** 一个来源显示的标题和域名。没有标题时用域名加路径代替，这时不再单独写域名 */
export function sourceLabel({ url, title }: Pick<ResearchSource, 'url' | 'title'>): { title: string; domain?: string } {
  const name = title?.replace(/\s+/g, ' ').trim();
  let host: string;
  let path: string;
  try {
    const u = new URL(url);
    // 带端口：本机和内网的服务常常只有端口不同
    host = u.host.replace(/^www\./, '');
    path = u.pathname === '/' ? '' : u.pathname;
  } catch {
    return { title: name || url };
  }
  if (name) return { title: name, domain: host };
  try {
    // 中文路径写成百分号编码没法读；编码不完整时按原样显示
    path = decodeURI(path);
  } catch {
    /* 原样显示 */
  }
  return { title: host + path };
}

export interface SourceGroups {
  cited: ResearchSource[];
  uncited: ResearchSource[];
  /** 读过原文的总数，不管引用了没有 */
  read: number;
}

export function groupSources({ sources }: ResearchSummary): SourceGroups {
  const isRead = (s: ResearchSource): boolean => s.status === 'read';
  return {
    cited: sources.filter((s) => s.cited),
    uncited: sources.filter((s) => !s.cited && isRead(s)),
    read: sources.filter(isRead).length,
  };
}
