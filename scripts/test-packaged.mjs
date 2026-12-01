// 找到当前平台 electron-builder 产出的应用（`pnpm dist` 或 `electron-builder --dir`），再跑 e2e/packaged.spec.ts。
// 也可直接设置 HUAYE_PACKAGED_APP 指向可执行文件。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps', 'desktop');
const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const out = join(desktop, 'release', version);
const name = 'HuaYe Agent';

const candidates =
  {
    win32: [join(out, process.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked', `${name}.exe`)],
    darwin: [process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'mac-universal'].map((d) =>
      join(out, d, `${name}.app`, 'Contents', 'MacOS', name),
    ),
    linux: [join(out, 'linux-unpacked', 'huaye-agent'), join(out, 'linux-unpacked', name)],
  }[process.platform] ?? [];

const exe = process.env.HUAYE_PACKAGED_APP || candidates.find((p) => existsSync(p));
if (!exe) {
  console.error(
    `没有找到打包产物，先执行 pnpm dist（或 electron-builder --dir）。查找过：\n  ${candidates.join('\n  ')}`,
  );
  process.exit(1);
}
console.log(`packaged app: ${exe}`);
const r = spawnSync(
  'pnpm',
  ['exec', 'playwright', 'test', 'e2e/packaged.spec.ts', ...process.argv.slice(2)],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, HUAYE_PACKAGED_APP: exe },
  },
);
process.exit(r.status ?? 1);
