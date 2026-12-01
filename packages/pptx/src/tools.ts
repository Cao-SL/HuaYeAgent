import { z } from 'zod';
import type { ToolSpec } from '@huaye/shared';
import { DeckSchema, SLIDE_LAYOUTS, SlidePatchSchema, SlideSchema, THEME_IDS, type Deck, type Slide, type SlideLayout } from './schema';

// ---------------------------------------------------------------------------
// JSON Schema（给模型的工具声明）
// ---------------------------------------------------------------------------

/** Gemini function declaration 只支持 OpenAPI 子集：无 $ref / const / oneOf / default / pattern 等 */
const ALLOWED_KEYS = new Set([
  'type',
  'description',
  'enum',
  'properties',
  'required',
  'items',
  'anyOf',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'nullable',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 把 JSON Schema 收敛为 Anthropic / OpenAI / Gemini 都能接受的子集。 */
export function toPortableJsonSchema(node: unknown): Record<string, unknown> {
  if (!isRecord(node)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'const') {
      out.enum = [v];
      continue;
    }
    if (k === 'oneOf') {
      out.anyOf = (v as unknown[]).map(toPortableJsonSchema);
      continue;
    }
    if (!ALLOWED_KEYS.has(k)) continue;
    if ((k === 'maximum' || k === 'minimum') && typeof v === 'number' && Math.abs(v) > 1e9) continue;
    if (k === 'properties' && isRecord(v)) {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toPortableJsonSchema(pv)]));
    } else if (k === 'items') {
      out.items = toPortableJsonSchema(v);
    } else if (k === 'anyOf') {
      out.anyOf = (v as unknown[]).map(toPortableJsonSchema);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return toPortableJsonSchema(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
}

export const DECK_TOOL_NAME = 'create_deck';
export const SLIDE_PATCH_TOOL_NAME = 'update_slide';

/** create_deck 工具声明（inputSchema 不含 $ref，兼容 Gemini）。 */
export const DECK_TOOL_SCHEMA: ToolSpec = {
  name: DECK_TOOL_NAME,
  description:
    '创建一份演示文稿（PPT）。只需提供每页的版式名（layout）与文字/数据内容，不要写坐标或样式；' +
    '系统会自动排版、应用主题，并在应用内预览、可导出 .pptx。',
  inputSchema: jsonSchemaOf(DeckSchema.omit({ id: true, aspect: true })),
};

/** update_slide 工具声明：按页码替换 / 插入 / 删除单页。 */
export const SLIDE_PATCH_SCHEMA: ToolSpec = {
  name: SLIDE_PATCH_TOOL_NAME,
  description: '修改当前演示文稿中的单页：replace 替换第 index 页，insert 在第 index 页位置插入新页，delete 删除第 index 页。页码从 1 开始。',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['replace', 'insert', 'delete'], description: '操作类型' },
      index: { type: 'integer', minimum: 1, description: '页码，从 1 开始；insert 时可为总页数 + 1 表示追加' },
      slide: { ...jsonSchemaOf(SlideSchema), description: 'replace / insert 时必填：完整的新页内容' },
    },
    required: ['op', 'index'],
  },
};

// ---------------------------------------------------------------------------
// 宽容解析
// ---------------------------------------------------------------------------

const LAYOUT_ALIASES: Record<string, SlideLayout> = {
  cover: 'title',
  'title-slide': 'title',
  titleslide: 'title',
  chapter: 'section',
  divider: 'section',
  bullet: 'bullets',
  list: 'bullets',
  content: 'bullets',
  text: 'bullets',
  twocolumn: 'two-column',
  'two-columns': 'two-column',
  columns: 'two-column',
  comparison: 'two-column',
  compare: 'two-column',
  image: 'image-text',
  imagetext: 'image-text',
  'text-image': 'image-text',
  picture: 'image-text',
  graph: 'chart',
  metrics: 'stats',
  metric: 'stats',
  kpi: 'stats',
  numbers: 'stats',
  stat: 'stats',
  end: 'closing',
  thanks: 'closing',
  'thank-you': 'closing',
  ending: 'closing',
};

const CHART_TYPE_ALIASES: Record<string, string> = {
  column: 'bar',
  bars: 'bar',
  donut: 'doughnut',
  ring: 'doughnut',
  area: 'line',
  lines: 'line',
};

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

