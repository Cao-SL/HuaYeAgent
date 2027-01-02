/** 行列数据 → .xlsx。元素的先后顺序是规范定死的，写错了 Excel 打开时会要求修复 */
import {
  columnName,
  SHEET_WRITE_MAX_COLS,
  SHEET_WRITE_MAX_ROWS,
  SHEET_WRITE_MAX_SHEETS,
  type CellValue,
  type SheetInput,
} from '@huaye/shared';
import { DocumentError } from './errors';
import { displayWidth } from './text';
import { addFunctionPrefix, encodeCellEscapes, looksLikeFormula, textToSerial } from './xlsx-common';
import { escapeXml, stripInvalidXml } from './xml';
import { packParts } from './zip';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** Excel 一个单元格最多放这么多字符，超出的文件打不开 */
const MAX_CELL_CHARS = 32_767;
const MIN_COL_WIDTH = 8;
const MAX_COL_WIDTH = 50;
/** 估列宽时看前多少行 */
const WIDTH_SAMPLE_ROWS = 1000;

/** 单元格的格式，顺序就是 styles.xml 里 cellXfs 的顺序；加粗的一套紧跟在后面 */
const FORMATS = [
  { key: 'general', xf: 'numFmtId="0"', extra: '' },
  { key: 'date', xf: 'numFmtId="164" applyNumberFormat="1"', extra: '' },
  { key: 'minute', xf: 'numFmtId="165" applyNumberFormat="1"', extra: '' },
  { key: 'datetime', xf: 'numFmtId="166" applyNumberFormat="1"', extra: '' },
  // quotePrefix 等于在 Excel 里手动加了撇号：用户双击编辑之后也不会变成公式或日期
  { key: 'text', xf: 'numFmtId="49" quotePrefix="1" applyNumberFormat="1"', extra: '' },
  { key: 'wrap', xf: 'numFmtId="0" applyAlignment="1"', extra: '<alignment vertical="top" wrapText="1"/>' },
] as const;

type FormatKey = (typeof FORMATS)[number]['key'];

const styleIndex = (key: FormatKey, bold: boolean): number =>
  FORMATS.findIndex((f) => f.key === key) + (bold ? FORMATS.length : 0);

const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/><numFmt numFmtId="166" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="等线"/><family val="2"/><charset val="134"/></font><font><b/><sz val="11"/><name val="等线"/><family val="2"/><charset val="134"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${FORMATS.length * 2}">${[0, 1]
  .flatMap((font) =>
    FORMATS.map(({ xf, extra }) => {
      const attrs = `${xf} fontId="${font}" fillId="0" borderId="0" xfId="0"${font ? ' applyFont="1"' : ''}`;
      return extra ? `<xf ${attrs}>${extra}</xf>` : `<xf ${attrs}/>`;
    }),
  )
  .join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

class SharedStrings {
  private readonly index = new Map<string, number>();
  private total = 0;

  add(text: string): number {
    this.total++;
    let i = this.index.get(text);
    if (i === undefined) {
      i = this.index.size;
      this.index.set(text, i);
    }
    return i;
  }

  xml(): string {
    const items = [...this.index.keys()].map((t) => `<si><t xml:space="preserve">${escapeXml(encodeCellEscapes(t))}</t></si>`);
    return `${HEAD}<sst xmlns="${MAIN}" count="${this.total}" uniqueCount="${this.index.size}">${items.join('')}</sst>`;
  }
}

/** 截到单元格放得下的长度，不从一个字（代理对）中间切开 */
function cellString(text: string): string {
  const clean = stripInvalidXml(text.replace(/\r\n?/g, '\n'));
  return clean.length <= MAX_CELL_CHARS ? clean : stripInvalidXml(clean.slice(0, MAX_CELL_CHARS));
}

interface Cell {
  /** <c> 里 r、s 之外的部分 */
  type: string;
  body: string;
  format: FormatKey;
  width: number;
}

function encodeCell(value: CellValue, strings: SharedStrings): (Cell & { formula?: boolean }) | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return { type: '', body: `<v>${value}</v>`, format: 'general', width: String(value).length };
  }
  if (typeof value === 'boolean') return { type: ' t="b"', body: `<v>${value ? 1 : 0}</v>`, format: 'general', width: 5 };

  const forced = value.startsWith("'");
  const text = cellString(forced ? value.slice(1) : value);
  if (!text) return null;
  const literal = (format: FormatKey): Cell => ({
    type: ' t="s"',
    body: `<v>${strings.add(text)}</v>`,
    format,
    width: Math.max(...text.split('\n', 20).map((l) => displayWidth(l.slice(0, 200)))),
  });
  if (forced) return literal('text');
  if (text.startsWith('=') && text.length > 1) {
    const formula = text.slice(1).trim();
    if (!looksLikeFormula(formula)) return literal('text');
    return { type: '', body: `<f>${escapeXml(addFunctionPrefix(formula))}</f>`, format: 'general', width: 10, formula: true };
  }
  const date = textToSerial(text);
  if (date) return { type: '', body: `<v>${date.serial}</v>`, format: date.kind, width: text.length };
  return literal(text.includes('\n') ? 'wrap' : 'general');
}

