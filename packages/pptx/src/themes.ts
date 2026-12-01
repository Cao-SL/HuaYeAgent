import type { ThemeId, ThemeOverride } from './schema';

/** 颜色统一存为不带 # 的 6 位大写十六进制（pptxgenjs 的格式），CSS 使用时用 {@link cssColor} 加 #。 */
export type HexColor = string;

export interface ThemePalette {
  background: HexColor;
  /** 卡片、表格斑马纹、占位图底色 */
  surface: HexColor;
  title: HexColor;
  text: HexColor;
  muted: HexColor;
  accent: HexColor;
  accent2: HexColor;
  /** 强调色上的文字 */
  onAccent: HexColor;
  border: HexColor;
  /** 图表色板，固定 6 色 */
  chart: HexColor[];
}

/** 章节页 / 结束页使用的“反色”配色，形成书挡式节奏。 */
export interface InversePalette {
  background: HexColor;
  title: HexColor;
  text: HexColor;
  accent: HexColor;
}

export interface ThemeFonts {
  /** 导出 pptx 时写入的字体名（选 Windows/Office 常见字体，保证打开即一致） */
  heading: string;
  body: string;
  /** 预览用 CSS 字体栈；首选与 pptx 相同字体，保证字宽估算一致 */
  headingCss: string;
  bodyCss: string;
}

/** 装饰元素所属的页面类型 */
export type DecorKind = 'cover' | 'section' | 'content' | 'closing' | 'quote';

/** 颜色令牌：引用主题配色，主题覆盖改色时装饰随之变化 */
export type ColorToken =
  | 'accent'
  | 'accent2'
  | 'surface'
  | 'border'
  | 'title'
  | 'muted'
  | 'onAccent'
  | 'inverseAccent'
  | 'inverseText';

export interface DecorShape {
  shape: 'rect' | 'roundRect' | 'ellipse';
  x: number;
  y: number;
  w: number;
  h: number;
  color: ColorToken;
  /** 不透明度 0..1 */
  opacity?: number;
}

export interface Theme {
  id: string;
  name: string;
  dark: boolean;
  colors: ThemePalette;
  inverse: InversePalette;
  fonts: ThemeFonts;
  /** 卡片圆角半径（英寸） */
  cardRadius: number;
  /** 标题字间距（pt），营造不同气质 */
  titleCharSpacing: number;
  decorations: Record<DecorKind, DecorShape[]>;
}

const CJK_SANS_CSS = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", "Helvetica Neue", Arial, sans-serif';

const W = 13.333;
const H = 7.5;

/** 现代靛蓝紫：柔和的光晕圆形叠加，模拟极光渐变 */
const aurora: Theme = {
  id: 'aurora',
  name: '极光',
  dark: false,
  colors: {
    background: 'FBFBFE',
    surface: 'F1F1FB',
    title: '1E1B4B',
    text: '3F3F5C',
    muted: '7C7C99',
    accent: '5B5BD6',
    accent2: '9B5DE5',
    onAccent: 'FFFFFF',
    border: 'E2E2F0',
    chart: ['5B5BD6', '9B5DE5', '22B8CF', 'F59E0B', 'EC4899', '10B981'],
  },
  inverse: { background: '4338CA', title: 'FFFFFF', text: 'E0E0FF', accent: 'C4B5FD' },
  fonts: {
    heading: 'Microsoft YaHei',
    body: 'Microsoft YaHei',
    headingCss: CJK_SANS_CSS,
    bodyCss: CJK_SANS_CSS,
  },
  cardRadius: 0.12,
  titleCharSpacing: 0,
  decorations: {
    cover: [
      { shape: 'ellipse', x: 8.2, y: -2.2, w: 7.2, h: 7.2, color: 'accent', opacity: 0.1 },
      { shape: 'ellipse', x: 10.0, y: 2.6, w: 5.2, h: 5.2, color: 'accent2', opacity: 0.12 },
      { shape: 'ellipse', x: 9.2, y: 1.4, w: 2.0, h: 2.0, color: 'accent', opacity: 0.16 },
      { shape: 'rect', x: 0.9, y: 4.22, w: 1.0, h: 0.07, color: 'accent' },
    ],
    section: [
      { shape: 'ellipse', x: 8.6, y: -1.8, w: 6.4, h: 6.4, color: 'inverseText', opacity: 0.08 },
      { shape: 'ellipse', x: 10.4, y: 3.8, w: 4.4, h: 4.4, color: 'inverseAccent', opacity: 0.18 },
    ],
    content: [
      { shape: 'rect', x: 0.75, y: 1.42, w: 0.6, h: 0.06, color: 'accent' },
      { shape: 'ellipse', x: 11.9, y: -1.0, w: 2.4, h: 2.4, color: 'accent2', opacity: 0.08 },
    ],
    closing: [
      { shape: 'ellipse', x: -2.0, y: -2.4, w: 6.4, h: 6.4, color: 'inverseText', opacity: 0.08 },
      { shape: 'ellipse', x: 9.6, y: 3.4, w: 6.0, h: 6.0, color: 'inverseAccent', opacity: 0.16 },
    ],
    quote: [
      { shape: 'ellipse', x: 9.8, y: 3.6, w: 5.0, h: 5.0, color: 'accent', opacity: 0.08 },
      { shape: 'rect', x: 1.45, y: 2.2, w: 0.07, h: 2.9, color: 'accent' },
    ],
  },
};