function firstStr(o: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const s = str(o[k]);
    if (s !== undefined && s.trim() !== '') return s;
  }
  return undefined;
}

function firstArr(o: Record<string, unknown>, keys: string[]): unknown[] | undefined {
  for (const k of keys) {
    const v = o[k];
    if (Array.isArray(v)) return v;
  }
  return undefined;
}

function textOf(v: unknown): string {
  if (isRecord(v)) return firstStr(v, ['text', 'title', 'content', 'label']) ?? '';
  return str(v) ?? '';
}

function normBullets(arr: unknown[]): unknown[] {
  return arr
    .map((item) => {
      if (!isRecord(item)) return str(item) ?? '';
      const text = textOf(item);
      const kids = firstArr(item, ['children', 'sub', 'subBullets', 'bullets', 'items', 'points']);
      if (!kids?.length) return text;
      return { text, children: kids.map(textOf).filter((s) => s !== '') };
    })
    .filter((x) => x !== '');
}

function normImage(v: unknown): unknown {
  if (typeof v === 'string') {
    return /^(https?:|data:|file:|asset:)/.test(v) ? { url: v } : { placeholder: v };
  }
  if (isRecord(v)) {
    if (typeof v.assetId === 'string' || typeof v.url === 'string' || typeof v.placeholder === 'string') return v;
    const desc = firstStr(v, ['prompt', 'description', 'alt', 'caption']);
    if (desc) return { placeholder: desc };
  }
  return v;
}

function toNumber(v: unknown): unknown {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v.replace(/[,，\s]/g, ''));
    return Number.isFinite(n) ? n : v;
  }
  return v;
}

function normChart(v: unknown, slide: Record<string, unknown>): unknown {
  const c: Record<string, unknown> = isRecord(v) ? { ...v } : {};
  if (!isRecord(v)) {
    for (const k of ['categories', 'series', 'type', 'unit', 'labels', 'values', 'chartType']) {
      if (slide[k] !== undefined) c[k] = slide[k];
    }
  }
  if (c.type === undefined && typeof c.chartType === 'string') c.type = c.chartType;
  delete c.chartType;
  if (typeof c.type === 'string') {
    const t = c.type.toLowerCase();
    c.type = CHART_TYPE_ALIASES[t] ?? t;
  }
  if (!Array.isArray(c.categories) && Array.isArray(c.labels)) c.categories = c.labels;
  delete c.labels;
  if (Array.isArray(c.categories)) c.categories = c.categories.map((x) => str(x) ?? '');
  if (!Array.isArray(c.series) && Array.isArray(c.values)) c.series = [{ name: '', values: c.values }];
  delete c.values;
  if (Array.isArray(c.series)) {
    c.series = c.series.map((s) => {
      if (Array.isArray(s)) return { name: '', values: s.map(toNumber) };
      if (!isRecord(s)) return s;
      const values = firstArr(s, ['values', 'data']);
      return { ...s, name: str(s.name) ?? '', values: values ? values.map(toNumber) : s.values };
    });
  }
  return c;
}

function normColumn(v: unknown): unknown {
  if (Array.isArray(v)) return { bullets: normBullets(v) };
  if (typeof v === 'string') return { bullets: [v] };
  if (!isRecord(v)) return {};
  const out: Record<string, unknown> = { ...v };
  const heading = firstStr(v, ['heading', 'title', 'header']);
  if (heading) out.heading = heading;
  delete out.title;
  delete out.header;
  const bullets = firstArr(v, ['bullets', 'points', 'items', 'content']);
  if (bullets) out.bullets = normBullets(bullets);
  delete out.points;
  delete out.items;
  if (typeof out.content === 'string') out.bullets = [out.content];
  delete out.content;
  if (out.image !== undefined) out.image = normImage(out.image);
  return out;
}

function inferLayout(o: Record<string, unknown>): SlideLayout | undefined {
  if (o.chart !== undefined || o.series !== undefined) return 'chart';
  if (o.headers !== undefined || o.rows !== undefined) return 'table';
  if (o.stats !== undefined || o.metrics !== undefined) return 'stats';
  if (o.quote !== undefined) return 'quote';
  if (o.left !== undefined || o.right !== undefined) return 'two-column';
  if (o.image !== undefined) return 'image-text';
  if (o.bullets !== undefined || o.points !== undefined || o.items !== undefined) return 'bullets';
  return undefined;
}

