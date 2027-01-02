import {
  Bot,
  Copy,
  FileText,
  FolderOpen,
  Inbox,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Trash,
} from 'lucide-react';
import type { ChartSpec } from '@huaye/shared';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge } from '../components/badge';
import { ToggleChip } from '../components/toggle-chip';
import { Button } from '../components/button';
import { Chart } from '../components/chart';
import { CodeEditor } from '../components/code-editor';
import { CommandPalette, type CommandActionGroup } from '../components/command-palette';
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '../components/context-menu';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '../components/dialog';
import { DiffView, type DiffComment } from '../components/diff-view';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../components/dropdown-menu';
import { EmptyState } from '../components/empty-state';
import { GroupedList, GroupedRow } from '../components/grouped-list';
import { IconButton } from '../components/icon-button';
import { ZoomableImage } from '../components/image-lightbox';
import { Input } from '../components/input';
import { Kbd } from '../components/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '../components/popover';
import { ScrollArea } from '../components/scroll-area';
import { SegmentedControl } from '../components/segmented-control';
import { Select } from '../components/select';
import { Skeleton } from '../components/skeleton';
import { Spinner } from '../components/spinner';
import { Progress, ProgressRing } from '../components/progress';
import { Switch } from '../components/switch';
import { Checkbox } from '../components/checkbox';
import { ChoiceItem } from '../components/choice-item';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/tabs';
import { Textarea } from '../components/textarea';
import { Toaster, toast, toastUndo } from '../components/toast';
import { Tooltip, TooltipProvider } from '../components/tooltip';
import { cn } from '../lib/cn';
import { useResolvedTheme } from '../lib/use-theme';
import { Markdown } from '../markdown/markdown';

type ThemeMode = 'light' | 'dark' | 'system';
const ACCENTS = ['indigo', 'blue', 'teal', 'green', 'orange', 'rose'] as const;
type Accent = (typeof ACCENTS)[number];

const SAMPLE_MARKDOWN = `# HuaYe Agent 渲染示例

这是一段**对话正文**，字号 15px、行高 1.7。支持 *斜体*、~~删除线~~、\`行内代码\`，以及[外部链接](https://example.com)。

## 列表与任务

- 多模型对话：Claude、GPT、Gemini
- 编程 Agent
  - 读写文件、执行命令
  - 权限与沙箱
1. 第一步：粘贴 API Key
2. 第二步：选择模型

- [x] 设计 token
- [ ] 组件预览页 **验收**

> 可撤销优于确认：删除会话后底部出现「已删除 · 撤销」。

## 表格

| 能力 | 状态 | 说明 |
| --- | :---: | --- |
| Markdown | ✅ | GFM、任务列表、表格横向滚动 |
| 数学公式 | ✅ | KaTeX 行内与块级 |
| Mermaid | ✅ | 懒加载，跟随主题 |
| 一个非常非常长的单元格用于测试横向滚动是否正常工作 | ⏳ | 当表格超出容器宽度时应当可以左右滚动而不是撑破布局 |

## 代码

\`\`\`typescript
interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export async function send(messages: Message[]): Promise<string> {
  const res = await fetch('/api/chat', { method: 'POST', body: JSON.stringify(messages) });
  return res.text();
}
\`\`\`

## 公式

质能方程 $E = mc^2$，以及高斯积分：

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

## 图表

\`\`\`mermaid
flowchart LR
  A[用户输入] --> B{需要工具?}
  B -- 是 --> C[执行工具]
  C --> D[模型继续]
  B -- 否 --> D
  D --> E[流式输出]
\`\`\`

## HTML 预览

\`\`\`html
<div style="font-family: system-ui; padding: 24px; text-align: center">
  <h2>Hello Artifacts</h2>
  <button onclick="this.textContent = '已点击 ✓'">点我</button>
</div>
\`\`\`

---

脚注般的结尾段落。`;

const DIFF_ORIGINAL = `function greet(name) {
  console.log("Hello " + name);
}

greet("world");
`;
const DIFF_MODIFIED = `function greet(name: string): void {
  console.log(\`Hello, \${name}!\`);
}

greet("HuaYe");
`;

