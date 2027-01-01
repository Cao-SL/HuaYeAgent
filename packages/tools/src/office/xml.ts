/**
 * 读写 OOXML 要用到的最小 XML 工具。只做顺序扫描和按需建树，不验证文档，遇到不规范的地方跳过。
 * 元素名和属性名都去掉命名空间前缀：不同软件导出的前缀会有差异，而要读的这些部件里本地名不冲突。
 */

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 只认预定义实体和字符引用；不展开 DTD 里自定义的实体，也就没有「实体炸弹」 */
export function decodeXml(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

// XML 1.0 不允许的字符：写进去 Office 会报文件损坏。落单的代理项同样不能编码成 UTF-8
const INVALID =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const stripInvalidXml = (text: string): string => text.replace(INVALID, '');

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export const escapeXml = (text: string): string => stripInvalidXml(text).replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);

const isSpace = (code: number): boolean => code === 32 || code === 10 || code === 9 || code === 13;

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

/**
 * 顺序扫描器：大的工作表有上百 MB 的 XML，不能先建成树。
 * 自闭合的元素也会给出一对 open / close，用的地方不必分两种情况。
 */
export class XmlScanner {
  kind: 'open' | 'close' | 'text' = 'text';
  /** open / close 时的本地名 */
  name = '';
  private pos = 0;
  private pendingClose = false;
  private rawStart = 0;
  private rawEnd = 0;
  private cdata = false;

  constructor(private readonly xml: string) {}

  next(): boolean {
    if (this.pendingClose) {
      this.pendingClose = false;
      this.kind = 'close';
      return true;
    }
    const { xml } = this;
    for (;;) {
      if (this.pos >= xml.length) return false;
      if (xml.charCodeAt(this.pos) !== 60) {
        const lt = xml.indexOf('<', this.pos);
        return this.emitText(this.pos, lt < 0 ? xml.length : lt, lt < 0 ? xml.length : lt, false);
      }
      const c = xml.charCodeAt(this.pos + 1);
      if (c === 33) {
        if (xml.startsWith('<![CDATA[', this.pos)) {
          const end = this.find(']]>', this.pos + 9);
          return this.emitText(this.pos + 9, end, end + 3, true);
        }
        if (xml.startsWith('<!--', this.pos)) this.pos = this.find('-->', this.pos + 4) + 3;
        else this.skipDoctype();
        continue;
      }
      if (c === 63) {
        this.pos = this.find('?>', this.pos + 2) + 2;
        continue;
      }
      if (c === 47) {
        const gt = this.find('>', this.pos + 2);
        this.kind = 'close';
        this.name = localName(xml.slice(this.pos + 2, gt).trim());
        this.pos = gt + 1;
        return true;
      }
      this.openTag();
      return true;
    }
  }

  private emitText(start: number, end: number, next: number, cdata: boolean): true {
    this.kind = 'text';
    this.rawStart = start;
    this.rawEnd = end;
    this.cdata = cdata;
    this.pos = next;
    return true;
  }

  private find(what: string, from: number): number {
    const at = this.xml.indexOf(what, from);
    return at < 0 ? this.xml.length : at;
  }

  private skipDoctype(): void {
    let depth = 0;
    for (; this.pos < this.xml.length; this.pos++) {
      const c = this.xml.charCodeAt(this.pos);
      if (c === 91) depth++;
      else if (c === 93) depth--;
      else if (c === 62 && depth <= 0) break;
    }
    this.pos++;
  }

