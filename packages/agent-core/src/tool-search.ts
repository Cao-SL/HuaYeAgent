import { z } from 'zod';
import { summaryOf, type CanonicalMessage } from '@huaye/shared';
import { defineTool, textResult, type Tool, type ToolRegistry } from './tool';
import { externalName, internalName, type HarnessProfile } from './profile';

/** 写在 tool_search 结果末尾的机器可读标记：已加载工具从历史推导，不需要额外状态 */
const LOADED_RE = /<loaded-tools>([^<]*)<\/loaded-tools>/;

export function toolSummary(t: Tool<unknown, unknown>): string {
  if (t.summary) return t.summary;
  const first = t.description.split(/(?<=[。.!！])\s*/)[0] ?? t.description;
  return first.length > 80 ? `${first.slice(0, 80)}…` : first;
}

/** 从历史推导已加载的 deferred 工具：tool_search 加载过的，以及历史里已经调用过的 */
export function loadedDeferredTools(history: CanonicalMessage[]): Set<string> {
  const out = new Set<string>();
  for (const m of history) {
    for (const b of m.content) {
      if (b.type === 'tool_call') out.add(b.name);
      if (b.type === 'tool_result' && b.name === 'tool_search') {
        for (const c of b.content) {
          const hit = c.type === 'text' ? LOADED_RE.exec(c.text) : null;
          if (hit?.[1]) for (const id of hit[1].split(',')) if (id) out.add(id);
        }
      }
    }
  }
  return out;
}

function score(t: Tool<unknown, unknown>, terms: string[]): number {
  const hay = `${t.name} ${t.title} ${t.description}`.toLowerCase();
  return terms.reduce((s, w) => s + (t.name.toLowerCase().includes(w) ? 3 : hay.includes(w) ? 1 : 0), 0);
}

/**
 * tool_search：按名字或关键词加载 deferred 工具。加载后工具从下一次请求起出现在 tools 列表里，
 * 同时把它的使用指南（如 PPT 制作指南）一并返回，长说明因此不必常驻 system。
 */
export function createToolSearchTool<S>(registry: ToolRegistry<S>, profile: () => HarnessProfile | undefined): Tool<{ query: string }, S> {
  return defineTool<{ query: string }, S>({
    name: 'tool_search',
    title: '加载工具',
    description:
      '加载尚未启用的工具。query 写 "select:名称1,名称2" 精确加载，或写关键词搜索（如 "图片"、"ppt"）。加载成功后即可在后续回复中直接调用这些工具。',
    inputSchema: z.object({ query: z.string().min(1).describe('"select:名称,名称" 或关键词') }),
    kind: 'read',
    readOnly: true,
    describe: (i) => ({ tool: 'tool_search', kind: 'read', ...summaryOf('action.toolSearch', { query: i.query }) }),
    async execute(i) {
      const p = profile();
      const deferred = registry.list().filter((t) => t.loading === 'deferred') as Array<Tool<unknown, unknown>>;
      if (!deferred.length) return textResult('当前没有需要加载的工具，所有可用工具都已在工具列表中。');
      let picked: Array<Tool<unknown, unknown>>;
      const q = i.query.trim();
      if (q.toLowerCase().startsWith('select:')) {
        const names = q.slice(7).split(',').map((s) => s.trim()).filter(Boolean);
        picked = deferred.filter((t) => names.some((n) => internalName(p, n) === t.name || n === t.name));
      } else {
        const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
        picked = deferred
          .map((t) => ({ t, s: score(t, terms) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .slice(0, 5)
          .map((x) => x.t);
      }
      if (!picked.length) {
        return textResult(
          `没有找到匹配「${q}」的工具。可加载的工具：${deferred.map((t) => externalName(p, t.name)).join('、')}。请用 "select:名称" 重试。`,
          true,
        );
      }
      const parts = picked.map((t) => {
        const head = `## ${externalName(p, t.name)}\n${t.description}`;
        return t.guide ? `${head}\n\n${t.guide}` : head;
      });
      return textResult(
        `已加载 ${picked.length} 个工具，现在可以直接调用：\n\n${parts.join('\n\n')}\n\n<loaded-tools>${picked.map((t) => t.name).join(',')}</loaded-tools>`,
      );
    },
  });
}