/** 把模型常见的“差不多对”的输入修正为 DSL 形状（别名、类型转换、截断），不保证合法。 */
export function normalizeSlideInput(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const o: Record<string, unknown> = { ...input };
  let layout = typeof o.layout === 'string' ? o.layout.trim().toLowerCase().replace(/_/g, '-') : undefined;
  if (layout === undefined && typeof o.type === 'string') layout = o.type.trim().toLowerCase().replace(/_/g, '-');
  if (layout !== undefined && !(SLIDE_LAYOUTS as string[]).includes(layout)) {
    layout = LAYOUT_ALIASES[layout] ?? LAYOUT_ALIASES[layout.replace(/-/g, '')] ?? layout;
  }
  o.layout = layout ?? inferLayout(o) ?? o.layout;

  const notes = o.notes ?? o.speakerNotes ?? o.note;
  if (Array.isArray(notes)) o.notes = notes.map(textOf).join('\n');
  else if (notes !== undefined) o.notes = str(notes);
  delete o.speakerNotes;
  delete o.note;
  if (o.notes === undefined) delete o.notes;

  const title = firstStr(o, ['title', 'heading', 'header']);
  if (title !== undefined) o.title = title;
  delete o.heading;
  delete o.header;

  switch (o.layout) {
    case 'title':
    case 'section':
    case 'closing': {
      const sub = firstStr(o, ['subtitle', 'subTitle', 'description']);
      if (sub) o.subtitle = sub;
      delete o.subTitle;
      if (o.layout === 'section' && o.number !== undefined) {
        const n = Number.parseInt(String(o.number), 10);
        if (Number.isFinite(n)) o.number = n;
        else delete o.number;
      }
      if (o.layout === 'title' && o.meta === undefined) {
        const meta = [str(o.author), str(o.date)].filter(Boolean).join(' · ');
        if (meta) o.meta = meta;
      }
      break;
    }
    case 'bullets': {
      const arr = firstArr(o, ['bullets', 'points', 'items', 'content']);
      o.bullets = arr ? normBullets(arr) : typeof o.content === 'string' ? [o.content] : o.bullets;
      break;
    }
    case 'two-column':
      o.left = normColumn(o.left);
      o.right = normColumn(o.right);
      break;
    case 'image-text': {
      o.image = normImage(o.image ?? { placeholder: o.title ?? '配图' });
      if (typeof o.imagePosition === 'string') o.imagePosition = o.imagePosition.toLowerCase() === 'right' ? 'right' : 'left';
      const body = firstStr(o, ['body', 'text', 'description', 'content']);
      if (body) o.body = body;
      const arr = firstArr(o, ['bullets', 'points', 'items']);
      if (arr) o.bullets = normBullets(arr);
      break;
    }
    case 'chart': {
      o.chart = normChart(o.chart, o);
      const tk = firstStr(o, ['takeaway', 'insight', 'conclusion', 'summary']);
      if (tk) o.takeaway = tk;
      break;
    }
    case 'table': {
      const headers = firstArr(o, ['headers', 'columns', 'header']);
      if (headers) o.headers = headers.map(textOf);
      if (Array.isArray(o.rows)) {
        o.rows = o.rows.map((r) => (Array.isArray(r) ? r.map((c) => str(c) ?? textOf(c)) : isRecord(r) ? Object.values(r).map((c) => str(c) ?? '') : [str(r) ?? '']));
      }
      break;
    }
    case 'quote': {
      const q = firstStr(o, ['quote', 'text', 'content']);
      if (q) o.quote = q;
      const author = firstStr(o, ['author', 'by', 'speaker']);
      if (author) o.author = author;
      const role = firstStr(o, ['role', 'source']);
      if (role) o.role = role;
      break;
    }
    case 'stats': {
      const arr = firstArr(o, ['stats', 'metrics', 'items', 'numbers']);
      if (arr) {
        o.stats = arr.slice(0, 4).map((s) => {
          if (!isRecord(s)) return { value: str(s) ?? '', label: '' };
          return {
            value: firstStr(s, ['value', 'number', 'stat']) ?? '',
            label: firstStr(s, ['label', 'title', 'name']) ?? '',
            ...(firstStr(s, ['description', 'desc', 'detail']) ? { description: firstStr(s, ['description', 'desc', 'detail']) } : {}),
          };
        });
      }
      break;
    }
  }
  // 需要标题的版式缺标题时给空串，比整页报错更友好
  if (o.layout !== 'quote' && o.layout !== 'closing' && o.title === undefined) o.title = '';
  return o;
}

