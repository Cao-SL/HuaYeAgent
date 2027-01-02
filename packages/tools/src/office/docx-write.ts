/**
 * Markdown → .docx。元素的先后顺序是规范定死的（pPr、rPr、tblPr 里面也一样），
 * 写错了 Word 会报「文件已损坏」，改这里时要对照 ECMA-376 的 CT_PPr / CT_RPr / CT_TblPr。
 */
import { DocumentError } from './errors';
import { imageText, parseMarkdown, plainText, type Align, type Block, type Inline } from './markdown';
import { displayWidth, isCjk, safeUrl } from './text';
import { escapeXml } from './xml';
import { packParts } from './zip';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A4 纸、四边 2.54 厘米时正文的宽度（单位是 1/20 磅） */
const PAGE_W = 11906;
const PAGE_H = 16838;
const MARGIN = 1440;
const TEXT_W = PAGE_W - MARGIN * 2;
/** 列表每一级缩进多少；Word 的多级列表最多 9 级 */
const LIST_INDENT = 440;
const MAX_LEVEL = 8;
const QUOTE_INDENT = 360;
/** Word 的表格最多这么多列，超出的文件打不开 */
const MAX_TABLE_COLS = 63;

const BULLET_ABSTRACT = 0;
const ORDERED_ABSTRACT = 1;
const BULLET_NUM = 1;

interface RunFormat {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: boolean;
}

/** 块所在的位置：几层引用、第几级列表、额外缩进多少 */
interface Place {
  quote: number;
  level: number;
  indent: number;
}

interface ParagraphProps {
  style?: string;
  numId?: number;
  level?: number;
  left?: number;
  align?: Align;
  /** 段落下面画一条线（分隔线） */
  rule?: boolean;
  tight?: boolean;
}

