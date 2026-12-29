import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { defaultSensitivePaths, isWithin, realpathNearest } from '@huaye/sandbox';
import { EXTRA_DIRS_MAX } from '../shared/api';
import type { MainLanguage } from './i18n';

/**
 * 会话的「额外文件夹」：主文件夹之外，AI 也可以读写、执行命令的目录。
 * 加进来就等于放宽权限范围，所以检查集中在这里，添加时和每轮运行前都要过一遍。
 */
export type ExtraDirIssue =
  | 'noFolder'
  | 'notAbsolute'
  | 'notFound'
  | 'root'
  | 'home'
  | 'sensitive'
  | 'insideMain'
  | 'containsMain'
  | 'duplicate'
  | 'overlap'
  | 'tooMany';

const MESSAGES: Record<MainLanguage, Record<ExtraDirIssue, string>> = {
  'zh-CN': {
    noFolder: '这个会话没有主文件夹，不能添加额外的文件夹',
    notAbsolute: '需要完整的文件夹路径：{dir}',
    notFound: '找不到这个文件夹：{dir}',
    root: '不能添加整个磁盘，请选择其中的一个文件夹',
    home: '不能添加用户主目录或它的上级，请选择其中的一个文件夹',
    sensitive: '这个文件夹存放密钥或账号信息，不能添加',
    insideMain: '这个文件夹已经在主文件夹里，不用再添加',
    containsMain: '这个文件夹包含主文件夹，加进来会让 AI 能改动的范围过大',
    duplicate: '这个文件夹已经添加过了',
    overlap: '这个文件夹和已添加的文件夹互相包含：{other}',
    tooMany: '最多添加 {max} 个文件夹',
  },
  'en-US': {
    noFolder: 'This chat has no main folder, so extra folders can’t be added',
    notAbsolute: 'A full folder path is needed: {dir}',
    notFound: 'This folder can’t be found: {dir}',
    root: 'An entire drive can’t be added — choose a folder inside it',
    home: 'Your home folder and anything above it can’t be added — choose a folder inside it',
    sensitive: 'This folder holds keys or account data and can’t be added',
    insideMain: 'This folder is already inside the main folder',
    containsMain: 'This folder contains the main folder; adding it would let the AI change too much',
    duplicate: 'This folder has already been added',
    overlap: 'This folder overlaps one that’s already added: {other}',
    tooMany: 'You can add up to {max} folders',
  },
};

export class ExtraDirError extends Error {
  constructor(
    readonly issue: ExtraDirIssue,
    private readonly params: { dir: string; other?: string },
  ) {
    super();
    this.message = this.text('zh-CN');
  }

  text(lang: MainLanguage): string {
    const values: Record<string, string | number> = { max: EXTRA_DIRS_MAX, ...this.params };
    return MESSAGES[lang][this.issue].replace(/\{(\w+)\}/g, (m, k: string) => String(values[k] ?? m));
  }
}

/** 统一写法：去掉 `..` 和尾部分隔符，Windows 盘符大写。同一个文件夹只会存成一种样子 */
export function normalizeDir(dir: string): string {
  const abs = path.resolve(dir);
  return /^[a-z]:/.test(abs) && process.platform === 'win32' ? abs[0]!.toUpperCase() + abs.slice(1) : abs;
}

export interface ExtraDirContext {
  main: string;
  /** 已经添加的 */
  others: readonly string[];
  home: string;
}

/** 只看路径之间的关系，不访问磁盘；路径都要先规范化 */
export function checkExtraDir(dir: string, c: ExtraDirContext): { issue: ExtraDirIssue; other?: string } | null {
  if (path.parse(dir).root === dir) return { issue: 'root' };
  if (isWithin(c.home, dir)) return { issue: 'home' };
  if (defaultSensitivePaths(c.home).some((s) => isWithin(dir, s))) return { issue: 'sensitive' };
  if (isWithin(dir, c.main)) return { issue: 'insideMain' };
  if (isWithin(c.main, dir)) return { issue: 'containsMain' };
  for (const other of c.others) {
    const inside = isWithin(dir, other);
    const contains = isWithin(other, dir);
    if (inside && contains) return { issue: 'duplicate' };
    if (inside || contains) return { issue: 'overlap', other };
  }
  return c.others.length >= EXTRA_DIRS_MAX ? { issue: 'tooMany' } : null;
}

/** 检查一个要添加的文件夹，返回规范化后的路径；不合规抛 ExtraDirError */
export async function resolveExtraDir(input: string, main: string, others: readonly string[], home = homedir()): Promise<string> {
  if (!path.isAbsolute(input)) throw new ExtraDirError('notAbsolute', { dir: input });
  const dir = normalizeDir(input);
  const st = await stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new ExtraDirError('notFound', { dir });
  const literal: ExtraDirContext = { main: normalizeDir(main), others: others.map(normalizeDir), home: normalizeDir(home) };
  // 再按真实位置查一遍：指向主目录、磁盘根的链接（junction）字面上看不出来
  const real: ExtraDirContext = {
    main: await realpathNearest(literal.main),
    others: await Promise.all(literal.others.map((d) => realpathNearest(d))),
    home: await realpathNearest(literal.home),
  };
  const bad = checkExtraDir(dir, literal) ?? checkExtraDir(await realpathNearest(dir), real);
  if (bad) throw new ExtraDirError(bad.issue, { dir, other: bad.other });
  return dir;
}

/** 逐个检查一组文件夹；任何一个不合规就整体失败 */
export async function resolveExtraDirs(inputs: readonly string[], main: string | undefined, home?: string): Promise<string[]> {
  const out: string[] = [];
  for (const input of inputs) {
    if (!main) throw new ExtraDirError('noFolder', { dir: input });
    out.push(await resolveExtraDir(input, main, out, home));
  }
  return out;
}

/**
 * 本轮真正生效的额外文件夹。添加之后文件夹可能被删掉、换成链接，会话也可能换了主文件夹，
 * 不再合规的跳过而不是报错：不该因为一个附加目录让整个会话无法继续。
 */
export async function usableExtraDirs(main: string, dirs: readonly string[] | undefined, home?: string): Promise<string[]> {
  const out: string[] = [];
  for (const d of dirs ?? []) {
    try {
      out.push(await resolveExtraDir(d, main, out, home));
    } catch (e) {
      console.warn('[extra-dirs] 跳过：', d, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
