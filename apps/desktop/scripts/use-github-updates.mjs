// 没有自建更新服务器时，让安装包改从 GitHub Releases 检查更新（只在 CI 的临时检出里改写配置）。
// 用法：node scripts/use-github-updates.mjs <owner/repo>，在 apps/desktop 目录下执行。
// 注意：electron-updater 的 github 源只能读公开仓库里已发布（非草稿）的 Release。
import { readFileSync, writeFileSync } from 'node:fs';

const slug = process.argv[2] ?? '';
const m = /^([\w.-]+)\/([\w.-]+)$/.exec(slug);
if (!m) {
  console.error(`需要 owner/repo 形式的仓库名，收到：${slug || '（空）'}`);
  process.exit(1);
}
const file = 'electron-builder.yml';
const src = readFileSync(file, 'utf8');
const block = /^publish:\r?\n(?:[ \t]+.*\r?\n?)+/m;
if (!block.test(src)) {
  console.error(`${file} 中没有找到 publish 配置块`);
  process.exit(1);
}
writeFileSync(file, src.replace(block, `publish:\n  provider: github\n  owner: ${m[1]}\n  repo: ${m[2]}\n`));
console.log(`更新源改为 GitHub Releases：${m[1]}/${m[2]}`);
