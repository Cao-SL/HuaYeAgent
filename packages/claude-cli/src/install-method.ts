/** Claude CLI 是怎么装上的。unknown：能用，但认不出来源 */
export type CliInstallMethod = 'npm' | 'native' | 'homebrew' | 'winget' | 'unknown';

const HOMEBREW_DIRS = ['/opt/homebrew/', '/usr/local/Caskroom/', '/usr/local/Cellar/', '/home/linuxbrew/'];

/** 按可执行文件的位置判断安装方式。realPath 要先解析符号链接：PATH 里的往往只是一个链接，看不出来源。 */
export function installMethodOf(realPath: string, platform: NodeJS.Platform, home: string): CliInstallMethod {
  const win = platform === 'win32';
  // POSIX 上反斜杠是合法的文件名字符，大小写也可能有区别，不能一起归一
  const normalize = (p: string) => (win ? p.replaceAll('\\', '/').toLowerCase() : p);
  const file = normalize(realPath);
  const root = normalize(home).replace(/\/+$/, '');

  // 官方早期的安装位置，里面也是 node_modules；要先于 npm 判断，否则会让用户再全局装一份
  if (file.startsWith(`${root}/.claude/local/`)) return 'native';
  // 先于 Homebrew：用 Homebrew 装的 Node 时，npm 的全局目录也在 /opt/homebrew 下
  if (file.includes('/node_modules/@anthropic-ai/claude-code/')) return 'npm';
  if (win && file.includes('/winget/')) return 'winget';
  if (!win && HOMEBREW_DIRS.some((d) => file.startsWith(d))) return 'homebrew';
  if (file === `${root}/.local/bin/claude${win ? '.exe' : ''}` || file.startsWith(`${root}/.local/share/claude/`)) return 'native';
  return 'unknown';
}

/** 走 npm 而不是官方脚本：脚本托管在 claude.ai，部分网络访问不到 */
export const CLI_INSTALL_COMMAND = 'npm install -g @anthropic-ai/claude-code';

const UPDATE_COMMANDS: Record<CliInstallMethod, string> = {
  npm: 'npm install -g @anthropic-ai/claude-code@latest',
  homebrew: 'brew upgrade claude-code',
  winget: 'winget upgrade Anthropic.ClaudeCode',
  native: 'claude update',
  unknown: 'claude update',
};

/** 让用户自己在终端里执行的更新命令 */
export function cliUpdateCommand(method: CliInstallMethod): string {
  return UPDATE_COMMANDS[method];
}
