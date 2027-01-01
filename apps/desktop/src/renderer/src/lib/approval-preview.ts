import type { ToolCallBlock } from '@huaye/shared';
import { asInput, callLineChange, diffLines, documentSource, editSegments, str, toolId, toolPath, type LineChange } from './tool-call';

/** 写文件前磁盘上的内容：文件不存在，或读不到（在项目外、二进制、太大） */
export type ExistingFile = { kind: 'text'; content: string } | { kind: 'missing' } | { kind: 'unknown' };

export type ApprovalPreview =
  | { kind: 'diff'; segments: Array<{ before: string; after: string }>; path: string; lines: LineChange | null }
  | { kind: 'code'; code: string; lang: string; lines: LineChange | null };

/** 写文件要先看磁盘上有没有旧内容；其他调用只看参数就够 */
export function writeTarget(call: ToolCallBlock | undefined): string | null {
  return call && toolId(call.name) === 'write_file' ? toolPath(asInput(call.input)) || null : null;
}

/** 批准前要给用户看的改动；没有可看的返回 null，由卡片退回只显示路径 */
export function approvalPreview(call: ToolCallBlock | undefined, existing: ExistingFile): ApprovalPreview | null {
  if (!call) return null;
  const input = asInput(call.input);
  const path = toolPath(input);
  switch (toolId(call.name)) {
    case 'edit_file':
    case 'multi_edit': {
      const segments = editSegments(call);
      return segments.length ? { kind: 'diff', segments, path, lines: callLineChange(call) } : null;
    }
    case 'write_file': {
      if (typeof input.content !== 'string') return null;
      const { content } = input;
      if (existing.kind === 'text' && existing.content !== content)
        return { kind: 'diff', segments: [{ before: existing.content, after: content }], path, lines: diffLines(existing.content, content) };
      const lang = /\.([^./\\]+)$/.exec(path)?.[1] ?? '';
      // 不知道原来有没有内容时，全算成新增会误导
      return { kind: 'code', code: content, lang, lines: existing.kind === 'missing' ? callLineChange(call) : null };
    }
    case 'write_document': {
      const source = documentSource(input);
      // 生成的是二进制文件，没有「增删了几行」可说
      return source && { kind: 'code', ...source, lines: null };
    }
    case 'apply_patch': {
      const patch = str(input.patch);
      return patch ? { kind: 'code', code: patch, lang: 'diff', lines: callLineChange(call) } : null;
    }
    // 发给另一个会话的话会让那边的 AI 照着做，批准前要能看到全文
    case 'session_send': {
      const message = str(input.message);
      return message ? { kind: 'code', code: message, lang: '', lines: null } : null;
    }
    default:
      return null;
  }
}

/**
 * 标题里已经写了路径，解析后就是项目里的那个文件时不再重复列出。
 * 解析结果不同（跳到上级目录、符号链接指向别处）或没有项目时，必须让用户看到真实位置。
 */
export function sameFile(shown: string, resolved: string, projectRoot: string | undefined): boolean {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '').toLowerCase();
  if (!shown) return false;
  return norm(shown) === norm(resolved) || (projectRoot !== undefined && `${norm(projectRoot)}/${norm(shown)}` === norm(resolved));
}

/**
 * 标题里项目内文件的绝对路径改成相对路径：CLI 引擎总是给绝对路径，整条照搬会把文件名挤到看不见。
 * 只去掉项目目录这个前缀；后面带「..」的不动，那种路径实际指向项目外面，必须原样给人看。
 */
export function shortenProjectPaths(title: string, projectRoot: string | undefined): string {
  const root = projectRoot?.replace(/[\\/]+$/, '');
  if (!root) return title;
  const flat = (p: string): string => p.replace(/\\/g, '/').toLowerCase();
  const at = flat(title).indexOf(`${flat(root)}/`);
  if (at < 0) return title;
  const rest = title.slice(at + root.length + 1);
  if (!rest || /(^|[\\/])\.\.([\\/]|$)/.test(rest)) return title;
  return title.slice(0, at) + rest;
}
