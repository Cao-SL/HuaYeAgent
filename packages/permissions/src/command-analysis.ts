/**
 * 单个子命令（已拆分、已去引号的 argv）的语义分析：
 * 去掉 sudo/env 等包装、识别命令名、判断是否只读 / 安全开发命令、提取嵌套脚本。
 */

/** 规范化命令名：去目录、去 .exe/.cmd 等后缀、小写。 */
export function commandName(token: string | undefined): string {
  if (!token) return '';
  const base = token.split(/[\\/]/).pop() ?? token;
  return base.replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase();
}

export interface StrippedCommand {
  argv: string[];
  /** 前置的 `VAR=value` 赋值 */
  assignments: string[];
  /** 被剥掉的包装命令名（sudo、env、nohup…） */
  wrappers: string[];
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** 包装命令：其后（跳过它自己的选项）才是真正执行的命令 */
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'nohup', 'time', 'nice', 'command', 'builtin', 'exec', 'timeout', 'stdbuf', 'ionice', 'chronic']);
/** 去掉 shell 控制关键字，使 `then rm -rf /` 这类片段仍能被识别 */
const LEADING_KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{']);

export function stripWrappers(argv: string[]): StrippedCommand {
  const out: StrippedCommand = { argv: [...argv], assignments: [], wrappers: [] };
  let guard = 0;
  while (out.argv.length > 0 && guard++ < 20) {
    const first = out.argv[0]!;
    if (LEADING_KEYWORDS.has(first)) {
      out.argv.shift();
      continue;
    }
    if (ASSIGNMENT.test(first)) {
      out.assignments.push(first);
      out.argv.shift();
      continue;
    }
    const name = commandName(first);
    if (!WRAPPERS.has(name)) break;
    out.wrappers.push(name);
    out.argv.shift();
    // 跳过包装命令自身的选项；timeout/nice 等带一个数值参数
    while (out.argv.length > 0) {
      const t = out.argv[0]!;
      if (t === '--') {
        out.argv.shift();
        break;
      }
      if (t.startsWith('-')) {
        out.argv.shift();
        if ((name === 'sudo' || name === 'doas') && /^-[ugCDhpRrT]$/.test(t)) out.argv.shift();
        if (name === 'nice' && t === '-n') out.argv.shift();
        continue;
      }
      if (name === 'env' && ASSIGNMENT.test(t)) {
        out.assignments.push(t);
        out.argv.shift();
        continue;
      }
      if (name === 'timeout' && /^\d/.test(t)) {
        out.argv.shift();
        continue;
      }
      break;
    }
  }
  return out;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'csh', 'tcsh']);
const POWERSHELLS = new Set(['powershell', 'pwsh']);

/** `bash -c "..."`、`cmd /c ...`、`powershell -Command ...`、`eval ...` 中的内层脚本。 */
export function nestedScript(argv: string[]): string | null {
  const name = commandName(argv[0]);
  if (SHELLS.has(name)) {
    const idx = argv.findIndex((a, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(a));
    return idx > 0 ? argv.slice(idx + 1).join(' ') || null : null;
  }
  if (name === 'cmd') {
    const idx = argv.findIndex((a, i) => i > 0 && /^\/[ck]$/i.test(a));
    return idx > 0 ? argv.slice(idx + 1).join(' ') || null : null;
  }
  if (POWERSHELLS.has(name)) {
    const idx = argv.findIndex((a, i) => i > 0 && /^-(c|command)$/i.test(a));
    if (idx > 0) return argv.slice(idx + 1).join(' ') || null;
    // powershell 的第一个非选项参数默认就是命令
    const firstPositional = argv.findIndex((a, i) => i > 0 && !a.startsWith('-'));
    return firstPositional > 0 ? argv.slice(firstPositional).join(' ') : null;
  }
  if (name === 'eval' || name === 'iex' || name === 'invoke-expression') {
    return argv.slice(1).join(' ') || null;
  }
  return null;
}

/** 能执行任意代码的解释器 / shell（用于识别 `curl ... | sh`） */
export const INTERPRETERS = new Set([
  ...SHELLS,
  ...POWERSHELLS,
  'cmd',
  'python',
  'python3',
  'python2',
  'py',
  'node',
  'deno',
  'bun',
  'perl',
  'ruby',
  'php',
  'iex',
  'invoke-expression',
  'eval',
  'source',
  '.',
]);

export const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'aria2c', 'http', 'https']);

export type CommandClass = 'readonly' | 'safe' | 'other';