export function normalizeDeckInput(input: unknown): unknown {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v) as unknown;
    } catch {
      return v;
    }
  }
  if (Array.isArray(v)) v = { slides: v };
  if (!isRecord(v)) return v;
  if (isRecord(v.deck)) v = v.deck;
  const o: Record<string, unknown> = { ...(v as Record<string, unknown>) };
  if (typeof o.theme === 'string') {
    const t = o.theme.trim().toLowerCase();
    o.theme = (THEME_IDS as readonly string[]).includes(t) ? t : 'aurora';
  } else if (o.theme === null) {
    delete o.theme;
  }
  o.aspect = '16:9';
  if (typeof o.title !== 'string' || o.title.trim() === '') delete o.title;
  if (Array.isArray(o.slides)) o.slides = o.slides.map(normalizeSlideInput);
  return o;
}

function formatPath(path: PropertyKey[]): string {
  let s = '';
  for (const p of path) {
    if (typeof p === 'number') s += `[${p}]`;
    else s += s ? `.${String(p)}` : String(p);
  }
  return s || '(root)';
}

function formatIssues(error: z.ZodError, prefix = ''): string[] {
  return error.issues.map((i) => {
    const path = formatPath([...(prefix ? [prefix] : []), ...i.path]);
    return `${path}: ${i.message}`;
  });
}

function layoutErrors(slides: unknown, prefix: string): string[] {
  if (!Array.isArray(slides)) return [];
  const errors: string[] = [];
  slides.forEach((s, i) => {
    const layout = isRecord(s) ? s.layout : undefined;
    if (typeof layout !== 'string' || !(SLIDE_LAYOUTS as string[]).includes(layout)) {
      errors.push(`${prefix}[${i}].layout: 未知版式 ${JSON.stringify(layout ?? null)}，可选：${SLIDE_LAYOUTS.join(' / ')}`);
    }
  });
  return errors;
}

export type ValidateResult<T> = { ok: true; deck: T } | { ok: false; errors: string[] };

/**
 * 宽容校验模型给出的 Deck：先修正常见别名与类型，再用 zod 校验并填充默认值。
 * 失败时 errors 为 “路径: 原因” 列表，可直接回传给模型修正。
 */
export function validateDeck(input: unknown): ValidateResult<Deck> {
  const normalized = normalizeDeckInput(input);
  if (!isRecord(normalized)) return { ok: false, errors: ['(root): 需要一个 Deck 对象 { title, theme, slides }'] };
  const pre = layoutErrors(normalized.slides, 'slides');
  if (pre.length) return { ok: false, errors: pre };
  const r = DeckSchema.safeParse(normalized);
  if (!r.success) return { ok: false, errors: formatIssues(r.error) };
  return { ok: true, deck: r.data };
}

/** 宽容校验单页。 */
export function validateSlide(input: unknown): { ok: true; slide: Slide } | { ok: false; errors: string[] } {
  const normalized = normalizeSlideInput(input);
  const pre = layoutErrors([normalized], 'slide').map((e) => e.replace('slide[0]', 'slide'));
  if (pre.length) return { ok: false, errors: pre };
  const r = SlideSchema.safeParse(normalized);
  if (!r.success) return { ok: false, errors: formatIssues(r.error, 'slide') };
  return { ok: true, slide: r.data };
}

/**
 * 应用 update_slide 补丁，返回新 Deck（不修改原对象）。页码从 1 开始。
 */
