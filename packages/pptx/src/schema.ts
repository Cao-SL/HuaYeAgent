import { z } from 'zod';

/**
 * Deck DSL：模型只填内容与版式名，不写坐标。
 * 坐标、字号、配色全部由布局引擎 + 主题决定，保证预览与导出一致。
 */

export const THEME_IDS = ['aurora', 'paper', 'midnight'] as const;
export const ThemeIdSchema = z.enum(THEME_IDS).describe('内置主题：aurora 现代靛蓝紫 / paper 米白商务 / midnight 深色科技');
export type ThemeId = z.infer<typeof ThemeIdSchema>;

const HexColorSchema = z
  .string()
  .regex(/^#?[0-9a-fA-F]{6}$/, '颜色需为 6 位十六进制，如 #5B5BD6')
  .describe('6 位十六进制颜色，如 #5B5BD6');

export const ThemeOverrideSchema = z
  .object({
    base: ThemeIdSchema.default('aurora'),
    colors: z
      .object({
        background: HexColorSchema,
        surface: HexColorSchema,
        title: HexColorSchema,
        text: HexColorSchema,
        muted: HexColorSchema,
        accent: HexColorSchema,
        accent2: HexColorSchema,
        chart: z.array(HexColorSchema).max(6),
      })
      .partial()
      .optional(),
    fonts: z
      .object({
        heading: z.string().min(1).describe('标题字体名（导出 pptx 时使用）'),
        body: z.string().min(1).describe('正文字体名'),
      })
      .partial()
      .optional(),
  })
  .describe('在内置主题基础上覆盖配色或字体');
export type ThemeOverride = z.infer<typeof ThemeOverrideSchema>;

export const ImageRefSchema = z
  .union([
    z.object({ assetId: z.string().min(1).describe('已生成图片的 asset id'), alt: z.string().optional() }),
    z.object({ url: z.string().min(1).describe('图片 URL'), alt: z.string().optional() }),
    z.object({ placeholder: z.string().min(1).describe('尚未生成的图片描述，预览中显示为占位') }),
  ])
  .describe('图片引用：{assetId} / {url} / {placeholder:"描述"}');
export type ImageRef = z.infer<typeof ImageRefSchema>;

export const BulletItemSchema = z
  .union([
    z.string(),
    z.object({
      text: z.string(),
      children: z.array(z.string()).optional().describe('二级要点（最多 2 级）'),
    }),
  ])
  .describe('要点：字符串，或带二级要点的 {text, children}');
export type BulletItem = z.infer<typeof BulletItemSchema>;

const common = {
  id: z.string().optional(),
  notes: z.string().optional().describe('演讲者备注'),
};

export const TitleSlideSchema = z.object({
  layout: z.literal('title'),
  title: z.string().describe('主标题，建议 ≤ 20 字'),
  subtitle: z.string().optional().describe('副标题，建议 ≤ 40 字'),
  meta: z.string().optional().describe('落款，如“演讲人 · 2026.12”'),
  ...common,
});

export const SectionSlideSchema = z.object({
  layout: z.literal('section'),
  title: z.string().describe('章节标题，建议 ≤ 16 字'),
  subtitle: z.string().optional(),
  number: z.number().int().min(0).max(99).optional().describe('章节序号，如 1、2'),
  ...common,
});

export const BulletsSlideSchema = z.object({
  layout: z.literal('bullets'),
  title: z.string(),
  bullets: z.array(BulletItemSchema).min(1).describe('3-6 条为宜，每条 ≤ 30 字'),
  ...common,
});

export const ColumnSchema = z
  .object({
    heading: z.string().optional().describe('栏标题'),
    bullets: z.array(BulletItemSchema).optional(),
    image: ImageRefSchema.optional(),
    caption: z.string().optional().describe('图片说明'),
  })
  .describe('一栏：要点（bullets）或图片（image）二选一，可带 heading');
export type Column = z.infer<typeof ColumnSchema>;

export const TwoColumnSlideSchema = z.object({
  layout: z.literal('two-column'),
  title: z.string(),
  left: ColumnSchema,
  right: ColumnSchema,
  ...common,
});

export const ImageTextSlideSchema = z.object({
  layout: z.literal('image-text'),
  title: z.string(),
  image: ImageRefSchema,
  imagePosition: z.enum(['left', 'right']).optional().describe('图片位置，默认 left'),
  body: z.string().optional().describe('一段说明文字，≤ 120 字'),
  bullets: z.array(BulletItemSchema).optional(),
  ...common,
});

export const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut'] as const;

export const ChartSpecSchema = z
  .object({
    type: z.enum(CHART_TYPES).default('bar'),
    categories: z.array(z.string()).min(1).describe('分类轴标签（饼图为各扇区名）'),
    series: z
      .array(
        z.object({
          name: z.string().optional().describe('系列名'),
          values: z.array(z.number()).describe('与 categories 一一对应'),
        }),
      )
      .min(1)
      .describe('数据系列；饼图/环形图只使用第一个系列'),
    unit: z.string().optional().describe('数值单位，如 “%”“万元”'),
    showValues: z.boolean().optional().describe('是否显示数据标签'),
  })
  .superRefine((c, ctx) => {
    c.series.forEach((s, i) => {
      if (s.values.length !== c.categories.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['series', i, 'values'],
          message: `数据个数（${s.values.length}）与 categories 个数（${c.categories.length}）不一致`,
        });
      }
    });
  });