/** 无副作用的只读命令（plan 模式也允许）。参数里的危险选项另行检查。 */
const READONLY_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'cat', 'head', 'tail', 'wc', 'echo', 'printf', 'which', 'where', 'whereis', 'type', 'file',
  'stat', 'tree', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'fd', 'du', 'df', 'whoami', 'id', 'uname', 'date', 'hostname',
  'printenv', 'uniq', 'diff', 'cmp', 'comm', 'basename', 'dirname', 'realpath', 'readlink', 'true', 'false', 'test',
  'jq', 'yq', 'cut', 'tr', 'column', 'nl', 'od', 'xxd', 'hexdump', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum',
  'shasum', 'cksum', 'less', 'more', 'ver', 'tasklist', 'systeminfo',
  // PowerShell
  'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'gl', 'select-string', 'sls', 'test-path',
  'get-item', 'gi', 'resolve-path', 'measure-object', 'get-command', 'gcm', 'get-date', 'write-output',
  'write-host', 'get-process', 'gps', 'get-filehash', 'format-table', 'format-list', 'select-object',
  'where-object', 'sort-object', 'get-itemproperty',
]);

/** 版本 / 帮助查询对这些工具链命令视为只读 */
const TOOLCHAINS = new Set([
  'node', 'npm', 'pnpm', 'yarn', 'npx', 'bun', 'deno', 'python', 'python3', 'py', 'pip', 'pip3', 'go', 'cargo',
  'rustc', 'rustup', 'java', 'javac', 'dotnet', 'git', 'tsc', 'ruby', 'gem', 'docker', 'gcc', 'g++', 'clang', 'make',
  'cmake', 'uv', 'poetry', 'corepack', 'vite', 'vitest', 'eslint', 'prettier', 'jest', 'kotlin', 'gradle', 'mvn',
]);
const VERSION_FLAGS = new Set(['--version', '-v', '-V', 'version', '--help', '-h', 'help']);

const GIT_READONLY = new Set([
  'status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'grep', 'cat-file',
  'ls-tree', 'show-ref', 'merge-base', 'rev-list', 'whatchanged', 'count-objects', 'check-ignore', 'name-rev',
  'show-branch', 'ls-remote', 'version', 'help', 'var',
]);

const PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** `npm run <script>` 里视为安全的脚本名前缀（只在工作区内产生构建产物） */
const SAFE_SCRIPTS = /^(test|lint|typecheck|type-check|check|build|format|tsc|verify|vitest|jest|eslint)(:[\w:-]+)?$/;

function isFlag(t: string): boolean {
  return t.startsWith('-');
}

function classifyGit(args: string[]): CommandClass {
  // 跳过全局选项；-c 可注入 core.pager / alias 执行任意命令，不能视为只读
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === '--no-pager' || a === '--paginate' || a === '-P' || a === '--no-optional-locks') {
      i++;
    } else if (a === '-C' || a === '--git-dir' || a === '--work-tree') {
      i += 2;
    } else if (a.startsWith('--git-dir=') || a.startsWith('--work-tree=')) {
      i++;
    } else {
      break;
    }
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === undefined) return 'readonly';
  if (sub.startsWith('-')) return VERSION_FLAGS.has(sub) ? 'readonly' : 'other';
  if (rest.some((a) => /^--(output|ext-diff)/.test(a) || a === '-o')) return 'other';
  if (GIT_READONLY.has(sub)) return 'readonly';
  if (sub === 'branch') {
    const listOnly = rest.every((a) => /^(-a|-r|-v|-vv|--all|--remotes|--list|-l|--show-current|--verbose|--no-color|--color|--merged|--no-merged|--contains|--sort=.*|--format=.*)$/.test(a));
    return listOnly ? 'readonly' : 'other';
  }
  if (sub === 'tag') return rest.every((a) => /^(-l|--list|-n\d*|--sort=.*|--contains|--points-at)$/.test(a)) ? 'readonly' : 'other';
  if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v') || rest[0] === 'show' || rest[0] === 'get-url' ? 'readonly' : 'other';
  if (sub === 'stash') return rest[0] === 'list' || rest[0] === 'show' ? 'readonly' : 'other';
  if (sub === 'reflog') return rest.length === 0 || rest[0] === 'show' || isFlag(rest[0]!) ? 'readonly' : 'other';
  if (sub === 'config') return rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a)) ? 'readonly' : 'other';
  if (sub === 'worktree') return rest[0] === 'list' ? 'readonly' : 'other';
  if (sub === 'fetch') return 'other';
  return 'other';
}

