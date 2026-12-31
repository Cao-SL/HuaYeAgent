import type { ReviewFinding } from '@huaye/shared';
import type { ChangeSummary } from '../../../shared/api';

/**
 * 审查相关的消息文本。这些话是给模型看的，固定用中文，不跟随界面语言。
 */

export interface ReviewComment {
  id: string;
  /** 相对项目根，/ 分隔 */
  file: string;
  /** 评论的是新内容还是旧内容（删除、修改前的行） */
  side: 'original' | 'modified';
  /** 从 1 开始，指 side 那一侧的行号 */
  line: number;
  lineText: string;
  text: string;
}

/** 被评论的代码里可能也有 ```，围栏要比它长 */
function codeBlock(code: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
}

/** 把逐行评论合成一条消息：按文件分组（保持首次评论的先后），文件内按行号排 */
export function buildCommentsMessage(comments: readonly ReviewComment[]): string {
  const byFile = new Map<string, ReviewComment[]>();
  for (const c of comments) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
  const sections = [...byFile].map(([file, list]) => {
    const items = [...list]
      .sort((a, b) => a.line - b.line)
      .map((c) => {
        const where = `${file}:${c.line}${c.side === 'original' ? '（删除的行，行号按修改前的文件）' : ''}`;
        return [where, codeBlock(c.lineText), `评论：${c.text}`].join('\n');
      });
    return [`## ${file}`, ...items].join('\n\n');
  });
  return ['请根据下面的评论修改代码。', ...sections].join('\n\n');
}

const at = (f: Pick<ReviewFinding, 'file' | 'line'>): string => (f.line ? `${f.file}:${f.line}` : f.file);

/** 修复审查卡片里的一个或多个问题 */
export function buildFixMessage(findings: readonly ReviewFinding[]): string {
  const [first] = findings;
  if (first && findings.length === 1) {
    return [`请修复代码审查发现的这个问题：${first.title}`, `位置：${at(first)}`, first.detail].join('\n\n');
  }
  const items = findings.map((f, i) => [`${i + 1}. ${f.title}`, `位置：${at(f)}`, f.detail].join('\n'));
  return [`请修复代码审查发现的以下 ${findings.length} 个问题。`, ...items].join('\n\n');
}

export type ReviewTarget = { kind: 'session'; summary: ChangeSummary } | { kind: 'git' };

/** 文件太多时只列一部分，其余让模型自己去看 */
const MAX_LISTED_FILES = 50;
const STATUS = { added: '新建', modified: '修改', deleted: '删除' } as const;

export function buildReviewPrompt(target: ReviewTarget): string {
  let scope: string;
  if (target.kind === 'session') {
    const { files, added, removed } = target.summary;
    const list = files.slice(0, MAX_LISTED_FILES).map((f) => `- ${f.relPath}（${STATUS[f.status]}，+${f.added} −${f.removed}）`);
    if (files.length > MAX_LISTED_FILES) list.push(`- 另有 ${files.length - MAX_LISTED_FILES} 个文件`);
    scope = [
      `请审查本会话里改动过的代码，共 ${files.length} 个文件，+${added} −${removed}：`,
      list.join('\n'),
      '只审查本会话的改动。项目是 Git 仓库时可以用 git diff 查看具体差异，但其中可能混有本会话之外的改动，不要算进来。',
    ].join('\n\n');
  } else {
    scope = '请审查这个 Git 仓库里还没有提交的改动，包括已暂存、未暂存和未跟踪的文件。先用 git status 和 git diff HEAD 查看。';
  }
  return [
    scope,
    '先读差异，再读相关的代码，弄清楚改动的意图和影响。重点找会出错的地方：逻辑错误、遗漏的边界情况、破坏原有行为、安全问题、资源泄漏。只报告确有把握的问题，不要报告纯粹的风格偏好。',
    '审查完后调用 report_review 工具给出结果；没有发现问题时也要调用，问题列表留空。这次只审查，不要修改任何文件。',
  ].join('\n\n');
}
