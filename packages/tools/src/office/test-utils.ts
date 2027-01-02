/** 只给测试用：现场拼出 docx / xlsx，以及检查生成的 XML */
import JSZip from 'jszip';

export async function zipOf(parts: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export async function unzip(bytes: Uint8Array): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(bytes);
  const out: Record<string, string> = {};
  for (const [path, file] of Object.entries(zip.files)) out[path] = await file.async('string');
  return out;
}

/** 良构检查，故意不用被测的扫描器：标签配对、属性有引号且不重名、没有裸的 & 和控制字符 */
export function assertWellFormed(xml: string): void {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body)) throw new Error('有控制字符');
  const stack: string[] = [];
  let roots = 0;
  const token = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  for (const m of body.matchAll(token)) {
    const [all, close, name, attrs, self, text, stray] = m;
    if (stray) throw new Error(`坏的标签：${body.slice(m.index, m.index + 80)}`);
    for (const s of [text, attrs]) {
      if (s && /&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(s)) throw new Error(`没有转义的 &：${s}`);
    }
    if (text !== undefined) {
      if (!stack.length && text.trim()) throw new Error('根元素外面有文字');
    } else if (close) {
      if (stack.pop() !== name) throw new Error(`标签不配对：${all}`);
    } else {
      const names = [...(attrs ?? '').matchAll(/([\w:.-]+)=/g)].map((a) => a[1]);
      if (new Set(names).size !== names.length) throw new Error(`属性重名：${all}`);
      if (!stack.length) roots++;
      if (!self) stack.push(name!);
    }
  }
  if (stack.length || roots !== 1) throw new Error('标签没有关闭，或者不止一个根元素');
}

/** 每个 <parent> 的直接子元素都要按 order 的先后出现；order 里没有的元素也算错 */
export function assertChildOrder(xml: string, parent: string, order: readonly string[]): number {
  let seen = 0;
  const stack: Array<{ name: string; children: string[] }> = [];
  for (const m of xml.matchAll(/<(\/?)([\w:.-]+)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (!close) {
      stack[stack.length - 1]?.children.push(name!);
      if (!self) {
        stack.push({ name: name!, children: [] });
        continue;
      }
      continue;
    }
    const done = stack.pop()!;
    if (done.name !== parent) continue;
    seen++;
    const at = done.children.map((c) => order.indexOf(c));
    if (at.some((n, i) => n < 0 || (i > 0 && n < at[i - 1]!))) throw new Error(`<${parent}> 里的顺序不对：${done.children.join(' ')}`);
  }
  return seen;
}