const MONTHS = ['1 月', '2 月', '3 月', '4 月', '5 月', '6 月'];
/** 四种图各一个，加上容易画坏的几种数据 */
const CHART_SAMPLES: ChartSpec[] = [
  {
    type: 'bar',
    title: '各季度收入',
    labels: ['一季度', '二季度', '三季度', '四季度'],
    series: [
      { name: '国内', values: [12800, 15200, 14900, 18600] },
      { name: '海外', values: [6400, 7100, 9800, 11200] },
    ],
    unit: '元',
  },
  {
    type: 'line',
    title: '接口响应时间',
    labels: MONTHS,
    series: [
      { name: '登录', values: [320, 302, 280, 265, 240, 228] },
      { name: '搜索', values: [410, 430, 398, 372, 360, 341] },
      { name: '下单', values: [505, 498, 470, 488, 450, 432] },
    ],
    unit: 'ms',
    xLabel: '月份',
    yLabel: '平均耗时',
  },
  {
    type: 'area',
    title: '各渠道访问量（堆叠）',
    labels: MONTHS,
    series: [
      { name: '搜索引擎', values: [820000, 932000, 901000, 1234000, 1290000, 1330000] },
      { name: '直接访问', values: [320000, 332000, 301000, 434000, 490000, 530000] },
      { name: '社交媒体', values: [150000, 232000, 201000, 154000, 190000, 330000] },
    ],
    stacked: true,
  },
  {
    type: 'pie',
    title: '磁盘占用',
    labels: ['图片', '视频', '文档', '缓存', '其他应用'],
    series: [{ name: '占用', values: [48.2, 120.5, 12.3, 30.1, 0.1] }],
    unit: 'GB',
  },
  {
    type: 'bar',
    title: '堆叠柱：六个系列',
    labels: MONTHS,
    series: ['甲', '乙', '丙', '丁', '戊', '己'].map((name, s) => ({ name, values: MONTHS.map((_, i) => 10 + ((i * 7 + s * 5) % 23)) })),
    stacked: true,
  },
  {
    type: 'bar',
    title: '横向柱：类别名很长',
    labels: ['安装依赖并编译原生模块', '类型检查', '单元测试与覆盖率统计', '打包 Windows 安装程序', '上传发布'],
    series: [{ name: '耗时', values: [184, 42, 96, 233, 18] }],
    unit: '秒',
    horizontal: true,
  },
  {
    type: 'bar',
    title: '带负值',
    labels: MONTHS,
    series: [
      { name: '利润', values: [120, -45, 80, -130, 20, 160] },
      { name: '现金流', values: [60, 30, -70, -20, 90, 40] },
    ],
    unit: '万元',
  },
  {
    type: 'line',
    title: '带 null：缺数据的地方断开',
    labels: MONTHS,
    series: [
      { name: '实际', values: [22, 25, null, 31, null, 38] },
      { name: '计划', values: [20, 24, 28, 32, 36, 40] },
    ],
    unit: '%',
  },
  {
    type: 'line',
    title: '60 个类别',
    labels: Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 天`),
    series: [
      { name: '活跃', values: Array.from({ length: 60 }, (_, i) => Math.round(500 + 200 * Math.sin(i / 6) + i * 5)) },
      { name: '新增', values: Array.from({ length: 60 }, (_, i) => Math.round(200 + 90 * Math.cos(i / 5))) },
    ],
  },
  { type: 'bar', title: '单个类别', labels: ['合计'], series: [{ name: '数量', values: [42] }] },
];

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold text-primary">{title}</h2>
        {description ? <p className="text-sm text-secondary">{description}</p> : null}
      </div>
      <div className="rounded-lg border border-border bg-surface p-5">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      {label ? <span className="w-20 shrink-0 text-xs text-tertiary">{label}</span> : null}
      {children}
    </div>
  );
}

function useDocumentAttr(name: string, initial: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => document.documentElement.getAttribute(name) ?? initial);
  useEffect(() => {
    document.documentElement.setAttribute(name, value);
  }, [name, value]);
  return [value, setValue];
}

/** 用 token 当前值生成示例图片，避免在预览页里硬编码颜色。 */
function useSampleImage(): string {
  const theme = useResolvedTheme();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const a = css.getPropertyValue('--accent').trim() || 'currentColor';
    const b = css.getPropertyValue('--success').trim() || 'currentColor';
    const bg = css.getPropertyValue('--bg-subtle').trim() || 'transparent';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="360" fill="${bg}"/><circle cx="220" cy="180" r="110" fill="url(#g)" opacity="0.9"/><rect x="330" y="90" width="200" height="180" rx="24" fill="url(#g)" opacity="0.55"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    // theme 变化时 token 值不同，需要重新生成
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);
}

function SegmentedDemo() {
  const [view, setView] = useState('chat');
  const [layout, setLayout] = useState('list');
  return (
    <>
      <Row label="md / 文字">
        <SegmentedControl
          aria-label="视图"
          value={view}
          onValueChange={setView}
          options={[
            { value: 'chat', label: '对话' },
            { value: 'code', label: '编程' },
            { value: 'image', label: '图像' },
            { value: 'ppt', label: 'PPT', disabled: true },
          ]}
        />
      </Row>
      <Row label="sm / 仅图标">
        <SegmentedControl
          size="sm"
          aria-label="布局"
          value={layout}
          onValueChange={setLayout}
          options={[
            { value: 'list', icon: <MessageSquare />, 'aria-label': '列表' },
            { value: 'files', icon: <FileText />, 'aria-label': '文件' },
            { value: 'term', icon: <Terminal />, 'aria-label': '终端' },
          ]}
        />
      </Row>
      <Row label="fullWidth">
        <SegmentedControl
          fullWidth
          aria-label="视图"
          value={view}
          onValueChange={setView}
          options={[
            { value: 'chat', label: '对话' },
            { value: 'code', label: '编程' },
            { value: 'image', label: '图像' },
          ]}
        />
      </Row>
    </>
  );
}

function DiffCommentsDemo({ code, mode }: { code: string; mode?: 'unified' | 'split' }) {
  const [comments, setComments] = useState<DiffComment[]>([{ id: 'demo', side: 'modified', line: 2, text: '这里要处理 name 为空的情况。' }]);
  return (
    <DiffView
      original={DIFF_ORIGINAL}
      modified={code}
      language="ts"
      mode={mode}
      comments={comments}
      onAddComment={({ side, line, text }) => setComments((cur) => [...cur, { id: crypto.randomUUID(), side, line, text }])}
      onEditComment={(id, text) => setComments((cur) => cur.map((c) => (c.id === id ? { ...c, text } : c)))}
      onDeleteComment={(id) => setComments((cur) => cur.filter((c) => c.id !== id))}
    />
  );
}

function StreamingDemo() {
  const [text, setText] = useState(SAMPLE_MARKDOWN);
  const [streaming, setStreaming] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => () => clearInterval(timer.current), []);

  const start = () => {
    clearInterval(timer.current);
    let i = 0;
    setText('');
    setStreaming(true);
    timer.current = setInterval(() => {
      i = Math.min(SAMPLE_MARKDOWN.length, i + 3 + Math.floor(Math.random() * 6));
      setText(SAMPLE_MARKDOWN.slice(0, i));
      if (i >= SAMPLE_MARKDOWN.length) {
        clearInterval(timer.current);
        setStreaming(false);
      }
    }, 24);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button size="sm" icon={<Sparkles />} onClick={start} loading={streaming}>
          {streaming ? '输出中…' : '模拟流式输出'}
        </Button>
        <span className="text-xs text-tertiary">流式时未闭合的代码块、粗体、公式会被临时补全，代码块结束后才高亮。</span>
      </div>
      <div className="mx-auto w-full max-w-[760px]">
        <Markdown content={text} streaming={streaming} onLinkClick={(href) => toast(`打开外部链接：${href}`)} />
      </div>
    </div>
  );
}

function ChoiceItemDemo() {
  const [one, setOne] = useState(0);
  const [many, setMany] = useState([true, false]);
  return (
    <div className="grid w-full max-w-[560px] gap-4 sm:grid-cols-2">
      <div role="radiogroup" aria-label="单选" className="flex flex-col gap-0.5">
        {['SQLite', 'PostgreSQL'].map((label, i) => (
          <ChoiceItem
            key={label}
            type="radio"
            checked={one === i}
            label={label}
            description={i ? '需要单独部署，适合多人同时写入' : '不用部署，数据就在一个文件里'}
            trailing={<Kbd size="sm">{String(i + 1)}</Kbd>}
            onClick={() => setOne(i)}
          />
        ))}
        <ChoiceItem type="radio" checked={false} disabled label="禁用" />
      </div>
      <div role="group" aria-label="多选" className="flex flex-col gap-0.5">
        {many.map((on, i) => (
          <ChoiceItem
            key={i}
            type="checkbox"
            checked={on}
            label={i ? '一个很长很长的选项文字，用来检查换行之后勾选框是否仍然对齐第一行' : '单元测试'}
            onClick={() => setMany(many.map((x, j) => (j === i ? !x : x)))}
          />
        ))}
      </div>
    </div>
  );
}

function CheckboxDemo() {
  const [items, setItems] = useState([true, false, true]);
  const all = items.every(Boolean) ? true : items.some(Boolean) ? 'indeterminate' : false;
  return (
    <div className="flex flex-wrap items-center gap-4 text-sm text-secondary">
      <label className="flex items-center gap-2">
        <Checkbox aria-label="全选" checked={all} onCheckedChange={(v) => setItems(items.map(() => v))} />
        全选
      </label>
      {items.map((on, i) => (
        <label key={i} className="flex items-center gap-2">
          <Checkbox aria-label={`选项 ${i + 1}`} checked={on} onCheckedChange={(v) => setItems(items.map((x, j) => (j === i ? v : x)))} />
          选项 {i + 1}
        </label>
      ))}
      <label className="flex items-center gap-2">
        <Checkbox aria-label="已添加" checked disabled />
        已添加（禁用）
      </label>
    </div>
  );
}

function ToggleChipDemo() {
  const [vision, setVision] = useState(true);
  const [thinking, setThinking] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleChip pressed={vision} onPressedChange={setVision}>
        识图
      </ToggleChip>
      <ToggleChip pressed={thinking} onPressedChange={setThinking} marked>
        思考
      </ToggleChip>
      <ToggleChip pressed disabled>
        禁用
      </ToggleChip>
    </div>
  );
}

/**
 * 组件预览页（DESIGN 第 5 节 /dev/components）：展示全部组件的各个状态，用于亮/暗主题截图验收。
 */
export function ComponentGallery() {
  const [theme, setTheme] = useDocumentAttr('data-theme', 'system');
  const [accent, setAccent] = useDocumentAttr('data-accent', 'indigo');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [switchOn, setSwitchOn] = useState(true);
  const [model, setModel] = useState('claude');
  const [draft, setDraft] = useState('');
  const [code, setCode] = useState(DIFF_MODIFIED);
  const [showStatus, setShowStatus] = useState(true);
  const [sortBy, setSortBy] = useState('recent');
  const [permission, setPermission] = useState('ask');
  const image = useSampleImage();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const commandGroups: CommandActionGroup[] = [
    {
      heading: '常用',
      items: [
        { id: 'new', label: '新对话', icon: <Plus />, shortcut: 'Ctrl+N', keywords: ['new chat', 'xinduihua'], onSelect: () => toast('新对话') },
        { id: 'search', label: '搜索会话', icon: <Search />, keywords: ['search'], onSelect: () => toast('搜索会话') },
        { id: 'sidebar', label: '折叠左栏', icon: <PanelLeft />, shortcut: 'Ctrl+B', onSelect: () => toast('折叠左栏') },
      ],
    },
    {
      heading: '切换模型',
      items: [
        { id: 'm-claude', label: 'Claude', description: 'Anthropic', icon: <Bot />, onSelect: () => setModel('claude') },
        { id: 'm-gpt', label: 'GPT', description: 'OpenAI', icon: <Bot />, onSelect: () => setModel('gpt') },
      ],
    },
    {
      heading: '其他',
      items: [
        { id: 'settings', label: '打开设置', icon: <Settings />, shortcut: 'Ctrl+,', onSelect: () => toast('打开设置') },
        { id: 'terminal', label: '打开终端', icon: <Terminal />, shortcut: 'Ctrl+J', onSelect: () => toast('打开终端') },
      ],
    },
  ];

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-app text-primary">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-border bg-sidebar px-6 backdrop-blur-md">
          <span className="text-md font-semibold">组件预览</span>
          <Badge tone="accent">@huaye/ui</Badge>
          <div className="ml-auto flex items-center gap-3">
            <SegmentedControl<ThemeMode>
              aria-label="外观"
              value={theme as ThemeMode}
              onValueChange={setTheme}
              options={[
                { value: 'light', label: '亮色', icon: <Sun /> },
                { value: 'dark', label: '暗色', icon: <Moon /> },
                { value: 'system', label: '系统', icon: <Monitor /> },
              ]}
            />
            <div className="flex items-center gap-1.5" role="radiogroup" aria-label="主色">
              <Palette className="size-4 text-tertiary" strokeWidth={1.75} />
              {ACCENTS.map((a: Accent) => (
                <Tooltip key={a} content={a}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={accent === a}
                    aria-label={a}
                    onClick={() => setAccent(a)}
                    className={cn(
                      'size-5 rounded-full border-2 transition-transform hover:scale-110',
                      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                      accent === a ? 'border-primary' : 'border-transparent',
                    )}
                    style={{ background: `var(--swatch-${a})` }}
                  />
                </Tooltip>
              ))}
            </div>
            <Button size="sm" variant="secondary" icon={<Search />} onClick={() => setPaletteOpen(true)}>
              命令面板 <Kbd keys={['Ctrl', 'K']} size="sm" />
            </Button>
          </div>
        </header>


        <main className="mx-auto flex max-w-5xl flex-col gap-10 px-6 py-8">
          <Section title="Button" description="primary / secondary / ghost / danger × sm / md，含图标、加载、禁用">
            {(['md', 'sm'] as const).map((size) => (
              <Row key={size} label={size}>
                <Button variant="primary" size={size} icon={<Plus />}>
                  新对话
                </Button>
                <Button variant="secondary" size={size}>
                  次要操作
                </Button>
                <Button variant="ghost" size={size} icon={<Copy />}>
                  复制
                </Button>
                <Button variant="danger" size={size} icon={<Trash />}>
                  删除
                </Button>
                <Button variant="primary" size={size} loading>
                  发送中
                </Button>
                <Button variant="secondary" size={size} disabled>
                  已禁用
                </Button>
              </Row>
            ))}
          </Section>

          <Section title="IconButton & Tooltip" description="Tooltip 延迟 400ms，可带快捷键">
            <Row>
              <IconButton label="新对话" shortcut="Ctrl+N" icon={<Plus />} />
              <IconButton label="搜索" icon={<Search />} />
              <IconButton label="折叠左栏" shortcut="Ctrl+B" icon={<PanelLeft />} active />
              <IconButton label="设置" icon={<Settings />} size="sm" />
              <IconButton label="删除" icon={<Trash />} variant="danger" size="sm" />
              <IconButton label="加载中" icon={<Copy />} loading />
              <IconButton label="已禁用" icon={<Copy />} disabled />
              <Tooltip content="这是一个很长的提示文字，用来检查换行与最大宽度是否合适" side="bottom">
                <Button variant="ghost" size="sm">
                  悬停查看长提示
                </Button>
              </Tooltip>
            </Row>
          </Section>

          <Section title="Input / Textarea / Select / Switch">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-3">
                <Input placeholder="普通输入框" />
                <Input placeholder="搜索会话…" leading={<Search />} trailing={<Kbd keys={['Ctrl', 'K']} size="sm" />} />
                <Input placeholder="API Key 无效" invalid defaultValue="sk-invalid" />
                <Input placeholder="已禁用" disabled />
                <Input placeholder="小尺寸" size="sm" />
              </div>
              <div className="flex flex-col gap-3">
                <Textarea
                  autoResize
                  rows={2}
                  placeholder="自动增高的输入框，Shift+Enter 换行…"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Select
                    aria-label="模型"
                    value={model}
                    onValueChange={setModel}
                    options={[
                      { value: 'claude', label: 'Claude Sonnet', description: '均衡，适合编程', icon: <Bot /> },
                      { value: 'gpt', label: 'GPT', description: 'OpenAI', icon: <Bot /> },
                      { value: 'gemini', label: 'Gemini', description: 'Google', icon: <Bot /> },
                      { value: 'disabled', label: '不可用模型', disabled: true },
                    ]}
                    className="w-52"
                  />
                  <Select
                    variant="ghost"
                    size="sm"
                    defaultValue="auto"
                    aria-label="权限模式"
                    options={[
                      { value: 'ask', label: '手动' },
                      { value: 'auto', label: '接受编辑' },
                      { value: 'plan', label: '计划' },
                      { value: 'smart', label: '自动' },
                      { value: 'full', label: '跳过权限' },
                    ]}
                  />
                  <Select placeholder="未选择" options={[{ value: 'a', label: '选项 A' }]} className="w-36" />
                </div>
                <div className="flex items-center gap-6">
                  <label className="flex items-center gap-2 text-sm text-secondary">
                    <Switch checked={switchOn} onCheckedChange={setSwitchOn} />
                    联网搜索
                  </label>
                  <label className="flex items-center gap-2 text-sm text-secondary">
                    <Switch size="sm" defaultChecked />
                    小尺寸
                  </label>
                  <label className="flex items-center gap-2 text-sm text-tertiary">
                    <Switch disabled />
                    禁用
                  </label>
                </div>
              </div>
            </div>
          </Section>

          <Section title="Dialog / Popover / DropdownMenu / Toast">
            <Row>
              <Dialog>
                <DialogTrigger asChild>
                  <Button>打开对话框</Button>
                </DialogTrigger>
                <DialogContent
                  title="重命名会话"
                  description="名称会显示在左侧会话列表中。"
                  footer={
                    <>
                      <DialogClose asChild>
                        <Button variant="ghost">取消</Button>
                      </DialogClose>
                      <DialogClose asChild>
                        <Button variant="primary">保存</Button>
                      </DialogClose>
                    </>
                  }
                >
                  <Input defaultValue="关于设计系统的讨论" autoFocus />
                </DialogContent>
              </Dialog>

              <Popover>
                <PopoverTrigger asChild>
                  <Button>打开 Popover</Button>
                </PopoverTrigger>
                <PopoverContent>
                  <div className="flex flex-col gap-2">
                    <div className="text-base font-medium">上下文用量</div>
                    <div className="text-sm text-secondary">已使用 12.4k / 200k tokens</div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-subtle">
                      <div className="h-full w-[12%] rounded-full bg-accent" />
                    </div>
                  </div>
                </PopoverContent>
              </Popover>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button>打开菜单</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuLabel>会话</DropdownMenuLabel>
                  <DropdownMenuItem icon={<MessageSquare />} shortcut="Ctrl+N">
                    新对话
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<FolderOpen />}>打开文件夹</DropdownMenuItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger icon={<FileText />}>导出为</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuItem>Markdown</DropdownMenuItem>
                      <DropdownMenuItem>JSON</DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuCheckboxItem checked={showStatus} onCheckedChange={setShowStatus}>
                    显示状态栏
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuItem disabled icon={<Copy />}>
                    已禁用项
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    danger
                    icon={<Trash />}
                    shortcut="Del"
                    onSelect={() => toastUndo('已删除会话', () => toast.success('已恢复'))}
                  >
                    删除会话
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Row>
            <Row label="Toast">
              <Button size="sm" onClick={() => toast('已复制到剪贴板')}>
                普通
              </Button>
              <Button size="sm" onClick={() => toastUndo('已删除「关于设计系统的讨论」', () => toast.success('已恢复'))}>
                可撤销
              </Button>
              <Button size="sm" onClick={() => toast.success('连接成功', { description: '已拉取 12 个模型' })}>
                成功
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  toast.error('API Key 无效', { description: '请检查后重试', action: { label: '去设置', onClick: () => undefined } })
                }
              >
                错误
              </Button>
              <Button size="sm" onClick={() => toast.warning('上下文即将用尽')}>
                警告
              </Button>
              <Button size="sm" onClick={() => toast.loading('正在生成…', { duration: 2000 })}>
                加载
              </Button>
            </Row>
          </Section>

          <Section title="ContextMenu / 数字键选择" description="右键菜单与下拉菜单外观一致；开启 numberKeys 后按 1–9 直接选择">
            <Row label="右键">
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div
                    tabIndex={0}
                    className="flex h-24 w-full max-w-md items-center justify-center rounded-lg border border-dashed border-border text-sm text-secondary outline-none focus-visible:ring-3 focus-visible:ring-accent/25"
                  >
                    在此处点击右键（或按 Shift+F10）
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuLabel>会话</ContextMenuLabel>
                  <ContextMenuItem icon={<MessageSquare />} shortcut="Ctrl+N">
                    新对话
                  </ContextMenuItem>
                  <ContextMenuItem icon={<Copy />} onSelect={() => toast('已复制到剪贴板')}>
                    复制链接
                  </ContextMenuItem>
                  <ContextMenuItem disabled icon={<FolderOpen />}>
                    已禁用项
                  </ContextMenuItem>
                  <ContextMenuSub>
                    <ContextMenuSubTrigger icon={<FileText />}>导出为</ContextMenuSubTrigger>
                    <ContextMenuSubContent>
                      <ContextMenuItem>Markdown</ContextMenuItem>
                      <ContextMenuItem>JSON</ContextMenuItem>
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                  <ContextMenuSeparator />
                  <ContextMenuCheckboxItem checked={showStatus} onCheckedChange={setShowStatus}>
                    显示状态栏
                  </ContextMenuCheckboxItem>
                  <ContextMenuSeparator />
                  <ContextMenuLabel>排序方式</ContextMenuLabel>
                  <ContextMenuRadioGroup value={sortBy} onValueChange={setSortBy}>
                    <ContextMenuRadioItem value="recent">最近使用</ContextMenuRadioItem>
                    <ContextMenuRadioItem value="name">名称</ContextMenuRadioItem>
                  </ContextMenuRadioGroup>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    danger
                    icon={<Trash />}
                    shortcut="Del"
                    onSelect={() => toastUndo('已删除会话', () => toast.success('已恢复'))}
                  >
                    删除会话
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            </Row>
            <Row label="数字键">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button>打开菜单后按 1–9</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent numberKeys>
                  <DropdownMenuLabel>权限模式</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={permission} onValueChange={setPermission}>
                    <DropdownMenuRadioItem value="ask">每次询问</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="edit">自动编辑</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="full" disabled>
                      已禁用项（不占序号）
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger icon={<FileText />}>导出为</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent numberKeys>
                      <DropdownMenuItem onSelect={() => toast('已导出 Markdown')}>Markdown</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => toast('已导出 JSON')}>JSON</DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuItem icon={<Settings />} shortcut="Ctrl+," onSelect={() => toast('打开设置')}>
                    设置（有快捷键，不显示序号）
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<Copy />} onSelect={() => toast('已复制到剪贴板')}>
                    复制链接
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Row>
          </Section>

          <Section title="SegmentedControl / GroupedList" description="macOS「系统设置」风格：内嵌分组、左标签右控件、行间 inset 分隔线">
            <div className="grid gap-6 md:grid-cols-[1fr_320px]">
              <div className="flex max-w-xl flex-col gap-5">
                <GroupedList title="通用" footer="更改会立即生效，可在历史中撤销。">
                  <GroupedRow label="外观" description="跟随系统时随 macOS / Windows 设置切换">
                    <SegmentedControl<ThemeMode>
                      size="sm"
                      aria-label="外观"
                      value={theme as ThemeMode}
                      onValueChange={setTheme}
                      options={[
                        { value: 'light', label: '亮色' },
                        { value: 'dark', label: '暗色' },
                        { value: 'system', label: '自动' },
                      ]}
                    />
                  </GroupedRow>
                  <GroupedRow label="默认模型">
                    <Select
                      size="sm"
                      aria-label="默认模型"
                      value={model}
                      onValueChange={setModel}
                      options={[
                        { value: 'claude', label: 'Claude' },
                        { value: 'gpt', label: 'GPT' },
                        { value: 'gemini', label: 'Gemini' },
                      ]}
                      className="w-32"
                    />
                  </GroupedRow>
                  <GroupedRow label="发送后自动滚动到底部" htmlFor="pref-autoscroll">
                    <Switch id="pref-autoscroll" size="sm" checked={switchOn} onCheckedChange={setSwitchOn} />
                  </GroupedRow>
                </GroupedList>
                <GroupedList title="账户与数据">
                  <GroupedRow icon={<Bot />} label="模型与 API Key" chevron onClick={() => toast('打开模型设置')} />
                  <GroupedRow icon={<FolderOpen />} label="工作区" description="D:\Projects" chevron onClick={() => toast('打开工作区设置')} />
                  <GroupedRow icon={<Trash />} label="清除缓存">
                    <Button size="sm" variant="secondary" onClick={() => toastUndo('已清除缓存', () => toast('已恢复'))}>
                      清除
                    </Button>
                  </GroupedRow>
                </GroupedList>
              </div>
              <div className="flex flex-col gap-3">
                <SegmentedDemo />
              </div>
            </div>
          </Section>

          <Section title="Tabs / Kbd / Badge / Spinner / Progress / Skeleton">
            <div className="grid gap-6 md:grid-cols-2">
              <div className="flex flex-col gap-4">
                <Tabs defaultValue="files">
                  <TabsList>
                    <TabsTrigger value="files">文件</TabsTrigger>
                    <TabsTrigger value="preview">预览</TabsTrigger>
                    <TabsTrigger value="diff">Diff</TabsTrigger>
                    <TabsTrigger value="disabled" disabled>
                      禁用
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent value="files" className="pt-3 text-sm text-secondary">
                    分段控件样式的页签。
                  </TabsContent>
                  <TabsContent value="preview" className="pt-3 text-sm text-secondary">
                    预览内容
                  </TabsContent>
                  <TabsContent value="diff" className="pt-3 text-sm text-secondary">
                    Diff 内容
                  </TabsContent>
                </Tabs>
                <Tabs defaultValue="a">
                  <TabsList variant="underline">
                    <TabsTrigger value="a">终端</TabsTrigger>
                    <TabsTrigger value="b">输出</TabsTrigger>
                    <TabsTrigger value="c">问题</TabsTrigger>
                  </TabsList>
                </Tabs>
                <div className="flex flex-wrap items-center gap-2">
                  <Kbd keys={['Ctrl', 'K']} />
                  <Kbd keys={['Ctrl', 'Shift', 'C']} />
                  <Kbd>Esc</Kbd>
                  <Kbd keys={['↵']} size="sm" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>默认</Badge>
                  <Badge tone="strong" dot>
                    自动
                  </Badge>
                  <Badge tone="accent">Claude</Badge>
                  <Badge tone="success" dot>
                    接受编辑
                  </Badge>
                  <Badge tone="warning" dot>
                    待审批
                  </Badge>
                  <Badge tone="danger">失败</Badge>
                </div>
                <ToggleChipDemo />
                <CheckboxDemo />
                <ChoiceItemDemo />
                <div className="flex items-center gap-4 text-secondary">
                  <Spinner size="xs" />
                  <Spinner size="sm" />
                  <Spinner />
                  <Spinner size="lg" className="text-accent" />
                </div>
                <div className="flex flex-col gap-2">
                  <Progress value={0} />
                  <Progress value={42} />
                  <Progress value={100} />
                </div>
                <div className="flex items-center gap-3">
                  <ProgressRing value={0} label="0%" className="text-tertiary" />
                  <ProgressRing value={42} label="42%" className="text-secondary" />
                  <ProgressRing value={85} label="85%" className="text-warning" />
                  <ProgressRing value={100} label="100%" className="text-danger" />
                </div>
              </div>
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <Skeleton shape="circle" className="size-9" />
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton shape="text" className="w-1/3" />
                    <Skeleton shape="text" className="w-2/3" />
                  </div>
                </div>
                <Skeleton shape="text" />
                <Skeleton shape="text" className="w-5/6" />
                <Skeleton className="h-24" />
              </div>
            </div>
          </Section>

          <Section title="ScrollArea / EmptyState / ImageLightbox">
            <div className="grid gap-6 md:grid-cols-3">
              <ScrollArea fade className="h-48 rounded-md border border-border">
                <ul className="p-1.5">
                  {Array.from({ length: 30 }, (_, i) => (
                    <li
                      key={i}
                      className="flex h-8 items-center truncate rounded-md px-2 text-sm text-secondary hover:bg-subtle hover:text-primary"
                    >
                      会话 {i + 1} · 一个很长很长很长很长的会话标题用于测试截断效果
                    </li>
                  ))}
                </ul>
              </ScrollArea>
              <div className="rounded-md border border-dashed border-border">
                <EmptyState
                  icon={<Inbox />}
                  title="还没有项目"
                  description="打开一个本地文件夹，让 Agent 帮你读写代码。"
                  action={
                    <Button variant="primary" size="sm" icon={<FolderOpen />}>
                      打开文件夹
                    </Button>
                  }
                />
              </div>
              <div className="flex flex-col gap-2">
                <ZoomableImage src={image} alt="示例图片（点击放大，Esc 关闭）" className="w-full rounded-lg border border-border" />
                <span className="text-xs text-tertiary">点击图片全屏查看，Esc 关闭</span>
              </div>
            </div>
          </Section>

          <Section title="EmptyState（大）">
            <EmptyState
              size="lg"
              icon={<Sparkles />}
              title="有什么可以帮你？"
              description="粘贴一个 API Key 即可开始。支持 Claude、GPT、Gemini 等主流模型。"
              action={
                <>
                  <Button variant="primary" icon={<Plus />}>
                    添加 API Key
                  </Button>
                  <Button variant="ghost">了解更多</Button>
                </>
              }
            />
          </Section>

          <Section title="Chart" description="柱状、折线、面积、饼图；悬停或聚焦后按方向键看数值，可切到数据表">
            <div className="grid gap-8 lg:grid-cols-2">
              {CHART_SAMPLES.map((spec) => (
                <Chart key={spec.title} spec={spec} />
              ))}
            </div>
          </Section>

          <Section title="Markdown" description="标题、列表、任务、表格、代码（Shiki）、公式（KaTeX）、Mermaid、HTML 预览">
            <StreamingDemo />
          </Section>

          <Section title="CodeEditor / DiffView">
            <div className="flex flex-col gap-4">
              <div className="h-48 overflow-hidden rounded-md border border-border">
                <CodeEditor value={code} onChange={setCode} language="example.ts" />
              </div>
              <Tabs defaultValue="unified">
                <TabsList variant="underline">
                  <TabsTrigger value="unified">统一视图</TabsTrigger>
                  <TabsTrigger value="split">并排视图</TabsTrigger>
                  <TabsTrigger value="comments">行内评论</TabsTrigger>
                  <TabsTrigger value="comments-split">行内评论（并排）</TabsTrigger>
                </TabsList>
                <TabsContent value="unified" className="pt-3">
                  <div className="h-56 overflow-hidden rounded-md border border-border">
                    <DiffView original={DIFF_ORIGINAL} modified={code} language="ts" />
                  </div>
                </TabsContent>
                <TabsContent value="split" className="pt-3">
                  <div className="h-56 overflow-hidden rounded-md border border-border">
                    <DiffView original={DIFF_ORIGINAL} modified={code} language="ts" mode="split" />
                  </div>
                </TabsContent>
                <TabsContent value="comments" className="pt-3">
                  <div className="h-72 overflow-hidden rounded-md border border-border">
                    <DiffCommentsDemo code={code} />
                  </div>
                </TabsContent>
                <TabsContent value="comments-split" className="pt-3">
                  <div className="h-72 overflow-hidden rounded-md border border-border">
                    <DiffCommentsDemo code={code} mode="split" />
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          </Section>
        </main>

        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} groups={commandGroups} />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}
