// 发布前检查 electron-builder 产出的 latest*.yml：其中引用的每个文件都要在产物目录里，且文件名不含空格。
// 为什么需要：上传到 GitHub Releases 时空格会被改成点，而 electron-updater 按 yml 里的名字（空格换成短横线）下载，
// 名字对不上时，已安装的用户能发现新版本却下载 404。v0.1.0 就踩过这个坑（M6-10）。
// 用法：node scripts/check-update-manifest.mjs [产物目录]，默认 apps/desktop/release/<版本>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** latest*.yml 是 electron-builder 生成的固定格式，只需取出 url / path 两个字段，不必引入 YAML 解析器 */
export function manifestRefs(text) {
  const refs = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:-\s+)?(?:url|path):\s*(.+?)\s*$/.exec(line);
    if (m) refs.push(m[1].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return [...new Set(refs)];
}

/** 返回问题列表；空数组表示通过 */
export function checkUpdateManifests(dir) {
  if (!existsSync(dir)) return [`产物目录不存在：${dir}`];
  const manifests = readdirSync(dir).filter((f) => /^latest.*\.yml$/.test(f));
  if (manifests.length === 0) return [`${dir} 下没有 latest*.yml`];
  const problems = [];
  for (const name of manifests) {
    const refs = manifestRefs(readFileSync(join(dir, name), 'utf8'));
    if (refs.length === 0) problems.push(`${name}：没有找到任何 url / path`);
    for (const ref of refs) {
      if (/\s/.test(ref))
        problems.push(`${name}：「${ref}」含空格，上传 GitHub 后文件名会变，自动更新会 404`);
      if (!existsSync(join(dir, ref))) problems.push(`${name}：引用的「${ref}」不在产物目录里`);
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { version } = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
  const dir = process.argv[2] ?? join(root, 'apps', 'desktop', 'release', version);
  const problems = checkUpdateManifests(dir);
  if (problems.length > 0) {
    console.error(`更新清单检查失败（${dir}）：\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`更新清单检查通过：${dir}`);
}
