// 测试用的极小开发服务器：监听 PORT，子进程用来验证停止时整个进程树都结束
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

if (process.argv.includes('--crash')) {
  console.error('缺少依赖');
  process.exit(3);
}
if (process.argv.includes('--silent')) {
  setInterval(() => {}, 1000);
} else {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  createServer((_req, res) => res.end('ok')).listen(Number(process.env.PORT), '127.0.0.1', () => {
    console.log(`\x1b[32mready\x1b[0m port=${process.env.PORT} child=${child.pid} args=${JSON.stringify(process.argv.slice(2))} secret=${process.env.HUAYE_TEST_TOKEN ?? 'none'}`);
  });
}