/** 一个段落的文字和里面的格式 → 若干 run。制表符和换行在 Word 里是元素，不是字符 */
function runs(text: string, f: RunFormat): string {
  if (!text) return '';
  let props = '';
  if (f.code) props += '<w:rStyle w:val="InlineCode"/>';
  else if (f.link) props += '<w:rStyle w:val="Hyperlink"/>';
  // 弯引号、省略号中西文共用一个字符，不加这个提示 Word 会用西文字体画成半宽
  if ([...text].some(isCjk)) props += '<w:rFonts w:hint="eastAsia"/>';
  if (f.bold) props += '<w:b/><w:bCs/>';
  if (f.italic) props += '<w:i/><w:iCs/>';
  if (f.strike) props += '<w:strike/>';
  const body = text
    .split(/(\n|\t)/)
    .map((part) => {
      if (part === '\n') return '<w:br/>';
      if (part === '\t') return '<w:tab/>';
      return part ? `<w:t xml:space="preserve">${escapeXml(part)}</w:t>` : '';
    })
    .join('');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${body}</w:r>`;
}

function paragraph(content: string, p: ParagraphProps): string {
  let props = '';
  if (p.style) props += `<w:pStyle w:val="${p.style}"/>`;
  if (p.numId !== undefined) props += `<w:numPr><w:ilvl w:val="${p.level ?? 0}"/><w:numId w:val="${p.numId}"/></w:numPr>`;
  if (p.rule) props += '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>';
  if (p.tight) props += '<w:spacing w:before="0" w:after="0"/>';
  if (p.left) props += p.numId === undefined ? `<w:ind w:left="${p.left}"/>` : `<w:ind w:left="${p.left}" w:hanging="${LIST_INDENT}"/>`;
  if (p.align === 'center' || p.align === 'right') props += `<w:jc w:val="${p.align}"/>`;
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
}

class DocxWriter {
  private readonly links = new Map<string, string>();
  /** 每个有序列表一个编号实例，各自从头编号；下标 + 2 是 numId（1 给无序列表） */
  private readonly ordered: Array<{ level: number; start: number }> = [];

  private inline(nodes: readonly Inline[], f: RunFormat = {}): string {
    return nodes
      .map((n) => {
        switch (n.type) {
          case 'text':
            return runs(n.text, f);
          case 'code':
            return runs(n.text, { ...f, code: true });
          case 'break':
            return '<w:r><w:br/></w:r>';
          case 'image':
            return runs(imageText(n.alt), f);
          case 'strong':
            return this.inline(n.children, { ...f, bold: true });
          case 'em':
            return this.inline(n.children, { ...f, italic: true });
          case 'del':
            return this.inline(n.children, { ...f, strike: true });
          case 'link': {
            const url = safeUrl(n.href);
            if (!url || !n.children.length) return this.inline(n.children, f);
            return `<w:hyperlink r:id="${this.linkId(url)}" w:history="1">${this.inline(n.children, { ...f, link: true })}</w:hyperlink>`;
          }
        }
      })
      .join('');
  }

  private linkId(url: string): string {
    let id = this.links.get(url);
    if (!id) {
      id = `rIdLink${this.links.size + 1}`;
      this.links.set(url, id);
    }
    return id;
  }

  blocks(content: readonly Block[], place: Place): string {
    let out = '';
    content.forEach((b, i) => {
      // 相邻的两个代码块会连成一片底色，中间隔一个空段
      if (b.type === 'code' && content[i - 1]?.type === 'code') out += paragraph('', { tight: true });
      out += this.block(b, place);
    });
    return out;
  }

  private block(b: Block, place: Place): string {
    const left = place.indent + place.quote * QUOTE_INDENT;
    switch (b.type) {
      case 'heading':
        return paragraph(this.inline(b.children), { style: `Heading${b.level}`, left });
      case 'paragraph':
        return paragraph(this.inline(b.children), { style: this.textStyle(place), left });
      case 'code':
        return paragraph(runs(b.text, {}), { style: 'CodeBlock', left });
      case 'rule':
        return paragraph('', { rule: true, left });
      case 'quote':
        return this.blocks(b.children, { ...place, quote: place.quote + 1 });
      case 'list':
        return this.list(b, place);
      case 'table':
        return this.table(b, left);
    }
  }

  private textStyle(place: Place): string | undefined {
    if (place.quote) return 'Quote';
    return place.level >= 0 ? 'ListParagraph' : undefined;
  }

  private list(list: Extract<Block, { type: 'list' }>, outer: Place): string {
    const level = Math.min(outer.level + 1, MAX_LEVEL);
    let numId = BULLET_NUM;
    if (list.ordered) {
      this.ordered.push({ level, start: list.start });
      numId = this.ordered.length + 1;
    }
    const place: Place = { quote: outer.quote, level, indent: (level + 1) * LIST_INDENT };
    const left = place.indent + place.quote * QUOTE_INDENT;
    return list.items
      .map((item) => {
        const [first, ...rest] = item;
        const numbered = { numId, level, left };
        if (first?.type === 'paragraph') {
          return paragraph(this.inline(first.children), { style: 'ListParagraph', ...numbered }) + this.blocks(rest, place);
        }
        if (first?.type === 'heading') {
          return paragraph(this.inline(first.children), { style: `Heading${first.level}`, ...numbered }) + this.blocks(rest, place);
        }
        // 一上来就是代码块、表格或下一级列表：编号没有地方挂，先写一个空的
        return paragraph('', { style: 'ListParagraph', ...numbered }) + this.blocks(item, place);
      })
      .join('');
  }

  private table(t: Extract<Block, { type: 'table' }>, left: number): string {
    if (t.header.length > MAX_TABLE_COLS) {
      throw new DocumentError(`Word 的表格最多 ${MAX_TABLE_COLS} 列，这里有 ${t.header.length} 列；列多的数据请写成 .xlsx`);
    }
    const total = Math.max(TEXT_W - left, 2000);
    const widths = columnWidths([t.header, ...t.rows], total);
    const row = (cells: readonly Inline[][], header: boolean): string =>
      `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${cells
        .map(
          (c, i) =>
            `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${
              header ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : ''
            }</w:tcPr>${paragraph(this.inline(c, { bold: header }), { style: 'TableText', align: t.align[i] ?? null })}</w:tc>`,
        )
        .join('')}</w:tr>`;
    return (
      `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${total}" w:type="dxa"/>` +
      `${left ? `<w:tblInd w:w="${left}" w:type="dxa"/>` : ''}<w:tblLayout w:type="autofit"/>` +
      '<w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>' +
      `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>` +
      row(t.header, true) +
      t.rows.map((r) => row(r, false)).join('') +
      // 表格后面必须有段落：紧挨着的两个表格会被 Word 合成一个，文档也不能以表格结尾
      `</w:tbl>${paragraph('', { tight: true })}`
    );
  }

  relationships(): string {
    const fixed = (['styles', 'numbering', 'settings', 'fontTable'] as const)
      .map((name, i) => `<Relationship Id="rId${i + 1}" Type="${R}/${name}" Target="${name}.xml"/>`)
      .join('');
    const links = [...this.links]
      .map(([url, id]) => `<Relationship Id="${id}" Type="${R}/hyperlink" Target="${escapeXml(url)}" TargetMode="External"/>`)
      .join('');
    return `${HEAD}<Relationships xmlns="${PKG_RELS}">${fixed}${links}</Relationships>`;
  }

  numbering(): string {
    const bullets = ['•', '◦', '▪'];
    const formats = ['decimal', 'lowerLetter', 'lowerRoman'];
    const levels = (ordered: boolean): string =>
      Array.from({ length: MAX_LEVEL + 1 }, (_, l) => {
        const format = ordered ? formats[l % 3] : 'bullet';
        const label = ordered ? `%${l + 1}.` : bullets[l % 3];
        return (
          `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${label}"/><w:lvlJc w:val="left"/>` +
          `<w:pPr><w:ind w:left="${(l + 1) * LIST_INDENT}" w:hanging="${LIST_INDENT}"/></w:pPr></w:lvl>`
        );
      }).join('');
    const abstract = (id: number, ordered: boolean): string =>
      `<w:abstractNum w:abstractNumId="${id}"><w:nsid w:val="4A1C00${id}1"/><w:multiLevelType w:val="hybridMultilevel"/>${levels(ordered)}</w:abstractNum>`;
    const nums = this.ordered
      .map(
        ({ level, start }, i) =>
          `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="${ORDERED_ABSTRACT}"/>` +
          `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
      )
      .join('');
    return (
      `${HEAD}<w:numbering xmlns:w="${W}">${abstract(BULLET_ABSTRACT, false)}${abstract(ORDERED_ABSTRACT, true)}` +
      `<w:num w:numId="${BULLET_NUM}"><w:abstractNumId w:val="${BULLET_ABSTRACT}"/></w:num>${nums}</w:numbering>`
    );
  }
}

/** 按内容的宽度分配各列，太窄和太宽的都收一收 */
function columnWidths(rows: ReadonlyArray<readonly Inline[][]>, total: number): number[] {
  const weights = rows[0]!.map((_, c) => {
    let max = 4;
    for (const row of rows) max = Math.max(max, Math.min(40, displayWidth(plainText(row[c] ?? []))));
    return max;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => Math.max(1, Math.floor((w / sum) * total)));
}

const HEADING_SIZES = [36, 30, 26, 24, 22, 21];

const STYLES = `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="微软雅黑" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>${[
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120" w:line="312" w:lineRule="auto"/></w:pPr></w:style>',
  '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>',
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>',
  '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>',
  ...HEADING_SIZES.map(
    (size, i) =>
      `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${i < 2 ? 320 : 240}" w:after="120"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`,
  ),
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>',
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr></w:pPr><w:rPr><w:color w:val="595959"/></w:rPr></w:style>',
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:before="60" w:after="160" w:line="264" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:noProof/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>',
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="264" w:lineRule="auto"/></w:pPr></w:style>',
  '<w:style w:type="character" w:customStyle="1" w:styleId="InlineCode"><w:name w:val="Inline Code"/><w:basedOn w:val="DefaultParagraphFont"/><w:qFormat/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:noProof/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:rPr></w:style>',
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>',
  `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders>${[
    'top',
    'left',
    'bottom',
    'right',
    'insideH',
    'insideV',
  ]
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
    .join('')}</w:tblBorders></w:tblPr></w:style>`,
].join('')}</w:styles>`;

// 没有兼容模式的声明，Word 会用「兼容模式」打开，标题栏上也会显示
const SETTINGS = `${HEAD}<w:settings xmlns:w="${W}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

const FONT_TABLE = `${HEAD}<w:fonts xmlns:w="${W}">${['Calibri', '微软雅黑', 'Consolas'].map((f) => `<w:font w:name="${f}"/>`).join('')}</w:fonts>`;

const CONTENT_TYPES = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD_TYPE}.document.main+xml"/>${['styles', 'numbering', 'settings', 'fontTable'].map((n) => `<Override PartName="/word/${n}.xml" ContentType="${WORD_TYPE}.${n}+xml"/>`).join('')}</Types>`;

const ROOT_RELS = `${HEAD}<Relationships xmlns="${PKG_RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`;

export async function writeDocx(markdown: string): Promise<Uint8Array> {
  const writer = new DocxWriter();
  const body = writer.blocks(parseMarkdown(markdown), { quote: 0, level: -1, indent: 0 }) || paragraph('', {});
  const section =
    `<w:sectPr><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/>` +
    `<w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>`;
  return packParts([
    ['[Content_Types].xml', CONTENT_TYPES],
    ['_rels/.rels', ROOT_RELS],
    ['word/document.xml', `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}${section}</w:body></w:document>`],
    ['word/styles.xml', STYLES],
    ['word/numbering.xml', writer.numbering()],
    ['word/settings.xml', SETTINGS],
    ['word/fontTable.xml', FONT_TABLE],
    ['word/_rels/document.xml.rels', writer.relationships()],
  ]);
}
