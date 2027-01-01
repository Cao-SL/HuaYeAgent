import { isAbsolute, posix } from 'node:path';
import { z } from 'zod';
import { defineTool, textResult } from '@huaye/agent-core';
import { newId, summaryOf, type ReviewFinding } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { relInProject } from '../files';
import type { HostTool, HostToolFactory } from './index';

const MAX_FINDINGS = 50;

const Finding = z.object({
  file: z.string().trim().min(1).max(500).describe('文件路径，相对项目根目录，用 / 分隔'),
  line: z.number().int().min(1).optional().describe('问题所在的行号，按文件当前内容；与具体某一行无关时不填'),
  severity: z.enum(['high', 'medium', 'low']).describe('high：会出错、丢数据或有安全问题；medium：特定情况下会出错；low：影响较小'),
  title: z.string().trim().min(1).max(200).describe('一句话说清问题'),
  detail: z.string().trim().min(1).max(4000).describe('为什么是问题、什么情况下会发生、建议怎么改'),
});

export const ReviewInput = z.object({
  summary: z.string().trim().max(1000).optional().describe('总体结论，一两句话'),
  findings: z.array(Finding).max(MAX_FINDINGS).describe(`发现的问题，按严重程度从高到低排，最多 ${MAX_FINDINGS} 个；没有问题时传空数组`),
});

/** 界面按相对路径打开文件，模型有时会给绝对路径 */
async function projectPath(file: string, root: string, remote: boolean): Promise<string> {
  if (remote) {
    // 远程的路径不能交给本机的路径函数，也没法在本机解析真实路径，只按写法算
    const rel = posix.isAbsolute(file) ? posix.relative(root, posix.normalize(file)) : '';
    return (rel && !rel.startsWith('..') ? rel : file).replace(/^\.\//, '');
  }
  const rel = isAbsolute(file) ? await relInProject(root, file) : null;
  return (rel || file).replace(/\\/g, '/').replace(/^\.\//, '');
}

/** 代码审查：把问题列成卡片，修不修由用户逐条决定 */
export const reviewTools: HostToolFactory = ({ projectRoot, remote }) =>
  projectRoot
    ? [
        defineTool<z.infer<typeof ReviewInput>, ToolServices>({
          name: 'report_review',
          title: '报告审查结果',
          description:
            '把代码审查发现的问题展示给用户，用户会逐条决定修复还是忽略。只在用户要求审查代码时使用。' +
            '调用前先自己读过差异和相关代码，只报告确有把握的问题。一次审查只调用一次，把全部问题放在一起；没有发现问题也要调用，findings 传空数组。' +
            '调用之后不要在回复里把问题重复写一遍，也不要自己动手修复，等用户决定。',
          inputSchema: ReviewInput,
          kind: 'meta',
          readOnly: true,
          describe: (i) => ({ tool: 'report_review', kind: 'meta', ...summaryOf('action.reportReview', { count: i.findings.length }) }),
          async execute(i) {
            const findings: ReviewFinding[] = await Promise.all(
              i.findings.map(async (f) => ({ ...f, id: newId('rvw'), file: await projectPath(f.file, projectRoot, !!remote) })),
            );
            const text = findings.length ? `已向用户展示 ${findings.length} 个问题，等待用户决定处理哪些。` : '已告诉用户没有发现问题。';
            return { ...textResult(text), display: [{ type: 'review', ...(i.summary ? { summary: i.summary } : {}), findings }] };
          },
        }) as HostTool,
      ]
    : [];
