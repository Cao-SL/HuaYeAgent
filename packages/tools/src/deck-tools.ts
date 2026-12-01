import { z } from 'zod';
import {
  applyDeckPatch,
  DECK_AUTHORING_GUIDE,
  DECK_TOOL_NAME,
  DECK_TOOL_SCHEMA,
  layoutDeck,
  SLIDE_PATCH_SCHEMA,
  SLIDE_PATCH_TOOL_NAME,
  validateDeck,
  type Deck,
} from '@huaye/pptx';
import { defineTool, textResult, type ToolOutput } from '@huaye/agent-core';
import { lt, summaryOf, type DeckRecord } from '@huaye/shared';
import type { ToolServices } from './services';

/** 宽容入参：真正的校验交给 validateDeck，以便把可读的错误回传给模型修正 */
const looseObject = z.record(z.string(), z.unknown());

function deckResult(rec: DeckRecord, deck: Deck, verb: string): ToolOutput {
  const warnings = layoutDeck(deck).warnings;
  const lines = [`${verb}演示文稿「${rec.title}」（deck_id：${rec.id}，共 ${deck.slides.length} 页，版本 ${rec.version}），已在界面中展示预览，用户可导出 .pptx。`];
  if (warnings.length) {
    lines.push('', '排版提示（建议用 update_slide 精简对应页面内容）：', ...warnings.slice(0, 20).map((w) => `- ${w}`));
  }
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    display: [{ type: 'deck', deckId: rec.id, title: rec.title }],
  };
}

export const createDeckTool = defineTool<Record<string, unknown>, ToolServices>({
  name: DECK_TOOL_NAME,
  title: '创建演示文稿',
  description: DECK_TOOL_SCHEMA.description,
  inputSchema: looseObject,
  jsonSchema: DECK_TOOL_SCHEMA.inputSchema,
  kind: 'generate',
  loading: 'deferred',
  summary: '制作演示文稿（PPT），可在应用内预览并导出 .pptx',
  // 制作指南较长，只在模型加载 PPT 工具时随结果返回
  guide: DECK_AUTHORING_GUIDE,
  describe: (i) => ({
    tool: DECK_TOOL_NAME,
    kind: 'generate',
    ...summaryOf('action.deckCreate', { title: typeof i.title === 'string' ? i.title : lt('action.deckUntitled') }),
  }),
  async execute(input, ctx) {
    const decks = ctx.services.decks;
    if (!decks) return textResult('演示文稿服务不可用', true);
    const r = validateDeck(input);
    if (!r.ok) return textResult(`演示文稿内容不符合格式，请修正后重试：\n${r.errors.map((e) => `- ${e}`).join('\n')}`, true);
    const rec = decks.save({ title: r.deck.title, deck: r.deck });
    return deckResult(rec, r.deck, '已创建');
  },
});

export const updateSlideTool = defineTool<Record<string, unknown>, ToolServices>({
  name: SLIDE_PATCH_TOOL_NAME,
  title: '修改幻灯片',
  description: `${SLIDE_PATCH_SCHEMA.description} 不传 deck_id 时修改本会话最近的演示文稿。`,
  inputSchema: looseObject,
  jsonSchema: {
    ...SLIDE_PATCH_SCHEMA.inputSchema,
    properties: {
      deck_id: { type: 'string', description: '要修改的演示文稿 ID（可选）' },
      ...((SLIDE_PATCH_SCHEMA.inputSchema.properties as Record<string, unknown> | undefined) ?? {}),
    },
  },
  kind: 'generate',
  loading: 'deferred',
  summary: '修改已生成演示文稿中的某一页',
  describe: (i) => ({
    tool: SLIDE_PATCH_TOOL_NAME,
    kind: 'generate',
    ...summaryOf('action.deckEdit', { op: String(i.op ?? ''), index: String(i.index ?? '?') }),
  }),
  async execute(input, ctx) {
    const decks = ctx.services.decks;
    if (!decks) return textResult('演示文稿服务不可用', true);
    const { deck_id: deckId, ...patch } = input;
    const rec = typeof deckId === 'string' && deckId ? decks.get(deckId) : decks.latest?.();
    if (!rec) return textResult('找不到要修改的演示文稿，请先用 create_deck 创建。', true);
    const cur = validateDeck(rec.deck);
    if (!cur.ok) return textResult('已保存的演示文稿已损坏，请用 create_deck 重新创建。', true);
    const r = applyDeckPatch(cur.deck, patch);
    if (!r.ok) return textResult(`修改失败：\n${r.errors.map((e) => `- ${e}`).join('\n')}`, true);
    const saved = decks.save({ id: rec.id, title: r.deck.title, deck: r.deck });
    return deckResult(saved, r.deck, '已更新');
  },
});