function validate(sheets: readonly SheetInput[]): void {
  if (!sheets.length) throw new DocumentError('至少要有一个工作表');
  if (sheets.length > SHEET_WRITE_MAX_SHEETS) {
    throw new DocumentError(`工作表太多：最多 ${SHEET_WRITE_MAX_SHEETS} 个，这里有 ${sheets.length} 个`);
  }
  const seen = new Set<string>();
  sheets.forEach(({ name, rows }, i) => {
    const fail = (why: string): never => {
      throw new DocumentError(`第 ${i + 1} 个工作表「${name}」${why}`);
    };
    if (!name.trim()) throw new DocumentError(`第 ${i + 1} 个工作表没有名字`);
    if (name.length > 31) fail(`的名字太长：最多 31 个字符，这里有 ${name.length} 个`);
    if (/[:\\/?*[\]]/.test(name)) fail('的名字里不能有 : \\ / ? * [ ]');
    if (/^'|'$/.test(name)) fail('的名字不能以单引号开头或结尾');
    if (stripInvalidXml(name) !== name || /[\n\r\t]/.test(name)) fail('的名字里有不能用的控制字符');
    const key = name.toLowerCase();
    if (seen.has(key)) fail('和前面的工作表重名（不区分大小写）');
    seen.add(key);
    if (rows.length > SHEET_WRITE_MAX_ROWS) fail(`行数太多：最多 ${SHEET_WRITE_MAX_ROWS} 行，这里有 ${rows.length} 行`);
    const wide = rows.findIndex((r) => r.length > SHEET_WRITE_MAX_COLS);
    if (wide >= 0) fail(`第 ${wide + 1} 行的列数太多：最多 ${SHEET_WRITE_MAX_COLS} 列，这里有 ${rows[wide]!.length} 列`);
  });
}

function sheetXml(sheet: SheetInput, index: number, strings: SharedStrings): { xml: string; formulas: boolean } {
  const header = sheet.header !== false && sheet.rows.length > 0;
  const columns = Array.from({ length: sheet.rows.reduce((w, r) => Math.max(w, r.length), 0) }, (_, i) => columnName(i));
  const widths = columns.map(() => 0);
  let formulas = false;
  const body = sheet.rows.map((row, r) => {
    const bold = header && r === 0;
    let cells = '';
    row.forEach((value, c) => {
      const cell = encodeCell(value, strings);
      if (!cell) return;
      formulas ||= cell.formula ?? false;
      if (r < WIDTH_SAMPLE_ROWS) widths[c] = Math.max(widths[c]!, cell.width * (bold ? 1.1 : 1));
      const style = styleIndex(cell.format, bold);
      cells += `<c r="${columns[c]}${r + 1}"${style ? ` s="${style}"` : ''}${cell.type}>${cell.body}</c>`;
    });
    return cells ? `<row r="${r + 1}">${cells}</row>` : '';
  });
  const cols = widths
    .map((w, i) => {
      const width = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.ceil(w) + 2));
      return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
    })
    .join('');
  const pane = header
    ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    : '';
  const view = `<sheetView${index === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"${pane ? `>${pane}</sheetView>` : '/>'}`;
  const xml =
    `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews>${view}</sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
    // 没有列时不能写空的 <cols>
    `${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body.join('')}</sheetData></worksheet>`;
  return { xml, formulas };
}

export async function writeXlsx(sheets: SheetInput[]): Promise<Uint8Array> {
  validate(sheets);
  const strings = new SharedStrings();
  const parts = sheets.map((s, i) => sheetXml(s, i, strings));
  const sheetPart = (i: number): string => `worksheets/sheet${i + 1}.xml`;
  // 公式没有写算好的值，要让 Excel 打开时全部算一遍
  const calc = parts.some((p) => p.formulas) ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : '';
  const override = (path: string, type: string): string => `<Override PartName="/xl/${path}" ContentType="${SHEET_TYPE}.${type}+xml"/>`;
  const rel = (id: number, type: string, target: string): string =>
    `<Relationship Id="rId${id}" Type="${R}/${type}" Target="${target}"/>`;
  return packParts([
    [
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override('workbook.xml', 'sheet.main')}${sheets.map((_, i) => override(sheetPart(i), 'worksheet')).join('')}${override('styles.xml', 'styles')}${override('sharedStrings.xml', 'sharedStrings')}</Types>`,
    ],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${PKG_RELS}">${rel(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`],
    [
      'xl/workbook.xml',
      `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${R}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews><sheets>${sheets
        .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets>${calc}</workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${HEAD}<Relationships xmlns="${PKG_RELS}">${sheets.map((_, i) => rel(i + 1, 'worksheet', sheetPart(i))).join('')}${rel(sheets.length + 1, 'styles', 'styles.xml')}${rel(sheets.length + 2, 'sharedStrings', 'sharedStrings.xml')}</Relationships>`,
    ],
    ...parts.map((p, i) => [`xl/${sheetPart(i)}`, p.xml] as const),
    ['xl/styles.xml', STYLES],
    ['xl/sharedStrings.xml', strings.xml()],
  ]);
}