/** 简洁米白商务：暖纸色底 + 赤陶强调色 + 细线条，克制留白 */
const paper: Theme = {
  id: 'paper',
  name: '纸本',
  dark: false,
  colors: {
    background: 'FAF7F2',
    surface: 'F1ECE3',
    title: '2B2724',
    text: '4A4540',
    muted: '8C847A',
    accent: 'B4552D',
    accent2: '2F5D62',
    onAccent: 'FFFFFF',
    border: 'E3DCD0',
    chart: ['2F5D62', 'B4552D', 'D4A373', '6B8F71', '8E7DBE', '5C6B73'],
  },
  inverse: { background: '2F5D62', title: 'FAF7F2', text: 'D8E3E1', accent: 'E9C46A' },
  fonts: {
    heading: 'Microsoft YaHei',
    body: 'Microsoft YaHei',
    headingCss: CJK_SANS_CSS,
    bodyCss: CJK_SANS_CSS,
  },
  cardRadius: 0.04,
  titleCharSpacing: 1,
  decorations: {
    cover: [
      { shape: 'rect', x: 0, y: 0, w: 0.28, h: H, color: 'accent2' },
      { shape: 'rect', x: 0.9, y: 4.22, w: 0.8, h: 0.05, color: 'accent' },
      { shape: 'rect', x: 0.9, y: 6.75, w: W - 1.8, h: 0.012, color: 'border' },
    ],
    section: [
      { shape: 'rect', x: 0.75, y: 1.6, w: 0.05, h: 4.3, color: 'inverseAccent' },
      { shape: 'rect', x: 0, y: H - 0.18, w: W, h: 0.18, color: 'inverseAccent', opacity: 0.9 },
    ],
    content: [
      { shape: 'rect', x: 0.75, y: 1.42, w: W - 1.5, h: 0.012, color: 'border' },
      { shape: 'rect', x: 0.75, y: 1.4, w: 0.9, h: 0.05, color: 'accent' },
      { shape: 'rect', x: 0, y: 0, w: W, h: 0.1, color: 'accent2' },
    ],
    closing: [
      { shape: 'rect', x: 0, y: 0, w: W, h: 0.18, color: 'inverseAccent', opacity: 0.9 },
      { shape: 'rect', x: W / 2 - 0.5, y: 4.02, w: 1.0, h: 0.05, color: 'inverseAccent' },
    ],
    quote: [
      { shape: 'rect', x: 0, y: 0, w: W, h: 0.1, color: 'accent2' },
      { shape: 'rect', x: 1.45, y: 2.2, w: 0.05, h: 2.9, color: 'accent' },
    ],
  },
};

