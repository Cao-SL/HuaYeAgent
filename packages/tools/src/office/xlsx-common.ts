/** 读和写共用：日期序列号、新函数的前缀、_xHHHH_ 转义。两边必须互逆，所以放在一起 */

const DAY_MS = 86_400_000;
/** 9999-12-31，再往后 Excel 不当日期 */
const MAX_SERIAL = 2_958_465;
/** Excel 的 1900 日期系统里有一个不存在的 1900-02-29（序列号 60），从这一天起都多算了一天 */
const LEAP_BUG = 60;

export type DateKind = 'date' | 'datetime' | 'time' | 'elapsed';

const pad = (n: number): string => String(n).padStart(2, '0');

const clock = (seconds: number): string =>
  `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;

/** 序列号 → 日期文字；不在日期范围里的返回 null（当普通数字） */
export function serialToText(serial: number, kind: DateKind, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial >= MAX_SERIAL + 1) return null;
  // 先换算成整秒再拆：0.1 秒以内的浮点误差不能把 09:30:00 变成 09:29:59
  const total = Math.round(serial * 86_400);
  const day = Math.floor(total / 86_400);
  const seconds = total % 86_400;
  if (kind === 'elapsed') return clock(total);
  if (kind === 'time' || (kind === 'datetime' && day === 0 && !date1904)) return clock(seconds);
  let date: string;
  if (date1904) date = new Date(Date.UTC(1904, 0, 1) + day * DAY_MS).toISOString().slice(0, 10);
  else if (day === 0) return null;
  else if (day === LEAP_BUG) date = '1900-02-29';
  else date = new Date(Date.UTC(1899, 11, day < LEAP_BUG ? 31 : 30) + day * DAY_MS).toISOString().slice(0, 10);
  return kind === 'date' ? date : `${date} ${clock(seconds)}`;
}

/** 日期样子的文字 → 序列号（1900 日期系统）；不是真实存在的日期返回 null */
export function textToSerial(text: string): { serial: number; kind: 'date' | 'datetime' | 'minute' } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!m) return null;
  const [year, month, date, hour, minute, second] = m.slice(1).map((v) => Number(v ?? 0)) as [number, number, number, number, number, number];
  const ms = Date.UTC(year, month - 1, date);
  const check = new Date(ms);
  if (year < 1900 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const days = Math.round((ms - Date.UTC(1899, 11, 31)) / DAY_MS);
  const serial = (days >= LEAP_BUG ? days + 1 : days) + (hour * 3600 + minute * 60 + second) / 86_400;
  return { serial, kind: m[4] === undefined ? 'date' : m[6] === undefined ? 'minute' : 'datetime' };
}

// 2010 以后加的函数在文件里要带前缀，不带的话 Excel 打开时显示 #NAME?
const NEW_FUNCTIONS =
  'CONCAT|TEXTJOIN|IFS|SWITCH|MAXIFS|MINIFS|XLOOKUP|XMATCH|UNIQUE|SEQUENCE|SORTBY|RANDARRAY|TEXTSPLIT|TEXTBEFORE|TEXTAFTER|VSTACK|HSTACK|TOCOL|TOROW|TAKE|DROP|STDEV\\.S|STDEV\\.P|VAR\\.S|VAR\\.P|RANK\\.EQ|RANK\\.AVG|PERCENTILE\\.INC|PERCENTILE\\.EXC|QUARTILE\\.INC|QUARTILE\\.EXC|MODE\\.SNGL|DAYS|ISOWEEKNUM|IFNA|NUMBERVALUE|UNICHAR|UNICODE|XOR|FORECAST\\.LINEAR';
const PREFIXED = new RegExp(`(?<![\\w.])(?:(${NEW_FUNCTIONS})|(FILTER|SORT))(?=\\()`, 'gi');

/** 公式里的文字（双引号）和工作表名（单引号）不能动 */
const outsideQuotes = (formula: string, change: (part: string) => string): string =>
  formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join('');

export const addFunctionPrefix = (formula: string): string =>
  outsideQuotes(formula, (p) =>
    p.replace(PREFIXED, (_, plain?: string, sheet?: string) =>
      plain ? `_xlfn.${plain.toUpperCase()}` : `_xlfn._xlws.${sheet!.toUpperCase()}`,
    ),
  );

export const removeFunctionPrefix = (formula: string): string =>
  outsideQuotes(formula, (p) => p.replace(/_xlfn\.(?:_xlws\.)?|_xlpm\./g, ''));

/**
 * 像不像一个写得通的公式。「=== 合计 ===」这样的文字要是当公式写进去，Excel 打开时会说文件有问题，
 * 所以明显不成立的按文字写。
 */
export function looksLikeFormula(formula: string): boolean {
  if (!formula.trim() || formula.length > 8000) return false;
  const bare = formula.replace(/"(?:[^"]|"")*"/g, '0').replace(/'(?:[^']|'')*'/g, 'S');
  // 中文标点、没配对的引号、公式里不会出现的符号；分号只在数组常量里有
  if (/["'\n，；：（）“”。、？！?~`|\\]/.test(bare) || (bare.includes(';') && !bare.includes('{'))) return false;
  // 以运算符开头或结尾、两个运算符连在一起
  if (/^\s*[=<>*/^&,)]|[-+*/^&=<>,(]\s*$/.test(bare)) return false;
  if (/[*/^&=,(]\s*[*/^&=)]/.test(bare.replace(/,\s*(?=[,)])|\(\s*\)/g, ''))) return false;
  // 「5 个苹果」「3D 模型」：两个词之间没有运算符，或者数字后面直接跟着字（1E5 除外）
  if (/[\p{L}\p{N})]\s+[\p{L}\p{N}(]/u.test(bare)) return false;
  if (/(?<![\p{L}\p{N}_.$])\d[\d.]*(?![\d.]|e[+-]?\d)[\p{L}_]/iu.test(bare)) return false;
  let depth = 0;
  for (const c of bare) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

/** 单元格文字里的控制字符写成 _x000D_ 的样子；文字本身长这样时，前面的下划线要转义 */
export const decodeCellEscapes = (text: string): string =>
  text.includes('_x')
    ? text.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/\r\n?/g, '\n')
    : text;

export const encodeCellEscapes = (text: string): string => text.replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_');