export type ChartSpec = z.infer<typeof ChartSpecSchema>;
export type ChartType = ChartSpec['type'];

export const ChartSlideSchema = z.object({
  layout: z.literal('chart'),
  title: z.string(),
  chart: ChartSpecSchema,
  takeaway: z.string().optional().describe('图表右侧的结论/洞察，≤ 80 字'),
  ...common,
});

export const TableSlideSchema = z.object({
  layout: z.literal('table'),
  title: z.string(),
  headers: z.array(z.string()).min(1).max(8),
  rows: z.array(z.array(z.string())).describe('每行单元格数与 headers 一致，建议 ≤ 8 行'),
  ...common,
});

export const QuoteSlideSchema = z.object({
  layout: z.literal('quote'),
  quote: z.string().describe('引言，≤ 60 字'),
  author: z.string().optional(),
  role: z.string().optional().describe('出处/头衔'),
  ...common,
});

export const StatSchema = z.object({
  value: z.string().describe('大数字，如 “98%”“3.2 亿”'),
  label: z.string().describe('指标名，≤ 10 字'),
  description: z.string().optional().describe('补充说明，≤ 30 字'),
});
export type Stat = z.infer<typeof StatSchema>;

export const StatsSlideSchema = z.object({
  layout: z.literal('stats'),
  title: z.string(),
  stats: z.array(StatSchema).min(1).max(4).describe('2-4 个指标卡'),
  ...common,
});

export const ClosingSlideSchema = z.object({
  layout: z.literal('closing'),
  title: z.string().default('谢谢'),
  subtitle: z.string().optional(),
  contact: z.string().optional().describe('联系方式'),
  ...common,
});

export const SlideSchema = z.discriminatedUnion('layout', [
  TitleSlideSchema,
  SectionSlideSchema,
  BulletsSlideSchema,
  TwoColumnSlideSchema,
  ImageTextSlideSchema,
  ChartSlideSchema,
  TableSlideSchema,
  QuoteSlideSchema,
  StatsSlideSchema,
  ClosingSlideSchema,
]);
export type Slide = z.infer<typeof SlideSchema>;
export type SlideInput = z.input<typeof SlideSchema>;
export type SlideLayout = Slide['layout'];
export const SLIDE_LAYOUTS = SlideSchema.options.map((o) => o.shape.layout.value) as SlideLayout[];

export type TitleSlide = z.infer<typeof TitleSlideSchema>;
export type SectionSlide = z.infer<typeof SectionSlideSchema>;
export type BulletsSlide = z.infer<typeof BulletsSlideSchema>;
export type TwoColumnSlide = z.infer<typeof TwoColumnSlideSchema>;
export type ImageTextSlide = z.infer<typeof ImageTextSlideSchema>;
export type ChartSlide = z.infer<typeof ChartSlideSchema>;
export type TableSlide = z.infer<typeof TableSlideSchema>;
export type QuoteSlide = z.infer<typeof QuoteSlideSchema>;
export type StatsSlide = z.infer<typeof StatsSlideSchema>;
export type ClosingSlide = z.infer<typeof ClosingSlideSchema>;

export const DeckSchema = z.object({
  id: z.string().optional(),
  title: z.string().default('未命名演示').describe('演示文稿标题'),
  theme: z.union([ThemeIdSchema, ThemeOverrideSchema]).default('aurora'),
  aspect: z.literal('16:9').default('16:9'),
  slides: z.array(SlideSchema).min(1).describe('幻灯片列表，按顺序'),
});
export type Deck = z.infer<typeof DeckSchema>;
export type DeckInput = z.input<typeof DeckSchema>;

export const SlidePatchSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('replace'),
    index: z.number().int().min(1).describe('要替换的页码，从 1 开始'),
    slide: SlideSchema,
  }),
  z.object({
    op: z.literal('insert'),
    index: z.number().int().min(1).describe('插入后新页所在页码，从 1 开始；等于总页数 + 1 表示追加到末尾'),
    slide: SlideSchema,
  }),
  z.object({
    op: z.literal('delete'),
    index: z.number().int().min(1).describe('要删除的页码，从 1 开始'),
  }),
]);
export type SlidePatch = z.infer<typeof SlidePatchSchema>;
