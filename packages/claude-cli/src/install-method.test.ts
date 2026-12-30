import { describe, expect, it } from 'vitest';
import { CLI_INSTALL_COMMAND, cliUpdateCommand, installMethodOf, type CliInstallMethod } from './install-method';

const WIN_HOME = 'C:\\Users\\me';

describe('installMethodOf', () => {
  it.each<[string, CliInstallMethod]>([
    ['C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', 'npm'],
    ['c:/users/ME/appdata/roaming/NPM/Node_Modules/@Anthropic-AI/Claude-Code/bin/claude.exe', 'npm'],
    ['C:\\Users\\me\\.local\\bin\\claude.exe', 'native'],
    ['c:/USERS/me/.Local/bin/CLAUDE.EXE', 'native'],
    ['C:\\Users\\me\\.local\\share\\claude\\versions\\2.1.358\\claude.exe', 'native'],
    ['C:\\Users\\me\\.claude\\local\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', 'native'],
    ['C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_x\\claude.exe', 'winget'],
    ['C:/Users/me/AppData/Local/microsoft/winget/Links/claude.exe', 'winget'],
    // 为所有用户安装时不在 Microsoft 目录下
    ['C:\\Program Files\\WinGet\\Packages\\Anthropic.ClaudeCode_x\\claude.exe', 'winget'],
    ['C:\\Users\\other\\.local\\bin\\claude.exe', 'unknown'],
    ['D:\\tools\\claude.exe', 'unknown'],
  ])('Windows：%s → %s', (file, method) => {
    expect(installMethodOf(file, 'win32', WIN_HOME)).toBe(method);
    expect(installMethodOf(file, 'win32', 'C:/Users/me/')).toBe(method);
  });

  it.each<[NodeJS.Platform, string, string, CliInstallMethod]>([
    ['darwin', '/Users/me', '/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', 'npm'],
    ['darwin', '/Users/me', '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'npm'],
    ['darwin', '/Users/me', '/opt/homebrew/Caskroom/claude-code/2.1.358/claude', 'homebrew'],
    ['darwin', '/Users/me', '/usr/local/Caskroom/claude-code/2.1.358/claude', 'homebrew'],
    ['darwin', '/Users/me', '/usr/local/Cellar/claude-code/2.1.358/bin/claude', 'homebrew'],
    ['darwin', '/Users/me', '/Users/me/.local/share/claude/versions/2.1.358', 'native'],
    ['linux', '/home/me', '/home/linuxbrew/.linuxbrew/Caskroom/claude-code/2.1.358/claude', 'homebrew'],
    ['linux', '/home/me', '/home/me/.local/bin/claude', 'native'],
    ['linux', '/home/me', '/home/me/.claude/local/node_modules/@anthropic-ai/claude-code/cli.js', 'native'],
    ['linux', '/home/me', '/home/me/.nvm/versions/node/v22.0.0/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'npm'],
    ['linux', '/home/me', '/usr/bin/claude', 'unknown'],
    // 名字相近的包和目录不能算
    ['linux', '/home/me', '/usr/lib/node_modules/@anthropic-ai/claude-code-extra/cli.js', 'unknown'],
    ['linux', '/home/me', '/home/me/.local/share/claude-old/claude', 'unknown'],
  ])('%s（主目录 %s）：%s → %s', (platform, home, file, method) => {
    expect(installMethodOf(file, platform, home)).toBe(method);
  });
});

it('手动更新命令按安装方式给出', () => {
  expect(cliUpdateCommand('npm')).toBe('npm install -g @anthropic-ai/claude-code@latest');
  expect(cliUpdateCommand('homebrew')).toBe('brew upgrade claude-code');
  expect(cliUpdateCommand('winget')).toBe('winget upgrade Anthropic.ClaudeCode');
  expect(cliUpdateCommand('native')).toBe('claude update');
  expect(cliUpdateCommand('unknown')).toBe('claude update');
  expect(CLI_INSTALL_COMMAND).toBe('npm install -g @anthropic-ai/claude-code');
});