/** 深色科技：深海军蓝底 + 青色霓虹强调 + 发光圆 */
const midnight: Theme = {
  id: 'midnight',
  name: '午夜',
  dark: true,
  colors: {
    background: '0B1020',
    surface: '151C33',
    title: 'F1F5FF',
    text: 'C3CCE0',
    muted: '8290AE',
    accent: '38BDF8',
    accent2: '818CF8',
    onAccent: '0B1020',
    border: '263052',
    chart: ['38BDF8', '818CF8', '34D399', 'FBBF24', 'F472B6', 'A78BFA'],
  },
  inverse: { background: '111936', title: 'FFFFFF', text: 'B8C4E0', accent: '38BDF8' },
  fonts: {
    heading: 'Microsoft YaHei',
    body: 'Microsoft YaHei',
    headingCss: CJK_SANS_CSS,
    bodyCss: CJK_SANS_CSS,
  },
  cardRadius: 0.1,
  titleCharSpacing: 0.5,
  decorations: {
    cover: [
      { shape: 'ellipse', x: 8.0, y: -2.6, w: 8.0, h: 8.0, color: 'accent2', opacity: 0.14 },
      { shape: 'ellipse', x: 10.2, y: 3.0, w: 4.6, h: 4.6, color: 'accent', opacity: 0.16 },
      { shape: 'rect', x: 0.9, y: 4.22, w: 1.0, h: 0.06, color: 'accent' },
      { shape: 'rect', x: 0, y: H - 0.06, w: W, h: 0.06, color: 'accent', opacity: 0.6 },
    ],
    section: [
      { shape: 'ellipse', x: 7.8, y: -2.0, w: 7.6, h: 7.6, color: 'inverseAccent', opacity: 0.1 },
      { shape: 'rect', x: 0, y: 0, w: 0.12, h: H, color: 'inverseAccent' },
    ],
    content: [
      { shape: 'rect', x: 0.75, y: 1.42, w: 0.6, h: 0.05, color: 'accent' },
      { shape: 'ellipse', x: 11.4, y: -1.6, w: 3.4, h: 3.4, color: 'accent2', opacity: 0.1 },
      { shape: 'rect', x: 0, y: H - 0.04, w: W, h: 0.04, color: 'accent', opacity: 0.4 },
    ],
    closing: [
      { shape: 'ellipse', x: 3.6, y: -1.4, w: 6.2, h: 6.2, color: 'inverseAccent', opacity: 0.1 },
      { shape: 'rect', x: 0, y: H - 0.06, w: W, h: 0.06, color: 'inverseAccent' },
    ],
    quote: [
      { shape: 'ellipse', x: 9.6, y: 3.2, w: 5.2, h: 5.2, color: 'accent2', opacity: 0.12 },
      { shape: 'rect', x: 1.45, y: 2.2, w: 0.06, h: 2.9, color: 'accent' },
    ],
  },
};

export const BUILTIN_THEMES: Record<ThemeId, Theme> = { aurora, paper, midnight };

export function normalizeHex(c: string): HexColor {
  return c.replace(/^#/, '').toUpperCase();
}

/** 将内部颜色转为 CSS 颜色；可带不透明度。 */
export function cssColor(c: HexColor, opacity?: number): string {
  const hex = normalizeHex(c);
  if (opacity === undefined || opacity >= 1) return `#${hex}`;
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
}

function cssStack(face: string, fallback: string): string {
  return `"${face.replace(/"/g, '')}", ${fallback}`;
}

/**
 * 解析 Deck.theme（主题 id 或覆盖对象）为完整主题。未知 id 回退 aurora。
 */
export function resolveTheme(theme: ThemeId | ThemeOverride | Theme | undefined): Theme {
  if (theme === undefined) return aurora;
  if (typeof theme === 'string') return BUILTIN_THEMES[theme] ?? aurora;
  if ('decorations' in theme) return theme;
  const base = BUILTIN_THEMES[theme.base ?? 'aurora'] ?? aurora;
  const c = theme.colors ?? {};
  const pick = (v: string | undefined, d: HexColor): HexColor => (v ? normalizeHex(v) : d);
  const chart = base.colors.chart.map((d, i) => pick(c.chart?.[i], d));
  const heading = theme.fonts?.heading ?? base.fonts.heading;
  const body = theme.fonts?.body ?? base.fonts.body;
  return {
    ...base,
    id: `${base.id}-custom`,
    colors: {
      ...base.colors,
      background: pick(c.background, base.colors.background),
      surface: pick(c.surface, base.colors.surface),
      title: pick(c.title, base.colors.title),
      text: pick(c.text, base.colors.text),
      muted: pick(c.muted, base.colors.muted),
      accent: pick(c.accent, base.colors.accent),
      accent2: pick(c.accent2, base.colors.accent2),
      chart,
    },
    // 浅色主题的反色页以强调色铺底，深色主题则保持深底、只换强调色
    inverse: c.accent
      ? base.dark
        ? { ...base.inverse, accent: normalizeHex(c.accent) }
        : { ...base.inverse, background: normalizeHex(c.accent) }
      : base.inverse,
    fonts: {
      heading,
      body,
      headingCss: theme.fonts?.heading ? cssStack(heading, CJK_SANS_CSS) : base.fonts.headingCss,
      bodyCss: theme.fonts?.body ? cssStack(body, CJK_SANS_CSS) : base.fonts.bodyCss,
    },
  };
}

export function resolveColorToken(theme: Theme, token: ColorToken): HexColor {
  switch (token) {
    case 'inverseAccent':
      return theme.inverse.accent;
    case 'inverseText':
      return theme.inverse.text;
    default:
      return theme.colors[token];
  }
}

/** 主题列表（供 UI 主题选择器使用） */
export function listThemes(): Array<{ id: ThemeId; name: string; dark: boolean; swatch: HexColor[] }> {
  return (Object.keys(BUILTIN_THEMES) as ThemeId[]).map((id) => {
    const t = BUILTIN_THEMES[id];
    return { id, name: t.name, dark: t.dark, swatch: [t.colors.background, t.colors.accent, t.colors.accent2, t.colors.title] };
  });
}