  private openTag(): void {
    const { xml } = this;
    let i = this.pos + 1;
    while (i < xml.length) {
      const c = xml.charCodeAt(i);
      if (c === 62 || c === 47 || isSpace(c)) break;
      i++;
    }
    this.kind = 'open';
    this.name = localName(xml.slice(this.pos + 1, i));
    this.rawStart = i;
    // 属性值里可以直接出现「>」，要跳过引号里的内容
    let quote = 0;
    for (; i < xml.length; i++) {
      const c = xml.charCodeAt(i);
      if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 34 || c === 39) quote = c;
      else if (c === 62) break;
    }
    this.pendingClose = xml.charCodeAt(i - 1) === 47;
    this.rawEnd = this.pendingClose ? i - 1 : i;
    this.pos = i + 1;
  }

  // 写成方法：循环里直接比较 kind，类型收窄之后 next() 改了它编译器也不知道
  opens(name?: string): boolean {
    return this.kind === 'open' && (name === undefined || this.name === name);
  }

  closes(name: string): boolean {
    return this.kind === 'close' && this.name === name;
  }

  /** 当前文字。按 XML 的规定把 \r\n 归一成 \n */
  text(): string {
    const raw = this.xml.slice(this.rawStart, this.rawEnd);
    const text = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw;
    return this.cdata ? text : decodeXml(text);
  }

  /** 当前开始标签的属性。用到时才解析：大表里多数标签不需要 */
  attrs(): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    const { xml, rawEnd: end } = this;
    let i = this.rawStart;
    while (i < end) {
      while (i < end && isSpace(xml.charCodeAt(i))) i++;
      const nameStart = i;
      while (i < end && xml.charCodeAt(i) !== 61 && !isSpace(xml.charCodeAt(i))) i++;
      const name = xml.slice(nameStart, i);
      while (i < end && isSpace(xml.charCodeAt(i))) i++;
      if (xml.charCodeAt(i) !== 61) {
        if (i === nameStart) i++;
        continue;
      }
      i++;
      while (i < end && isSpace(xml.charCodeAt(i))) i++;
      const quote = xml.charCodeAt(i);
      if (quote !== 34 && quote !== 39) continue;
      const close = xml.indexOf(quote === 34 ? '"' : "'", i + 1);
      if (close < 0) break;
      // 命名空间声明没有用，而且 xmlns:r 的本地名会和单元格的 r 撞上
      if (!name.startsWith('xmlns')) out[localName(name)] = decodeXml(xml.slice(i + 1, close));
      i = close + 1;
    }
    return out;
  }
}

export interface XmlNode {
  name: string;
  attrs: Record<string, string | undefined>;
  children: Array<XmlNode | string>;
}

/** 更深的内容丢掉：处理树的代码是递归的，正常的文档到不了这个深度 */
const MAX_DEPTH = 300;

/** 从扫描器当前的 open 开始，把这个元素建成树；返回时扫描器停在它的 close 上 */
export function readElement(sc: XmlScanner): XmlNode {
  const root: XmlNode = { name: sc.name, attrs: sc.attrs(), children: [] };
  const stack = [root];
  while (stack.length && sc.next()) {
    const top = stack[stack.length - 1]!;
    if (sc.kind === 'text') {
      top.children.push(sc.text());
    } else if (sc.kind === 'open') {
      const node: XmlNode = { name: sc.name, attrs: sc.attrs(), children: [] };
      if (stack.length < MAX_DEPTH) top.children.push(node);
      stack.push(node);
    } else {
      // 对不上的结束标签：能在外层找到就退到那一层，找不到就忽略
      let i = stack.length - 1;
      while (i >= 0 && stack[i]!.name !== sc.name) i--;
      if (i >= 0) stack.length = i;
    }
  }
  return root;
}

export function parseXml(xml: string): XmlNode | null {
  const sc = new XmlScanner(xml);
  while (sc.next()) if (sc.kind === 'open') return readElement(sc);
  return null;
}

export const elements = (node: XmlNode | undefined | null): XmlNode[] =>
  node ? node.children.filter((c): c is XmlNode => typeof c !== 'string') : [];

export const child = (node: XmlNode | undefined | null, name: string): XmlNode | undefined =>
  node?.children.find((c): c is XmlNode => typeof c !== 'string' && c.name === name);

export const textOf = (node: XmlNode): string => node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
