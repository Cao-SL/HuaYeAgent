/** AI 会读的项目说明文件，顺序与主进程 loadProjectMemory 相同：只读第一个存在的 */
export const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md'] as const;
export const NEW_MEMORY_FILE = MEMORY_FILES[0];

/** 从目录列表里挑出说明文件。Windows 和 macOS 的文件名不分大小写，agents.md 也会被读到 */
export function findMemoryFiles(paths: readonly string[]): string[] {
  const actual = new Map(paths.map((p) => [p.toLowerCase(), p]));
  return MEMORY_FILES.flatMap((name) => actual.get(name.toLowerCase()) ?? []);
}

const SURVEY = [
  '先调查，再动笔：',
  '- 读 README、包清单和构建配置（比如 package.json、pyproject.toml、Cargo.toml、go.mod、Makefile、CI 配置），弄清楚怎么安装依赖、构建、运行、测试、只跑一个测试、做代码检查。',
  '- 看目录结构，读几个核心文件，弄清楚项目分成哪几块、各自负责什么、互相怎么配合。',
  '- 如果有别的工具留下的规则文件（.cursorrules、.cursor/rules/、.github/copilot-instructions.md、CONTRIBUTING.md 等），把其中仍然适用的要点吸收进来。',
].join('\n');

const CONTENT = [
  '文件里写这些：',
  '1. 这个项目是做什么的（一两句）。',
  '2. 常用命令：安装、构建、运行、测试（包括怎么只跑一个测试）、代码检查。只写你在项目里查到确实存在的命令。',
  '3. 整体结构：要读好几个文件才能明白的东西——分成哪几块、数据和调用怎么流动。不要逐个罗列文件和目录。',
  '4. 这个项目特有的约定和注意事项：命名、分层、不能动的地方、容易踩的坑。',
].join('\n');

const RULES = [
  '要求：',
  '- 只写从项目里查得到的事实。查不到的不要猜；拿不准又重要的，在回答里告诉我，不要写进文件。',
  '- 不写放到哪个项目都成立的建议（「写清晰的代码」「注意错误处理」之类），不大段重复 README。',
  '- 简短：100 行以内，用 Markdown 的标题和列表。',
  '- 用项目文档主要使用的语言写（README 是中文就用中文）。',
  '- 这次只写这一个文件：不要修改别的文件，不要运行会改动项目的命令（安装依赖、构建、格式化等）。',
].join('\n');

/**
 * `/init` 发给模型的要求。files 是项目里现有的说明文件（按 AI 读取的先后）；null 表示不知道有没有，让 AI 自己先看。
 * 这些话是给模型看的，固定用中文，不跟随界面语言。
 */
export function buildInitPrompt(files: readonly string[] | null): string {
  if (!files) {
    return [
      '请为这个项目写好项目说明。以后每次对话开始时，AI 都会先读这个文件，所以它是写给「第一次接触这个项目的 AI 助手」看的。',
      [
        `先看项目根目录里有没有这几个文件：${MEMORY_FILES.join('、')}。应用按这个顺序只读第一个存在的。`,
        `- 都没有：新建 ${NEW_MEMORY_FILE}。`,
        '- 已经有了：改进第一个存在的那个，不要另建。更正过时或不对的内容，补上缺少的部分；用户写的约定和要求只要仍然成立就保留，不要整篇重写。其余几个不要修改或删除。它已经准确、够用的话就不用改。',
      ].join('\n'),
      SURVEY,
      CONTENT,
      RULES,
      '完成后用几句话告诉我：写了或改了什么，哪些地方没查到或者拿不准、需要我补充。',
    ].join('\n\n');
  }
  const [target, ...others] = files;
  // 应用只读第一个，别的留着不动：它们可能是给别的工具看的
  const rest = others.length
    ? `项目里还有 ${others.join('、')}，这个应用不会读它们（只读 ${target}）。里面有用的内容可以并进 ${target}，但不要修改或删除它们。`
    : '';
  if (!target) {
    return [
      `请为这个项目写一份项目说明，保存到项目根目录的 ${NEW_MEMORY_FILE}。以后每次对话开始时，AI 都会先读这个文件，所以它是写给「第一次接触这个项目的 AI 助手」看的。`,
      SURVEY,
      CONTENT,
      RULES,
      '写完后用几句话告诉我：文件里写了什么，哪些地方没查到或者拿不准、需要我补充。',
    ].join('\n\n');
  }
  return [
    `这个项目已经有项目说明 ${target}，每次对话开始时 AI 都会先读它。请对照项目现在的实际情况检查并改进它。`,
    rest,
    `先读 ${target}，然后调查项目：`,
    SURVEY.split('\n').slice(1).join('\n'),
    `再修改 ${target}：更正已经过时或不对的内容，补上缺少的常用命令和整体结构，删掉空泛的话。用户写的约定和要求只要仍然成立就保留，不要整篇重写，不要改变它的语言和整体结构。一份完整的说明应该有：`,
    CONTENT.split('\n').slice(1).join('\n'),
    RULES,
    '如果它已经准确、够用，就不要为了改而改，直接告诉我不需要修改。改完后用几句话告诉我：改了哪些地方、为什么，哪些地方拿不准、需要我确认。',
  ]
    .filter(Boolean)
    .join('\n\n');
}
