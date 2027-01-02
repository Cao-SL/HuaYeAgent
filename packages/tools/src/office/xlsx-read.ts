/** .xlsx → 各工作表的单元格。工作表是边扫描边取的：几十万个单元格的 XML 建成树要占上 GB 的内存 */
import { columnName, type CellValue, type SheetData } from '@huaye/shared';
import { DocumentError } from './errors';
import { decodeCellEscapes, removeFunctionPrefix, serialToText, type DateKind } from './xlsx-common';
import { XmlScanner } from './xml';
import { openPackage, relTarget } from './zip';
import type { ReadXlsxOptions, XlsxContent } from './index';

/** Excel 的上限；超出的坐标只会来自坏文件 */
const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;

interface Workbook {
  sheets: Array<{ name: string; relId: string | undefined }>;
  date1904: boolean;
}

function parseWorkbook(xml: string): Workbook {
  const book: Workbook = { sheets: [], date1904: false };
  const sc = new XmlScanner(xml);
  while (sc.next()) {
    if (sc.kind !== 'open') continue;
    if (sc.name === 'workbookPr') book.date1904 = /^(1|true|on)$/i.test(sc.attrs().date1904 ?? '');
    else if (sc.name === 'sheet') {
      const { name, id } = sc.attrs();
      if (name !== undefined) book.sheets.push({ name, relId: id });
    }
  }
  return book;
}

/** 把当前元素（<si> 或 <is>）里的文字拼起来；拼音注音不算内容 */
function richText(sc: XmlScanner): string {
  const end = sc.name;
  let out = '';
  let inText = false;
  let phonetic = false;
  while (sc.next()) {
    if (sc.kind === 'text') {
      if (inText && !phonetic) out += sc.text();
    } else if (sc.name === 't') inText = sc.kind === 'open';
    else if (sc.name === 'rPh') phonetic = sc.kind === 'open';
    else if (sc.kind === 'close' && sc.name === end) break;
  }
  return decodeCellEscapes(out);
}

function parseSharedStrings(xml: string | null): string[] {
  const out: string[] = [];
  const sc = new XmlScanner(xml ?? '');
  while (sc.next()) if (sc.kind === 'open' && sc.name === 'si') out.push(richText(sc));
  return out;
}

/** 内置的日期格式。27–36、50–58 是中日韩版本的 Excel 和 WPS 才有的 */
function builtinDate(id: number): DateKind | null {
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 54) || id === 57 || id === 58) return 'date';
  if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || id === 45 || id === 47 || id === 55 || id === 56) return 'time';
  if (id === 22) return 'datetime';
  return id === 46 ? 'elapsed' : null;
}

/** 自定义格式是不是日期：去掉引号、方括号、转义里的内容，看剩下的字母 */
function customDate(code: string): DateKind | null {
  let elapsed = false;
  const bare = code
    .replace(/"[^"]*"|\\.|_.|\*./g, '')
    .replace(/\[([^\]]*)\]/g, (_, inner: string) => {
      elapsed ||= /^(h+|m+|s+)$/i.test(inner);
      return '';
    })
    .split(';')[0]!
    .replace(/general|am\/pm|a\/p/gi, '')
    .toLowerCase();
  if (elapsed) return 'elapsed';
  const date = /[yd]/.test(bare);
  const time = /[hs]/.test(bare);
  if (date) return time ? 'datetime' : 'date';
  if (time) return 'time';
  // 只有 m：单独出现时是月份
  return /m/.test(bare) ? 'date' : null;
}

/** 单元格的样式号 → 是不是日期 */
function parseDateStyles(xml: string | null): Array<DateKind | null> {
  const custom = new Map<number, DateKind | null>();
  const out: Array<DateKind | null> = [];
  let inCellXfs = false;
  const sc = new XmlScanner(xml ?? '');
  while (sc.next()) {
    if (sc.name === 'cellXfs' && sc.kind !== 'text') inCellXfs = sc.kind === 'open';
    if (sc.kind !== 'open') continue;
    if (sc.name === 'numFmt') {
      const { numFmtId, formatCode } = sc.attrs();
      if (numFmtId && formatCode !== undefined) custom.set(Number(numFmtId), customDate(formatCode));
    } else if (sc.name === 'xf' && inCellXfs) {
      const id = Number(sc.attrs().numFmtId ?? 0);
      out.push(custom.has(id) ? custom.get(id)! : builtinDate(id));
    }
  }
  return out;
}

