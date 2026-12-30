import { spawnSync } from 'node:child_process';
import type { ElectronApplication } from '@playwright/test';

/**
 * 关掉被测应用。终端还开着时 app.close() 可能一直不返回，所以只等 5 秒，然后连同子进程一起结束。
 * 只结束主进程的话，它启动的终端和渲染进程可能还握着输出管道，Playwright 收尾时会一直等。
 * Windows arm64 的 CI 上出现过一次：4 条用例全过，却因为「Worker teardown timeout」判失败；
 * 没能重现，按上面的推测处理。
 */
export async function closeApp(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return;
  const proc = app.process();
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5_000))]).catch(() => {});
  if (proc.exitCode !== null || proc.pid === undefined) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else proc.kill('SIGKILL');
}
