import { expect, it } from 'vitest';
import type { ToolContext, ToolDescribeContext } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { CHAPTER_SUMMARY_MAX, CHAPTER_TITLE_MAX, isChapterTool, type PermissionMode } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { chapterTools, MAX_CHAPTERS_PER_RUN } from './chapter-tools';

const make = (conversationId = 'c') => chapterTools()({ conversationId, projectRoot: null })[0]!;
const ctx = (runId = 'r1') => ({ runId }) as ToolContext<ToolServices>;
/** 与运行时一致：先校验参数再执行 */
const run = async (tool: ReturnType<typeof make>, input: object, runId?: string) => {
  const r = await tool.execute(tool.inputSchema.parse(input), ctx(runId));
  return { ...r, text: r.content.map((b) => (b.type === 'text' ? b.text : '')).join('') };
};

it('只是做记号：任何权限模式下都直接放行；常驻；子代理拿不到', () => {
  const tool = make();
  expect([tool.name, tool.loading ?? 'eager', !!tool.readOnly, !!tool.mainAgentOnly]).toEqual(['mark_chapter', 'eager', true, true]);
  const action = tool.describe({ title: '排查登录失败' }, {} as ToolDescribeContext);
  for (const mode of ['ask', 'auto', 'full', 'plan'] satisfies PermissionMode[]) {
    expect(createPermissionChecker().check(action, { mode, projectRoot: null, rules: [] }).verdict).toBe('allow');
  }
});

it('标题和概括放进展示块；没给概括时不带这个字段', async () => {
  const tool = make();
  const full = await run(tool, { title: '  排查登录失败 ', summary: '先复现，再看日志' });
  expect(full.isError).toBeFalsy();
  expect(full.display).toEqual([{ type: 'chapter', title: '排查登录失败', summary: '先复现，再看日志' }]);
  expect(full.text).toContain('排查登录失败');
  expect((await run(tool, { title: '验证' })).display).toEqual([{ type: 'chapter', title: '验证' }]);
  // 概括只有空白等于没给
  expect((await run(tool, { title: '收尾', summary: '   ' })).display).toEqual([{ type: 'chapter', title: '收尾' }]);
});

it('标题为空或过长、概括过长时在校验阶段报错', () => {
  const schema = make().inputSchema;
  expect(schema.safeParse({ title: '   ' }).success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
  const long = schema.safeParse({ title: '长'.repeat(CHAPTER_TITLE_MAX + 1) });
  expect(long.success).toBe(false);
  expect(JSON.stringify(long.error?.issues)).toContain(`最多 ${CHAPTER_TITLE_MAX} 个字`);
  expect(schema.safeParse({ title: '长'.repeat(CHAPTER_TITLE_MAX) }).success).toBe(true);
  expect(schema.safeParse({ title: '验证', summary: '长'.repeat(CHAPTER_SUMMARY_MAX + 1) }).success).toBe(false);
});

it('一轮里超过上限后报错且不带展示块；换一轮、换一个会话重新计数', async () => {
  const factory = chapterTools();
  const a = factory({ conversationId: 'a', projectRoot: null })[0]!;
  const b = factory({ conversationId: 'b', projectRoot: null })[0]!;
  for (let i = 0; i < MAX_CHAPTERS_PER_RUN; i++) expect((await run(a, { title: `第 ${i + 1} 章` })).isError).toBeFalsy();
  const over = await run(a, { title: '多出来的' });
  expect(over.isError).toBe(true);
  expect(over.display).toBeUndefined();
  expect(over.text).toContain(`${MAX_CHAPTERS_PER_RUN} 个章节`);
  expect((await run(a, { title: '下一轮' }, 'r2')).isError).toBeFalsy();
  expect((await run(b, { title: '另一个会话' })).isError).toBeFalsy();
});

it('CLI 引擎里带前缀的名字也认', () => {
  expect(isChapterTool('mark_chapter')).toBe(true);
  expect(isChapterTool('mcp__huaye__mark_chapter')).toBe(true);
  expect(isChapterTool('remark_chapter')).toBe(false);
});
