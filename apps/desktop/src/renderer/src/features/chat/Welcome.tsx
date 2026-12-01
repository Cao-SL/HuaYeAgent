import type { ReactElement } from 'react';
import { Code2, FolderOpen, ImagePlus, Lightbulb, Presentation, Video } from 'lucide-react';
import { cn } from '@huaye/ui';
import { useCurrentProject } from '../../stores/app';
import { openProjectFolder } from '../sidebar/Sidebar';

interface Suggestion {
  icon: typeof Code2;
  title: string;
  hint: string;
  prompt: string;
  tone: string;
}

const GENERAL: Suggestion[] = [
  { icon: Presentation, title: '做一份演示文稿', hint: '自动排版，可导出 PPTX', prompt: '帮我制作一份关于「」的演示文稿，大约 8 页', tone: 'text-accent bg-accent-soft' },
  { icon: ImagePlus, title: '生成一张图片', hint: '描述画面，AI 来绘制', prompt: '生成一张图片：', tone: 'text-success bg-success-soft' },
  { icon: Video, title: '生成一段视频', hint: '几秒的短视频片段', prompt: '生成一段视频：', tone: 'text-warning bg-warning-soft' },
  { icon: Lightbulb, title: '解释一个概念', hint: '公式、图表都能渲染', prompt: '用通俗的语言解释「」，必要时配公式和图示', tone: 'text-secondary bg-muted' },
];

const PROJECT: Suggestion[] = [
  { icon: Code2, title: '梳理这个项目', hint: '结构、技术栈、入口', prompt: '阅读这个项目，概括它的结构、技术栈和关键入口文件', tone: 'text-accent bg-accent-soft' },
  { icon: Lightbulb, title: '找出潜在问题', hint: 'Bug、性能、安全', prompt: '检查这个项目中潜在的 bug、性能和安全问题，列出最值得修的几处', tone: 'text-warning bg-warning-soft' },
  { icon: Code2, title: '补充测试', hint: '为核心逻辑写单元测试', prompt: '为这个项目最核心的模块补充单元测试并运行', tone: 'text-success bg-success-soft' },
  { icon: Presentation, title: '把项目讲成 PPT', hint: '给团队做技术分享', prompt: '根据这个项目的代码，做一份 6 页左右的技术分享演示文稿', tone: 'text-secondary bg-muted' },
];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export function Welcome({ onPick, composer }: { onPick(prompt: string): void; composer: ReactElement }): ReactElement {
  const project = useCurrentProject();
  const items = project ? PROJECT : GENERAL;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-[12vh]">
      <div className="w-full max-w-[720px]">
        <h1 className="msg-in mb-1 text-center text-2xl font-semibold tracking-tight text-primary">{greeting()}，想做点什么？</h1>
        <p className="msg-in mb-7 text-center text-sm text-tertiary">
          {project ? (
            <>
              正在 <span className="font-medium text-secondary">{project.name}</span> 中工作，AI 可以读写文件、执行命令
            </>
          ) : (
            '对话、写代码、生成图片视频和演示文稿，都从这里开始'
          )}
        </p>
        {composer}
        <div className="mt-4 grid grid-cols-2 gap-2">
          {items.map((s) => (
            <button
              key={s.title}
              type="button"
              onClick={() => onPick(s.prompt)}
              className="msg-in group flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-[background-color,border-color,transform] duration-fast hover:border-border-strong hover:bg-subtle active:scale-[0.99]"
            >
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', s.tone)}>
                <s.icon className="size-4" strokeWidth={1.75} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-primary">{s.title}</span>
                <span className="block truncate text-xs text-tertiary">{s.hint}</span>
              </span>
            </button>
          ))}
        </div>
        {!project && (
          <button
            type="button"
            onClick={() => void openProjectFolder()}
            className="mx-auto mt-5 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
          >
            <FolderOpen className="size-3.5" strokeWidth={1.75} />
            打开文件夹，开始编程任务
          </button>
        )}
      </div>
    </div>
  );
}