/** 「C5」→ 第 5 行第 3 列（都从 0 开始）；不规范的返回 null */
function parseRef(ref: string): { row: number; col: number } | null {
  let col = 0;
  let i = 0;
  for (; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    col = col * 26 + c - 64;
  }
  const row = Number(ref.slice(i));
  return i > 0 && i <= 3 && Number.isInteger(row) && row > 0 ? { row: row - 1, col: col - 1 } : null;
}

interface SheetContext {
  strings: readonly string[];
  dates: ReadonlyArray<DateKind | null>;
  date1904: boolean;
}

interface RawCell {
  type: string;
  style: number;
  value: string | null;
  inline: string | null;
  formula: string | null;
}

/** 0.1+0.2 存的是 0.30000000000000004；Excel 自己只显示 15 位有效数字 */
const cleanNumber = (n: number): number => (Number.isSafeInteger(n) ? n : Number(n.toPrecision(15)));

function cellValue(cell: RawCell, ctx: SheetContext): CellValue {
  const { type, value } = cell;
  if (type === 'inlineStr') return cell.inline || null;
  // 没有算过的公式（很多库写出来的文件都是这样）：给公式本身，好过什么都没有
  if (!value) return cell.formula && (type !== 'str' || value === null) ? `=${removeFunctionPrefix(cell.formula)}` : null;
  const dateKind = ctx.dates[cell.style] ?? null;
  switch (type) {
    case 's':
      return ctx.strings[Number(value)] || null;
    case 'b':
      return value === '1' || value.toLowerCase() === 'true';
    case 'str':
      return decodeCellEscapes(value);
    case 'e':
      return value;
    case 'd': {
      const text = value.replace('T', ' ').replace(/(\.\d+)?Z?$/, '');
      return dateKind === 'date' ? text.slice(0, 10) : text;
    }
    default: {
      const n = Number(value);
      if (!Number.isFinite(n)) return value;
      return (dateKind && serialToText(n, dateKind, ctx.date1904)) ?? cleanNumber(n);
    }
  }
}

/** 只含文字的元素（<v>、<f>）的内容 */
function plainContent(sc: XmlScanner): string {
  let out = '';
  while (sc.next() && sc.kind === 'text') out += sc.text();
  return out;
}

interface Range {
  startRow: number;
  maxRows: number;
  maxCols: number;
}

function parseSheet(name: string, xml: string, ctx: SheetContext, range: Range): SheetData {
  const first = range.startRow - 1;
  const last = first + range.maxRows;
  const rows: CellValue[][] = [];
  let rowCount = 0;
  let colCount = 0;
  let row = -1;
  let col = -1;

  const sc = new XmlScanner(xml);
  let found = false;
  while (!found && sc.next()) found = sc.opens('sheetData');
  while (sc.next()) {
    if (sc.closes('sheetData')) break;
    if (sc.opens('row')) {
      const r = Number(sc.attrs().r);
      row = Number.isInteger(r) && r > 0 ? r - 1 : row + 1;
      col = -1;
      continue;
    }
    if (!sc.opens('c')) continue;
    const attrs = sc.attrs();
    const ref = attrs.r ? parseRef(attrs.r) : null;
    if (ref) ({ row, col } = ref);
    else col++;
    const wanted = row >= first && row < last && col < range.maxCols;
    const cell: RawCell = { type: attrs.t ?? 'n', style: Number(attrs.s ?? 0), value: null, inline: null, formula: null };
    let used = false;
    while (sc.next() && !sc.closes('c')) {
      if (sc.opens('is')) cell.inline = richText(sc);
      else if (sc.opens('v')) cell.value = plainContent(sc);
      else if (sc.opens('f')) cell.formula = plainContent(sc);
      else continue;
      used = true;
    }
    if (!used || row >= MAX_ROWS || col >= MAX_COLS) continue;
    const value = cellValue(cell, ctx);
    // 只有格式、没有内容的格子不算用到，否则整列设过格式的表会有上百万行
    if (value === null) continue;
    rowCount = Math.max(rowCount, row + 1);
    colCount = Math.max(colCount, col + 1);
    if (!wanted) continue;
    while (rows.length <= row - first) rows.push([]);
    const cells = rows[row - first]!;
    while (cells.length < col) cells.push(null);
    cells[col] = value;
  }
  // 要的范围里末尾是空行、但后面还有内容：补齐，调用方才能从下一行接着读
  const expected = Math.max(0, Math.min(rowCount, last) - first);
  while (rows.length < expected) rows.push([]);
  const truncated = expected > 0 && (last < rowCount || range.maxCols < colCount);
  return { name, rows, startRow: range.startRow, rowCount, colCount, truncated };
}

