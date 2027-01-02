import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 颜色 token 的可读性守卫：文字压在它会出现的底色上，对比度不低于 4.5:1（WCAG AA 正文）。
 * 这些值以前有几处只有 2.5–3.5:1；改 token 时这里先报错，比靠眼睛看可靠。
 */
const css = readFileSync(fileURLToPath(new URL('./theme.css', import.meta.url)), 'utf8');

/** 取某个规则块里声明的十六进制颜色；start 是块开头的原文 */
function block(start: string): Record<string, string> {
  const from = css.indexOf(start);
  if (from < 0) throw new Error(`theme.css 里找不到 ${start}`);
  const body = css.slice(from + start.length, css.indexOf('}', from));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

const base = block(':root {');
const light = block(":root {\n  color-scheme: light;");
const dark = block(":root[data-theme='dark'] {");
const system = block(":root:not([data-theme]) {");

const PRESETS = ['indigo', 'blue', 'teal', 'green', 'orange', 'rose'] as const;
/** 每个主色预设的四个值；靛蓝是默认值，写在 :root 里 */
function preset(name: (typeof PRESETS)[number]): { l: string; hl: string; d: string; hd: string } {
  const b = name === 'indigo' ? base : block(`:root[data-accent='${name}'] {`);
  const l = base[`--swatch-${name}`];
  if (!l || !b['--accent-hover-l'] || !b['--accent-d'] || !b['--accent-hover-d']) throw new Error(`主色 ${name} 的值不全`);
  return { l, hl: b['--accent-hover-l'], d: b['--accent-d'], hd: b['--accent-hover-d'] };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
const AA = 4.5;

describe.each([
  ['亮色', light],
  ['暗色', dark],
])('%s主题', (_, theme) => {
  const get = (name: string): string => {
    const v = theme[name];
    if (!v) throw new Error(`缺少 ${name}`);
    return v;
  };

  it.each(['--text-primary', '--text-secondary', '--text-tertiary'])('%s 在 app / surface / subtle 上可读', (text) => {
    for (const bg of ['--bg-app', '--bg-surface', '--bg-subtle']) expect(contrast(get(text), get(bg)), `${text} on ${bg}`).toBeGreaterThanOrEqual(AA);
  });

  it('三级文字仍然比次要文字淡，层级没有丢', () => {
    const on = get('--bg-surface');
    expect(contrast(get('--text-secondary'), on)).toBeGreaterThan(contrast(get('--text-tertiary'), on) + 1);
  });

  it.each(['--success', '--warning', '--danger'])('%s 当文字用时在 app / surface 上可读', (status) => {
    for (const bg of ['--bg-app', '--bg-surface']) expect(contrast(get(status), get(bg)), `${status} on ${bg}`).toBeGreaterThanOrEqual(AA);
  });

  it.each([1, 2, 3, 4, 5, 6])('图表色 %i 作为线条和图形时，与 app / surface 的对比度不低于 3:1', (n) => {
    for (const bg of ['--bg-app', '--bg-surface']) expect(contrast(get(`--chart-${n}`), get(bg)), `chart-${n} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it('危险按钮上的字可读', () => {
    for (const fill of ['--danger', '--danger-hover']) expect(contrast(get('--on-accent'), get(fill)), fill).toBeGreaterThanOrEqual(AA);
  });

  it.each(PRESETS)('主色 %s：按钮上的字、当文字用的主色都可读', (name) => {
    const p = preset(name);
    const [fill, hover] = theme === light ? [p.l, p.hl] : [p.d, p.hd];
    expect(contrast(get('--on-accent'), fill), '按钮').toBeGreaterThanOrEqual(AA);
    expect(contrast(get('--on-accent'), hover), '按钮悬停').toBeGreaterThanOrEqual(AA);
    for (const bg of ['--bg-app', '--bg-surface']) expect(contrast(fill, get(bg)), `链接 on ${bg}`).toBeGreaterThanOrEqual(AA);
  });
});

it('设置页的色块用的是亮色主色，白色的勾在上面可读', () => {
  for (const name of PRESETS) expect(contrast(base['--white']!, preset(name).l), name).toBeGreaterThanOrEqual(AA);
});

it('跟随系统的暗色和手动选的暗色是同一套值', () => {
  expect(system).toEqual(dark);
});