function classifyPkgManager(name: string, args: string[]): CommandClass {
  const sub = args[0];
  if (sub === undefined) return 'other';
  if (args.length === 1 && VERSION_FLAGS.has(sub)) return 'readonly';
  if (['ls', 'list', 'why', 'root', 'bin', 'prefix'].includes(sub)) return 'readonly';
  if (sub === 'config' && (args[1] === 'get' || args[1] === 'list')) return 'readonly';
  if (sub === 'test' || sub === 't' || sub === 'tst') return 'safe';
  if (sub === 'run' || sub === 'run-script') {
    const script = args[1];
    return script !== undefined && SAFE_SCRIPTS.test(script) ? 'safe' : 'other';
  }
  // pnpm / yarn / bun 允许省略 run
  if (name !== 'npm' && SAFE_SCRIPTS.test(sub)) return 'safe';
  if ((name === 'pnpm' || name === 'yarn') && (sub === 'tsc' || sub === 'vitest' || sub === 'eslint')) return 'safe';
  return 'other';
}

/**
 * 对去掉包装后的 argv 分类：
 *  - readonly：只读，plan 模式也允许
 *  - safe：常见安全开发命令（测试、lint、构建），auto 模式自动允许
 *  - other：需要按模式询问
 */
export function classifyCommand(rawArgv: string[]): CommandClass {
  const stripped = stripWrappers(rawArgv);
  // sudo 提权、前置环境变量（PATH=、NODE_OPTIONS= 等可改变行为）一律不视为安全
  if (stripped.wrappers.some((w) => w === 'sudo' || w === 'doas' || w === 'exec')) return 'other';
  if (stripped.assignments.length > 0) return 'other';
  const argv = stripped.argv;
  const first = argv[0];
  if (first === undefined) return 'readonly';
  // 带路径的可执行文件（./evil）或变量（$CMD）无法判定
  if (/[\\/$]/.test(first)) return 'other';
  const name = commandName(first);
  const args = argv.slice(1);

  if (READONLY_COMMANDS.has(name)) {
    if (name === 'tree' && args.some((a) => a === '-o')) return 'other';
    return 'readonly';
  }
  if (name === 'sort' || name === 'sort-object') return args.some((a) => a === '-o' || a.startsWith('--output')) ? 'other' : 'readonly';
  if (name === 'find') {
    const dangerous = args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
    return dangerous ? 'other' : 'readonly';
  }
  if (name === 'env' || name === 'set') return args.length === 0 ? 'readonly' : 'other';
  if (name === 'git') return classifyGit(args);
  if (PKG_MANAGERS.has(name)) return classifyPkgManager(name, args);
  if (TOOLCHAINS.has(name) && args.length === 1 && VERSION_FLAGS.has(args[0]!)) return 'readonly';

  // 安全开发命令：只在工作区内读写
  if (name === 'tsc') return args.includes('--watch') || args.includes('-w') ? 'other' : 'safe';
  if (name === 'vitest') return args[0] === 'run' || args.includes('--run') ? 'safe' : 'other';
  if (name === 'jest' || name === 'pytest' || name === 'eslint' || name === 'prettier') return 'safe';
  // 运行项目里的测试文件与 `npm test` 风险等价，auto 模式下不应每次打断用户；
  // 任意脚本与 -e / -p（模型临场写的代码）仍需确认
  if (name === 'node') {
    if (args[0] === '--test' || args[0] === '--check' || args[0] === '-c') return 'safe';
    const first = args[0];
    const testFile = /^(\.\/)?([\w@-]+\/)*([\w.-]+\.(test|spec)\.(m?js|cjs|ts|mts)|(tests?|__tests__)\/[\w./-]+\.(m?js|cjs|ts|mts))$/;
    if (first !== undefined && args.length === 1 && !first.includes('..') && testFile.test(first)) return 'safe';
  }
  if (name === 'cargo') return ['build', 'test', 'check', 'clippy', 'fmt', 'doc', 'tree', 'metadata'].includes(args[0] ?? '') ? 'safe' : 'other';
  if (name === 'go') return ['build', 'test', 'vet', 'fmt', 'list', 'env', 'doc'].includes(args[0] ?? '') ? 'safe' : 'other';
  if ((name === 'python' || name === 'python3' || name === 'py') && args[0] === '-m' && ['pytest', 'unittest', 'mypy', 'ruff', 'black', 'flake8'].includes(args[1] ?? '')) return 'safe';
  if (name === 'ruff' || name === 'mypy' || name === 'black' || name === 'flake8') return 'safe';
  if (name === 'dotnet') return ['build', 'test', '--info', '--list-sdks'].includes(args[0] ?? '') ? 'safe' : 'other';
  return 'other';
}
