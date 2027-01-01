/** docx / xlsx 都是 zip 包：打开、按路径取部件、解析部件之间的关系，以及反过来打包 */
import JSZip from 'jszip';
import { DocumentError } from './errors';
import { XmlScanner } from './xml';

export interface PackageLimits {
  /** 单个部件解压后的上限 */
  part: number;
  /** 全部条目声明的解压后大小之和的上限 */
  total: number;
}

const MB = 1024 * 1024;
// 部件要整个解码成字符串再扫描，在内存里是两倍大小：上限定得再高，内存小的机器会先撑不住
const DEFAULT_LIMITS: PackageLimits = { part: 100 * MB, total: 600 * MB };

export interface Relationship {
  type: string;
  /** 内部部件是包内的完整路径；外部的（超链接）是原样的地址 */
  target: string;
  external: boolean;
}

const normalizePath = (path: string): string => path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

/** 关系里的地址是相对于所在部件的目录的，以 / 开头的则从包的根算起 */
function resolveTarget(partPath: string, target: string): string {
  if (/^[\\/]/.test(target)) return target.replace(/^[\\/]+/, '');
  const out = partPath.split('/').slice(0, -1);
  for (const seg of target.split(/[\\/]/)) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
}

/** jszip 没有在类型里公开声明的大小；读不到时当 0，由解压时的实际计数兜底 */
function declaredSize(file: JSZip.JSZipObject): number {
  const size = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === 'number' && size > 0 ? size : 0;
}

export class OfficePackage {
  private readonly files = new Map<string, JSZip.JSZipObject>();

  constructor(
    zip: JSZip,
    /** 「Word」或「Excel」，用在错误信息里 */
    readonly label: string,
    private readonly limits: PackageLimits,
  ) {
    let total = 0;
    zip.forEach((path, file) => {
      if (file.dir) return;
      total += declaredSize(file);
      // 有的软件写出来的路径大小写和关系里写的不一致，用的是反斜杠的也有
      this.files.set(normalizePath(path), file);
    });
    if (total > limits.total) throw this.tooLarge();
  }

  private tooLarge(): DocumentError {
    return new DocumentError(`这个 ${this.label} 文件解压后太大，无法读取`);
  }

  has(path: string): boolean {
    return this.files.has(normalizePath(path));
  }

  /** 取一个文字部件；没有时返回 null */
  async text(path: string): Promise<string | null> {
    const file = this.files.get(normalizePath(path));
    if (!file) return null;
    if (declaredSize(file) > this.limits.part) throw this.tooLarge();
    // 声明的大小可以造假，所以边解压边数，超了就停，不等它全部展开
    const chunks: Buffer[] = [];
    let size = 0;
    await new Promise<void>((resolve, reject) => {
      const stream = file.nodeStream('nodebuffer');
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.limits.part) {
          stream.pause();
          chunks.length = 0;
          reject(this.tooLarge());
        } else chunks.push(chunk);
      });
      stream.on('error', () => reject(new DocumentError(`这个 ${this.label} 文件已损坏，无法读取`)));
      stream.on('end', () => resolve());
    });
    const bytes = Buffer.concat(chunks);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    return new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
  }

  /** 某个部件的关系表；partPath 为空串时是整个包的关系 */
  async rels(partPath: string): Promise<Map<string, Relationship>> {
    const slash = partPath.lastIndexOf('/') + 1;
    const xml = await this.text(`${partPath.slice(0, slash)}_rels/${partPath.slice(slash)}.rels`);
    const out = new Map<string, Relationship>();
    if (!xml) return out;
    const sc = new XmlScanner(xml);
    while (sc.next()) {
      if (sc.kind !== 'open' || sc.name !== 'Relationship') continue;
      const { Id, Type, Target, TargetMode } = sc.attrs();
      if (!Id || !Target) continue;
      const external = TargetMode?.toLowerCase() === 'external';
      out.set(Id, { type: Type ?? '', target: external ? Target : resolveTarget(partPath, Target), external });
    }
    return out;
  }

  /** 找主文档：包的关系 → 内容类型 → 默认路径 */
  async mainPart(contentType: RegExp, fallback: string): Promise<string | null> {
    for (const rel of (await this.rels('')).values()) {
      if (rel.type.endsWith('/officeDocument') && this.has(rel.target)) return rel.target;
    }
    const sc = new XmlScanner((await this.text('[Content_Types].xml')) ?? '');
    while (sc.next()) {
      if (sc.kind !== 'open' || sc.name !== 'Override') continue;
      const { PartName, ContentType } = sc.attrs();
      if (PartName && ContentType && contentType.test(ContentType) && this.has(PartName)) return PartName.replace(/^\/+/, '');
    }
    return this.has(fallback) ? fallback : null;
  }
}

/** 按类型取关系指向的部件（只看类型的最后一段：严格模式和过渡模式的前缀不同） */
export function relTarget(rels: Map<string, Relationship>, type: string): string | null {
  for (const rel of rels.values()) if (!rel.external && rel.type.endsWith(`/${type}`)) return rel.target;
  return null;
}

const OLE_HEAD = [0xd0, 0xcf, 0x11, 0xe0];

export async function openPackage(
  bytes: Uint8Array,
  label: 'Word' | 'Excel',
  limits: PackageLimits = DEFAULT_LIMITS,
): Promise<OfficePackage> {
  // Office 加密的新格式文件和老的二进制格式都是 OLE 复合文档，从外面分不清是哪一种
  if (OLE_HEAD.every((b, i) => bytes[i] === b)) {
    throw new DocumentError('文件加了密，或者是老格式（.doc / .xls），请取消密码或另存为 .docx / .xlsx 后再试');
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (e) {
    if (e instanceof Error && /encrypted/i.test(e.message)) throw new DocumentError('文件加了密，无法读取');
    throw new DocumentError(`不是有效的 ${label} 文件`);
  }
  return new OfficePackage(zip, label, limits);
}

/** 打包。[Content_Types].xml 要放在第一个：有的软件靠它识别文件类型 */
export async function packParts(parts: ReadonlyArray<readonly [path: string, xml: string]>): Promise<Uint8Array> {
  const zip = new JSZip();
  // 不写目录条目：OOXML 的包里只应该有部件
  for (const [path, xml] of parts) zip.file(path, xml, { createFolders: false });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
