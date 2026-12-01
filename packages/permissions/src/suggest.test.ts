import { describe, expect, it } from 'vitest';
import type { ActionDescriptor } from '@huaye/shared';
import { suggestPattern } from './suggest';

const sh = (command: string): ActionDescriptor => ({ tool: 'shell', kind: 'execute', summary: '', command });
const lin = { platform: 'linux' as const, homeDir: '/home/alice' };
const win = { platform: 'win32' as const, homeDir: 'C:\\Users\\alice' };

describe('suggestPattern', () => {
  it('命令取前两个词 + *', () => {
    expect(suggestPattern(sh('git status --short'), '/p')).toBe('Shell(git status*)');
    expect(suggestPattern(sh('npm install lodash'), '/p')).toBe('Shell(npm install*)');
    expect(suggestPattern(sh('ls -la src'), '/p')).toBe('Shell(ls -la*)');
  });
  it('npm run / python -m 取三个词', () => {
    expect(suggestPattern(sh('npm run build -- --prod'), '/p')).toBe('Shell(npm run build*)');
    expect(suggestPattern(sh('pnpm run test:unit'), '/p')).toBe('Shell(pnpm run test:unit*)');
    expect(suggestPattern(sh('python -m pytest tests/'), '/p')).toBe('Shell(python -m pytest*)');
  });
  it('遇到路径参数提前截断', () => {
    expect(suggestPattern(sh('cat src/a.ts'), '/p')).toBe('Shell(cat*)');
  });
  it('解释器只给精确匹配，避免放行任意代码', () => {
    expect(suggestPattern(sh('node scripts/build.js'), '/p')).toBe('Shell(node scripts/build.js)');
  });
  it('多个子命令以第一个为准，去掉包装', () => {
    expect(suggestPattern(sh('npm run build && npm test'), '/p')).toBe('Shell(npm run build*)');
    expect(suggestPattern(sh('nohup git fetch origin'), '/p')).toBe('Shell(git fetch*)');
  });
  it('写文件给目录级规则', () => {
    const a: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['/p/src/components/a.tsx'] };
    expect(suggestPattern(a, '/p', lin)).toBe('Write(src/components/**)');
    const root: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['/p/package.json'] };
    expect(suggestPattern(root, '/p', lin)).toBe('Write(package.json)');
  });
  it('Windows 路径生成 / 分隔的相对规则', () => {
    const a: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['D:\\Proj\\src\\lib\\a.ts'] };
    expect(suggestPattern(a, 'd:\\proj', win)).toBe('Write(src/lib/**)');
  });
  it('工作区外给绝对目录规则', () => {
    const a: ActionDescriptor = { tool: 'write_file', kind: 'write', summary: '', paths: ['/tmp/out/a.txt'] };
    expect(suggestPattern(a, '/p', lin)).toBe('Write(/tmp/out/**)');
    const r: ActionDescriptor = { tool: 'read_file', kind: 'read', summary: '', paths: ['/opt/data/x.csv'] };
    expect(suggestPattern(r, null, lin)).toBe('Read(/opt/data/**)');
  });
  it('网络与其他工具', () => {
    expect(suggestPattern({ tool: 'web_fetch', kind: 'network', summary: '', hosts: ['https://api.github.com/x'] }, null)).toBe('Network(api.github.com)');
    expect(suggestPattern({ tool: 'image_generate', kind: 'generate', summary: '' }, null)).toBe('Tool(image_generate)');
  });
});
