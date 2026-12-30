// 发布前检查 electron-builder 产出的 latest*.yml：其中引用的每个文件都要在产物目录里，文件名不含空格，
// 并且目录里的每个安装包都被某份清单引用。
// 为什么需要：上传到 GitHub Releases 时空格会被改成点，而 electron-updater 按 yml 里的名字（空格换成短横线）下载，
// 名字对不上时，已安装的用户能发现新版本却下载 404。v0.1.0 就踩过这个坑（M6-10）。
// 最后一条是 0.3.1 发现的：更新地址里带 ${arch} 时，各架构的清单写到同一个文件互相覆盖，只剩最后一个架构，
// 其它架构的用户会下载到装不上的安装包。引用的文件都在，所以前两条查不出来。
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
  const referenced = new Set();
  for (const name of manifests) {
    const refs = manifestRefs(readFileSync(join(dir, name), 'utf8'));
    for (const ref of refs) referenced.add(ref);
    if (refs.length === 0) problems.push(`${name}：没有找到任何 url / path`);
    for (const ref of refs) {
      if (/\s/.test(ref))
        problems.push(`${name}：「${ref}」含空格，上传 GitHub 后文件名会变，自动更新会 404`);
      if (!existsSync(join(dir, ref))) problems.push(`${name}：引用的「${ref}」不在产物目录里`);
    }
  }
  // 自动更新下载的是 NSIS 安装包和 mac 的 zip；dmg 只供手动下载，不要求出现在清单里
  for (const file of readdirSync(dir).filter((f) => /-setup\.exe$|-mac\.zip$/.test(f))) {
    if (!referenced.has(file))
      problems.push(`「${file}」没有被任何 latest*.yml 引用：清单可能被另一个架构的覆盖了，这个架构的用户会更新到别的架构的安装包`);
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