export async function readXlsx(bytes: Uint8Array, opts: ReadXlsxOptions = {}): Promise<XlsxContent> {
  const pkg = await openPackage(bytes, 'Excel');
  const main = await pkg.mainPart(/spreadsheetml\.(sheet|template)\.main|ms-excel\.(sheet|template)/i, 'xl/workbook.xml');
  const workbookXml = main ? await pkg.text(main) : null;
  if (main?.toLowerCase().endsWith('.bin')) throw new DocumentError('这是二进制格式的工作簿（.xlsb），请另存为 .xlsx');
  const book = workbookXml ? parseWorkbook(workbookXml) : null;
  if (!main || !book?.sheets.length) throw new DocumentError('不是有效的 Excel 文件（找不到工作表）');

  const rels = await pkg.rels(main);
  const dir = main.slice(0, main.lastIndexOf('/') + 1);
  const all = book.sheets.flatMap((s, i) => {
    const rel = s.relId ? rels.get(s.relId) : undefined;
    // 图表工作表没有单元格
    if (rel && !rel.type.endsWith('/worksheet')) return [];
    return [{ name: s.name, path: rel?.target ?? `${dir}worksheets/sheet${i + 1}.xml` }];
  });
  const names = all.map((s) => s.name);

  let wanted = all;
  if (opts.sheet !== undefined) {
    const key = opts.sheet.trim().toLowerCase();
    // 先按原样找：名字只差大小写和空格时才放宽
    const match = all.find((s) => s.name === opts.sheet) ?? all.find((s) => s.name.trim().toLowerCase() === key);
    if (!match) throw new DocumentError(`没有名为「${opts.sheet}」的工作表。这个文件里有：${names.map((n) => `「${n}」`).join('、')}`);
    wanted = [match];
  }

  const ctx: SheetContext = {
    strings: parseSharedStrings(await pkg.text(relTarget(rels, 'sharedStrings') ?? `${dir}sharedStrings.xml`)),
    dates: parseDateStyles(await pkg.text(relTarget(rels, 'styles') ?? `${dir}styles.xml`)),
    date1904: book.date1904,
  };
  const range: Range = {
    startRow: Math.max(1, Math.floor(opts.startRow ?? 1)),
    maxRows: opts.maxRows ?? MAX_ROWS,
    maxCols: opts.maxCols ?? MAX_COLS,
  };
  const sheets: SheetData[] = [];
  for (const { name, path } of wanted) {
    const xml = await pkg.text(path);
    if (xml === null) throw new DocumentError(`工作表「${name}」的内容缺失，文件可能已损坏`);
    sheets.push(parseSheet(name, xml, ctx, range));
  }
  return { names, sheets };
}

/** 一个单元格写成一行里的一格：里面的换行、制表符、竖线都不能原样出现，否则会错位 */
function cellText(value: CellValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value).replace(/\r\n?|\n/g, '\\n').replace(/\t/g, '\\t').replace(/\|/g, '\\|');
}

export function sheetToText(sheet: SheetData): string {
  const { name, rows, startRow, rowCount, colCount, truncated } = sheet;
  if (!rowCount) return `工作表「${name}」：空的`;
  const size = `工作表「${name}」：共 ${rowCount} 行 × ${colCount} 列`;
  if (!rows.length) return `${size}，第 ${startRow} 行往后没有内容`;
  const end = startRow + rows.length - 1;
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const out = [
    `${size}，下面是第 ${startRow}–${end} 行`,
    ['', ...Array.from({ length: width }, (_, i) => columnName(i))].join(' | ').trimStart(),
  ];
  for (let i = 0; i < rows.length; i++) {
    let blank = i;
    while (blank < rows.length && !rows[blank]!.length) blank++;
    // 大片的空行写成一句，不一行一行地占地方
    if (blank - i > 2) {
      out.push(`（第 ${startRow + i}–${startRow + blank - 1} 行是空的）`);
      i = blank - 1;
    } else out.push([String(startRow + i), ...rows[i]!.map(cellText)].join(' | '));
  }
  if (truncated) {
    if (width < colCount) out.push(`（只列到第 ${columnName(Math.max(0, width - 1))} 列，表里最多到第 ${columnName(colCount - 1)} 列）`);
    if (end < rowCount) out.push(`（还有 ${rowCount - end} 行，用 start_row=${end + 1} 接着读）`);
  }
  return out.join('\n');
}