export function applyDeckPatch(deck: Deck, patch: unknown): ValidateResult<Deck> {
  if (!isRecord(patch)) return { ok: false, errors: ['(root): 补丁需为 { op, index, slide? }'] };
  const p: Record<string, unknown> = { ...patch };
  if (typeof p.op === 'string') p.op = p.op.trim().toLowerCase();
  if (typeof p.index === 'string') p.index = Number.parseInt(p.index, 10);
  if (p.slide !== undefined) {
    p.slide = normalizeSlideInput(p.slide);
    const pre = layoutErrors([p.slide], 'slide').map((e) => e.replace('slide[0]', 'slide'));
    if (pre.length) return { ok: false, errors: pre };
  }
  const r = SlidePatchSchema.safeParse(p);
  if (!r.success) return { ok: false, errors: formatIssues(r.error) };
  const op = r.data;
  const n = deck.slides.length;
  const slides = [...deck.slides];
  switch (op.op) {
    case 'replace':
      if (op.index > n) return { ok: false, errors: [`index: 页码 ${op.index} 超出范围（共 ${n} 页）`] };
      slides[op.index - 1] = op.slide;
      break;
    case 'insert':
      if (op.index > n + 1) return { ok: false, errors: [`index: 插入位置 ${op.index} 超出范围（最大 ${n + 1}）`] };
      slides.splice(op.index - 1, 0, op.slide);
      break;
    case 'delete':
      if (op.index > n) return { ok: false, errors: [`index: 页码 ${op.index} 超出范围（共 ${n} 页）`] };
      if (n <= 1) return { ok: false, errors: ['index: 演示文稿至少保留 1 页'] };
      slides.splice(op.index - 1, 1);
      break;
  }
  return { ok: true, deck: { ...deck, slides } };
}

// ---------------------------------------------------------------------------
// 提示词
// ---------------------------------------------------------------------------

/** 给模型的 PPT 写作指南（放入系统提示或工具说明）。 */
export const DECK_AUTHORING_GUIDE = `# 演示文稿编写指南（create_deck / update_slide）

你只负责“内容 + 版式名”，排版、配色、字号由系统自动完成。不要写坐标、颜色、字号、Markdown 或 HTML。

## 结构
- 一份演示一般 8-15 页：title（封面）→ 2-4 个 section（章节）各带 2-4 页内容 → closing（结束页）。
- 每页只讲一个观点；标题写成结论句（如“新用户留存提升 18%”），而不是“数据分析”这样的名词。

## 版式选择
| 版式 | 适用场景 | 关键字段 |
| --- | --- | --- |
| title | 封面 | title（≤20 字）、subtitle、meta（演讲人 · 日期） |
| section | 章节过渡 | title（≤16 字）、subtitle、number（可省略，自动编号） |
| bullets | 观点罗列、步骤 | bullets：3-6 条，每条 ≤30 字；可用 {text, children} 加二级要点（最多 2 级，每条 children ≤3 个） |
| two-column | 对比（前/后、优/劣、方案 A/B）或“要点 + 配图” | left / right：各含 heading 与 bullets，或 image |
| image-text | 产品、场景、案例展示 | image、body（≤120 字）或 bullets（≤4 条）、imagePosition |
| chart | 趋势（line）、对比（bar）、构成（pie / doughnut） | chart.type、categories、series[{name, values}]、unit；takeaway 写一句结论 |
| table | 多维度对比、参数清单 | headers（≤6 列）、rows（≤8 行），单元格尽量短 |
| quote | 金句、用户原声、名人名言 | quote（≤60 字）、author、role |
| stats | 2-4 个关键数字 | stats[{value:"98%", label:"满意度", description}] |
| closing | 致谢、联系方式、下一步 | title（默认“谢谢”）、subtitle、contact |

## 字数控制
- 标题 ≤ 20 字；要点每条 ≤ 30 字；单页正文总量 ≤ 150 字。内容放不下就拆页，不要硬塞。
- 详细讲解写进 notes（演讲者备注），页面上只放关键词和短句。
- 数字要具体（“提升 18%”优于“显著提升”），图表数据必须与 categories 一一对应。
- 饼图/环形图只用一个系列，扇区 ≤ 6 个；折线/柱状图系列 ≤ 4 个。

## 图片
- 已有图片用 {"assetId": "..."}；网络图片用 {"url": "..."}。
- 还没有图片时用 {"placeholder": "图片描述"}，描述写清主体、场景与风格（如“俯拍的木质办公桌，笔记本电脑与咖啡，暖色自然光”），之后可据此生成图片替换。
- 每 3-4 页至少有一页视觉元素（图片、图表或数字卡），避免连续多页纯文字。

## 主题
- theme 可选：aurora（现代靛蓝紫，通用/科技/教育）、paper（米白商务，汇报/咨询/人文）、midnight（深色科技，发布会/技术分享）。
- 需要品牌色时用 {"base": "aurora", "colors": {"accent": "#E4572E"}}。

## 修改
- 用户要求改某一页时用 update_slide：{op:"replace", index: 页码(从 1 开始), slide: {...完整新页}}；插入用 insert，删除用 delete。
- 若工具返回 warnings（如“文字过多”），请精简对应页面后再次 update_slide。
`;
