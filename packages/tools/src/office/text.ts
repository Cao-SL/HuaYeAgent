/** 中西文混排的判断，以及两种输出（docx、HTML）共用的链接检查 */

const CJK = /[\u1100-\u11ff\u2e80-\u30ff\u3130-\u318f\u31c0-\ua4cf\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\ud840-\ud87f]/;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;

/** 含中日韩的字、假名、全角标点 */
export const isCjk = (char: string): boolean => CJK.test(char);

/** 中文换行处不该有空格；韩文的词之间本来就有空格，要留着 */
export function joinsWithoutSpace(before: string, after: string): boolean {
  if (HANGUL.test(before) || HANGUL.test(after)) return false;
  // 弯引号、省略号、破折号中西文共用，只有另一边是中文时才当中文标点
  const shared = /[\u2014\u2018-\u201d\u2026]/;
  return isCjk(before) ? isCjk(after) || shared.test(after) : isCjk(after) && shared.test(before);
}

/** 显示宽度：中文按两个字符算。用来估列宽 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += isCjk(char) ? 2 : 1;
  return width;
}

/** 超过这个长度的链接 Office 打不开 */
const MAX_URL = 2000;

/**
 * 可以放进文档的链接：只允许 http / https / mailto，并规范成合法的 URI。
 * docx 里只要有一个不合法的地址，Word 就会说整个文件已损坏，所以不合格的一律返回 null、只写文字。
 */
export function safeUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return null;
  // 方括号只能出现在 IPv6 的主机名里，为它放行不值得
  if (url.host.startsWith('[')) return null;
  // URL 会留下一些 RFC 3986 不允许的字符（竖线、方括号、单独的百分号、第二个 #）
  const hash = url.href.indexOf('#');
  const clean = (s: string): string =>
    s.replace(/%(?![0-9a-f]{2})/gi, '%25').replace(/[^\w\-.~:/?@!$&'()*+,;=%]/g, (c) => encodeURIComponent(c));
  const out = hash < 0 ? clean(url.href) : `${clean(url.href.slice(0, hash))}#${clean(url.href.slice(hash + 1))}`;
  return out.length <= MAX_URL ? out : null;
}
