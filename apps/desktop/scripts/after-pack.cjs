// electron-builder afterPack：在签名之前修正打包产物里原生辅助程序的可执行位。
// node-pty 在 macOS / Linux 通过 spawn-helper 启动 shell，缺少 x 位会报 posix_spawnp failed；
// 在 Windows 上安装的 node_modules 不保留 POSIX 权限，交叉打包或某些 tarball 解压后都会丢失。
const fs = require('node:fs');
const path = require('node:path');

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === 'spawn-helper') out.push(p);
  }
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') return;
  const found = [];
  walk(context.appOutDir, found);
  for (const f of found) fs.chmodSync(f, 0o755);
  console.log(`  • afterPack: chmod 755 ${found.length} spawn-helper`);
};
