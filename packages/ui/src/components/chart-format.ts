/** 图表里的数字和文字：刻度、单位、缩写、按宽度截断。都是纯计算，不碰 DOM。 */

export interface CompactUnit {
  from: number;
  suffix: string;
}

/** 文案里的「1e4:万,1e8:亿」。写坏的项直接忽略：最多是不缩写，不能让图画不出来 */
export function parseCompactUnits(raw: string): CompactUnit[] {
  return raw
    .split(',')
    .map((part) => {
      const [from = '', suffix = ''] = part.split(':');
      return { from: Number(from), suffix: suffix.trim() };
    })
    .filter((u) => Number.isFinite(u.from) && u.from > 1 && u.suffix !== '')
    .sort((a, b) => a.from - b.from);
}

const CURRENCY = /^([A-Z]{2})?[$¥€£₩₹]$/;
/** 短到可以跟在每个刻度后面的单位；其余的写在坐标轴标题里，免得刻度又长又重复 */
export const isTightUnit = (unit: string): boolean => /^([%‰]|°.?)$/.test(unit) || CURRENCY.test(unit);

export function withUnit(text: string, unit: string | undefined): string {
  if (!unit) return text;
  if (CURRENCY.test(unit)) return text.startsWith('-') ? `-${unit}${text.slice(1)}` : unit + text;
  // 西文单位与数字之间空一格（12 ms），符号和中文单位紧挨着（12%、12万元）
  return /^[A-Za-zµμΩ]/.test(unit) ? `${text} ${unit}` : text + unit;
}

const trimExponent = (text: string): string => text.replace(/\.?0+e/, 'e').replace('e+', 'e');
/** 超出这个范围时逐位写出来没法读，改用科学记数 */
const needsExponent = (v: number): boolean => v !== 0 && (Math.abs(v) >= 1e15 || Math.abs(v) < 1e-6);

/** 确切的数值，用在提示、图例和数据表里。15 位有效数字以内如实显示，只去掉 0.1 + 0.2 那种浮点尾巴 */
export function formatValue(value: number, unit?: string): string {
  const text = needsExponent(value)
    ? trimExponent(value.toExponential(6))
    : (Number(value.toPrecision(15)) || 0).toLocaleString('en-US', { maximumFractionDigits: 20 });
  return withUnit(text, unit);
}

/** 占比。很小的一块不能显示成 0%，看起来像没有 */
export function formatShare(share: number): string {
  if (share > 0 && share < 0.001) return '<0.1%';
  // 差一点到 100% 时也不能四舍五入成 100%：图上明明还有别的块
  if (share < 1 && share > 0.999) return '>99.9%';
  return `${Number((share * 100).toFixed(1))}%`;
}

/** 刻度到 1 万才缩写：几千的数字写全更好读，中英文一样 */
const COMPACT_FROM = 10_000;
/** 单位自己已经带「万」「亿」时再缩写，会出现「2万 万元」这种说法 */
const SCALED_UNIT = /^([十百千万亿]|k$|m$|b$|bn$|thousand|million|billion)/i;

/** 同一根轴上的刻度用同一种写法：同样的缩写、同样的小数位数 */
export function tickFormatter(ticks: readonly number[], unit: string | undefined, units: readonly CompactUnit[]): (value: number) => string {
  const max = Math.max(...ticks.map(Math.abs));
  const step = ticks.length > 1 ? Math.abs(ticks[1]! - ticks[0]!) : max;
  const tail = unit && isTightUnit(unit) ? unit : undefined;
  if (needsExponent(max)) {
    // 位数取到能区分相邻两个刻度为止
    const digits = Math.min(14, Math.max(0, Math.ceil(Math.log10(max / (step || max)) - 1e-9)));
    return (v) => withUnit(v === 0 ? '0' : trimExponent(v.toExponential(digits)), tail);
  }
  const compact = max >= COMPACT_FROM && !(unit && SCALED_UNIT.test(unit)) ? units.filter((u) => u.from <= max).at(-1) : undefined;
  const scale = compact?.from ?? 1;
  const decimals = Math.min(12, Math.max(0, Math.ceil(-Math.log10(step / scale || 1) - 1e-9)));
  return (v) => {
    if (v === 0) return withUnit('0', tail);
    const text = (v / scale).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    return withUnit(text + (compact?.suffix ?? ''), tail);
  };
}

/** 坐标轴标题：名称加单位。名称里已经写了单位、或单位已经跟在刻度后面，就不再重复 */
export function axisCaption(name: string | undefined, unit: string | undefined, join: (name: string, unit: string) => string): string {
  const rest = unit && !isTightUnit(unit) ? unit : '';
  if (!name) return rest;
  return rest && !name.includes(`(${rest})`) && !name.includes(`（${rest}）`) ? join(name, rest) : name;
}

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}]/u;
/**
 * 估算文字宽度，用来排版坐标轴标签。不去量真实 DOM：量一次就要多排一次版，60 个标签会闪。
 * 取值偏宽：估多了只是疏一点，估少了标签会互相压住。
 */
export function textWidth(text: string, fontSize = 12): number {
  let em = 0;
  for (const ch of text) em += WIDE.test(ch) ? 1 : /[MW@%mw]/.test(ch) ? 0.9 : /[A-Z]/.test(ch) ? 0.7 : /[.,:;'|!ijl\s]/.test(ch) ? 0.32 : 0.58;
  return em * fontSize;
}

export function truncateText(text: string, maxWidth: number, fontSize = 12): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const room = maxWidth - fontSize * 0.9;
  let used = 0;
  let out = '';
  for (const ch of text) {
    used += textWidth(ch, fontSize);
    if (used > room) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}
