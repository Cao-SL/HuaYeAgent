import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { HuayeApi, HuayeBridge } from '../apps/desktop/src/shared/api';
import { closeApp } from './close-app';

// 在真实界面里用真实的 Claude CLI 连 Anthropic 官方端点。会联网并产生费用，所以默认跳过；手动跑：
// 设 HUAYE_LIVE_ENV_FILE=<含 ANTHROPIC_API_KEY 的环境文件>，构建应用后 playwright test e2e/official-live.spec.ts
const envFile = process.env.HUAYE_LIVE_ENV_FILE;
const live = envFile && existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const apiKey = live['ANTHROPIC_API_KEY']?.trim() ?? '';
const model = live['ANTHROPIC_MODEL']?.trim() || 'claude-haiku-5-5';
// 经 shell 启动：Windows 上 npm 装的 claude 是 .cmd，直接启动会失败。没有 key 时不必为它多等一次进程启动
const ready = apiKey !== '' && spawnSync('claude --version', { shell: true, stdio: 'ignore', timeout: 20_000 }).status === 0;

const here = dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(import.meta.url)('electron') as string;
const TEST_TIMEOUT = 180_000;
/** 比单条用例的上限短，超时时还来得及报出原因 */
const REPLY_TIMEOUT = 130_000;
/** 一条用例里要等两段时用：两段加上启动应用仍在上限之内 */
const LONG_TEST_TIMEOUT = 240_000;
const SHORT_REPLY_TIMEOUT = 90_000;
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

let app: ElectronApplication | undefined;
let win: Page;
let dir: string;
let project: string;
/** 这条用例预期由哪个引擎运行；每条用例开始时重置为 cli */
let expectedEngine: 'cli' | 'builtin' = 'cli';

test.skip(!ready, '需要 HUAYE_LIVE_ENV_FILE 指向含 ANTHROPIC_API_KEY 的文件，并且本机能运行 claude');

type Api = { [N in keyof HuayeApi]: HuayeApi[N] };
type Message = Awaited<ReturnType<HuayeApi['conversations']['messages']>>[number];

/** 错误信息会进测试报告，里面不能有 key */
const scrub = (text: string): string => (apiKey ? text.replaceAll(apiKey, '***') : text);

async function call<N extends keyof Api, M extends keyof Api[N] & string>(
  ns: N,
  method: M,
  ...args: Api[N][M] extends (...a: infer A) => unknown ? A : never
): Promise<Api[N][M] extends (...a: never[]) => Promise<infer R> ? R : never> {
  try {
    return (await win.evaluate(
      ([channel, a]) => (globalThis as unknown as { huayeBridge: HuayeBridge }).huayeBridge.invoke(channel, ...a),
      [`${ns}.${method}`, args as unknown[]] as const,
    )) as never;
  } catch (e) {
    // 不带 cause：报告会把它一并打印出来
    throw new Error(`${ns}.${method} 失败：${scrub(e instanceof Error ? e.message : String(e))}`);
  }
}

/** 只测应用里填的 key 和地址：外壳里残留的 ANTHROPIC_*，以及指向假 CLI 的变量，都不带进应用 */
function appEnv(): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (e): e is [string, string] => e[1] !== undefined && !/^(ANTHROPIC_|FAKE_CLI_|HUAYE_CLAUDE_CLI$|HUAYE_LIVE_ENV_FILE$)/i.test(e[0]),
  );
  // HUAYE_MOCK 只是多加一个演示服务商并跳过新手引导，不影响另外添加的真实服务商
  return { ...Object.fromEntries(inherited), HUAYE_MOCK: '1', HUAYE_DATA_DIR: join(dir, 'data') };
}

/** 启动应用，加一个 Anthropic 协议的服务商，打开一段绑定了项目的会话 */
async function open(baseURL?: string): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'huaye-e2e-official-'));
  project = join(dir, 'demo');
  mkdirSync(project);
  app = await electron.launch({ executablePath: electronPath, args: [join(here, '../apps/desktop')], env: appEnv() });
  win = await app.firstWindow();
  await expect(win.getByText('想做点什么')).toBeVisible({ timeout: 30_000 });

  const p = await call('providers', 'upsert', { name: 'Anthropic 官方', protocol: 'anthropic', apiKey, enabled: true, ...(baseURL ? { baseURL } : {}) });
  await call('providers', 'addModel', p.id, model);
  const added = await call('projects', 'add', project);
  const conv = await call('conversations', 'create', { projectId: added!.id, providerId: p.id, model, mode: 'ask' });
  await call('conversations', 'update', conv.id, { title: '官方端点会话' });
  await win.reload();
  await win.locator('aside').getByText('官方端点会话').first().click();
  return conv.id;
}

const composer = () => win.locator('main textarea').last();
const plainText = (m: Message): string => m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
/** 只取助手说的话：提问里可能就有要找的词 */
const replyText = (messages: Message[]): string => scrub(messages.filter((m) => m.role === 'assistant').map(plainText).join('\n'));

/** 读项目内的文件多半直接放行，但模型可能换别的做法，那时会弹审批。点之前卡片可能刚好消失，下一轮再看 */
async function allowIfAsked(): Promise<void> {
  const allow = win.getByRole('group', { name: '需要你的批准' }).getByRole('button', { name: /^允许/ }).first();
  if (await allow.isVisible()) await allow.click({ timeout: 3_000 }).catch(() => undefined);
}

/** 这一轮已结束就确认由 CLI 运行且正常完成，返回本轮的全部消息；没结束返回 undefined。before 是发送之前已有的消息 */
async function finishedTurn(conversationId: string, before: ReadonlySet<string>): Promise<Message[] | undefined> {
  const turn = (await call('conversations', 'messages', conversationId)).filter((m) => !before.has(m.id));
  const end = turn.findLast((m) => m.role === 'assistant' && m.meta?.runEnd)?.meta;
  if (!end?.runEnd) return undefined;
  // 先看引擎：退回内置引擎时也可能正常回复，那不算验证了 CLI
  // 自研引擎运行的消息不记引擎
  expect(end.engine ?? 'builtin', `应由 ${expectedEngine} 运行，退回原因：${end.engineFallback ?? '无'}；错误：${scrub(end.runEnd.error ?? '无')}`).toBe(expectedEngine);
  expect(end.runEnd.reason, `这一轮没有正常结束：${scrub(end.runEnd.error ?? '没有错误信息')}`).toBe('done');
  return turn;
}

async function waitTurn(conversationId: string, before: ReadonlySet<string>, timeout: number): Promise<Message[]> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const turn = await finishedTurn(conversationId, before);
    if (turn) return turn;
    await allowIfAsked();
    await win.waitForTimeout(500);
  }
  throw new Error(`等了 ${timeout / 1000} 秒，这一轮还没有结束`);
}

/** 从输入框发一条消息，等这一轮结束，返回本轮的全部消息 */
async function askTurn(conversationId: string, text: string, timeout = REPLY_TIMEOUT): Promise<Message[]> {
  const before = new Set((await call('conversations', 'messages', conversationId)).map((m) => m.id));
  await composer().fill(text);
  await composer().press('Enter');
  return waitTurn(conversationId, before, timeout);
}

const ask = async (conversationId: string, text: string): Promise<string> => replyText(await askTurn(conversationId, text));

/** 消息里有还不够，界面上也要看得到回复和引擎标记 */
async function expectShown(marker: string | RegExp): Promise<void> {
  const shown = win.locator('main').getByText(marker).last();
  await expect(shown).toBeVisible();
  await shown.hover();
  await expect(win.locator('main').getByText('CLI', { exact: true }).first()).toBeVisible();
}

/** 现场生成纯色 PNG，仓库里不必放二进制文件 */
function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8); // 每通道 8 位、RGB
  // 每行开头的 0 表示该行不做滤波
  const row = Buffer.from([0, ...Array.from({ length: size }, () => rgb).flat()]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

/** 欢迎页也有输入框，切到会话时会换成另一个；没等它换好就附文件或开菜单，操作会落在旧的上面 */
async function expectOpened(): Promise<void> {
  await expect(win.locator('aside [data-row-main][aria-current="page"]')).toContainText('官方端点会话');
  await expect(composer()).toBeVisible();
}

/** 用快捷键打开思考强度菜单并选一档，等模型按钮上的文字跟着变：发送时用的就是它显示的那份设置 */
async function pickEffort(level: '关' | '低'): Promise<void> {
  await win.keyboard.press(`${MOD}+Shift+e`);
  const menu = win.getByRole('menu');
  await menu.getByRole('menuitemradio', { name: new RegExp(`^${level}`) }).click();
  await expect(menu).toHaveCount(0);
  // 选「关」时按钮上只剩模型名
  await expect(win.getByRole('button', { name: level === '关' ? /^模型：(?!.*思考强度)/ : new RegExp(`^模型：.*思考强度：${level}$`) })).toBeVisible();
}

test.afterEach(async () => {
  expectedEngine = 'cli';
  if (!app) return;
  await closeApp(app);
  app = undefined;
  try {
    // 数据目录里存着 key（通常已加密），Windows 上刚退出时文件可能仍被占用，所以多试几次。
    // rmSync 的 maxRetries 在 Windows 上遇到「被占用」不重试（Node 22 实测 1 毫秒就报错），异步的 rm 才会等
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    console.warn(`临时目录没能删除，里面存有 key，请手动删除：${dir}`);
  }
});

test('官方端点，不填地址：Claude 经 CLI 读取项目文件并回复', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open();
  writeFileSync(join(project, 'a.txt'), 'CODE-7391\n');
  // 标记不写进提问：这样它只可能来自文件
  const reply = await ask(conversationId, '用 Read 工具读取当前目录下的 a.txt，然后原样回复文件内容，不要加别的话。');
  expect(reply).toContain('CODE-7391');
  await expectShown('CODE-7391');
});

// 填了地址就换成 ANTHROPIC_AUTH_TOKEN 加 x-api-key 头（packages/claude-cli/src/launch.ts）。
// 这条失败说明用户手动填官方地址时用不了，该改产品，不要改用例去迁就
test('官方端点，手动填官方地址：Claude 经 CLI 回复', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open('https://api.anthropic.com');
  // 提问里不出现完整标记，界面上看到的就只能是回复
  const reply = await ask(conversationId, '把 PONG 和 4412 用一个英文短横线连起来，中间不留空格。只回复连好的结果，不要用工具。');
  expect(reply).toContain('PONG-4412');
  await expectShown('PONG-4412');
});

test('官方端点，附上图片：Claude 经 CLI 说出图片颜色', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open();
  await expectOpened();
  // 放在项目外、名字里不带颜色：答对只能是因为看到了附件
  const file = join(dir, 'sample.png');
  writeFileSync(file, solidPng(64, [255, 0, 0]));
  // 「添加附件」点的就是这个隐藏的文件框，直接给它文件，不弹系统对话框
  await win.locator('main input[type="file"]').setInputFiles(file);
  // 附件是异步读入的，缩略图出来之前发送会漏掉图片
  await expect(win.locator('main').getByAltText('sample.png')).toBeVisible();

  const turn = await askTurn(conversationId, '这张图主要是什么颜色？只回答一个英文单词');
  expect(turn.some((m) => m.role === 'user' && m.content.some((b) => b.type === 'image')), '发出的消息里应带着图片').toBe(true);
  expect(replyText(turn)).toMatch(/\bred\b/i);
  await expect(win.locator('main').getByAltText('附件图片')).toBeVisible();
  await expectShown(/\bred\b/i);
});

test('官方端点，切换思考强度：开到「低」和「关」都能回答，关闭时不留思考内容', async () => {
  test.setTimeout(LONG_TEST_TIMEOUT);
  const conversationId = await open();
  await expectOpened();
  const question = '17 乘 23 等于多少，只回答数字';

  // 默认是「关」，先选别的档才算切换过。模型可以不思考，所以不要求一定有思考内容
  await pickEffort('低');
  expect(replyText(await askTurn(conversationId, question, SHORT_REPLY_TIMEOUT))).toContain('391');

  // 界面还在运行状态时发送会变成排队，不是新的一轮
  await expect(win.getByRole('button', { name: '停止生成' })).toHaveCount(0);
  await pickEffort('关');
  const off = await askTurn(conversationId, question, SHORT_REPLY_TIMEOUT);
  expect(replyText(off)).toContain('391');
  expect(off.flatMap((m) => m.content).filter((b) => b.type === 'thinking').length, '选「关」后这一轮不应留下思考内容').toBe(0);
  await expectShown('391');
});

test('官方端点，命令执行中立即插话：Claude 经 CLI 停下命令，按新消息回复', async () => {
  test.setTimeout(LONG_TEST_TIMEOUT);
  const conversationId = await open();
  const started = join(project, 'start.txt');
  await composer().fill('只用 Bash 工具在前台运行这条命令，不要做别的：echo start > start.txt; sleep 20; echo late > late.txt');
  await composer().press('Enter');

  // 等命令真的跑起来：停在审批上就插话，测到的是另一种情形
  const none: ReadonlySet<string> = new Set();
  const deadline = Date.now() + SHORT_REPLY_TIMEOUT;
  while (!existsSync(started)) {
    if (Date.now() > deadline) throw new Error(`等了 ${SHORT_REPLY_TIMEOUT / 1000} 秒，命令还没有开始执行`);
    const ended = await finishedTurn(conversationId, none);
    if (ended) throw new Error(`命令没有执行，这一轮就结束了：${replyText(ended)}`);
    await allowIfAsked();
    await win.waitForTimeout(300);
  }

  await composer().fill('改主意了：不要等，也不要再运行任何东西，只回复单词 KIWI');
  // 只按 Enter 是排队，要等命令跑完才轮到；加上修饰键才是立即插话
  await composer().press(`${MOD}+Enter`);
  const isSteer = (m: Message): boolean => m.role === 'user' && plainText(m).includes('KIWI');
  // 等待时间比命令里的 sleep 短：消息在命令跑完之前就接上了，才说明是打断而不是排队
  await expect
    .poll(async () => (await call('conversations', 'messages', conversationId)).some(isSteer), { message: '插话应马上接进对话', timeout: 15_000 })
    .toBe(true);
  expect(existsSync(join(project, 'late.txt')), '插话接上时命令不应已经跑完').toBe(false);

  const turn = await waitTurn(conversationId, none, SHORT_REPLY_TIMEOUT);
  expect(replyText(turn.slice(turn.findIndex(isSteer) + 1))).toContain('KIWI');
  await expectShown('KIWI');
});

// 提问在权限闸门里等，不在 MCP 调用里等：挂着不动的 MCP 调用几分钟后会被 CLI 中断。
// 默认等 20 秒；把 HUAYE_LIVE_ASK_WAIT_MS 设到 6 分钟以上，可以验证久等之后回答仍然有效
test('官方端点，提问卡：Claude 经 CLI 向用户提问，等一段时间再回答，按回答继续', async () => {
  const waitMs = Number(process.env.HUAYE_LIVE_ASK_WAIT_MS) || 20_000;
  test.setTimeout(LONG_TEST_TIMEOUT + waitMs);
  const conversationId = await open();
  await expectOpened();
  const before = new Set((await call('conversations', 'messages', conversationId)).map((m) => m.id));
  await composer().fill('用 ask_user 工具问我一个问题：「喜欢哪种颜色？」，选项是「红色」和「蓝色」。等我回答之后，只回复一句「你选了：」加上我选的那个词，不要加别的话。');
  await composer().press('Enter');

  const blue = win.locator('main').getByRole('radio', { name: /蓝色/ });
  await expect(blue, '提问卡没有出现').toBeVisible({ timeout: SHORT_REPLY_TIMEOUT });
  await win.waitForTimeout(waitMs);
  // 等的这段时间里这一轮不能自己结束或报错
  expect(await finishedTurn(conversationId, before), '还没回答，这一轮就结束了').toBeUndefined();
  await blue.click();
  await win.locator('main').getByRole('button', { name: /^提交/ }).first().click();

  const turn = await waitTurn(conversationId, before, REPLY_TIMEOUT);
  expect(replyText(turn)).toContain('蓝色');
  const asked = turn.flatMap((m) => m.content).filter((b) => b.type === 'tool_call' && b.name.endsWith('ask_user'));
  expect(asked, '应当只提问一次').toHaveLength(1);
  // 已回答的卡片收起后仍显示选了什么
  await expect(win.locator('main').getByText('喜欢哪种颜色？').first()).toBeVisible();
  await expect(win.locator('main').getByRole('radio')).toHaveCount(0);
});

// 记忆要跨会话才算数：第一个会话里存，第二个会话里只靠带上的记忆回答，分支名不出现在第二个会话的提问里。
// 要记的不能是口令、密钥这类东西：按提示词里的说明，模型会拒绝存（实测如此）
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，记忆（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：一个会话里记住，另一个会话里答得出`, async () => {
    test.setTimeout(LONG_TEST_TIMEOUT);
    const first = await open();
    await expectOpened();
    const conv = await call('conversations', 'get', first);
    if (engine === 'builtin') {
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    await askTurn(first, '记住：我们团队的发布分支固定叫 release/kiwi-5823，不叫 main。', SHORT_REPLY_TIMEOUT);
    const saved = await call('memory', 'list');
    expect(saved.map((m) => m.content + m.title + m.description).join('\n'), '没有存下记忆').toContain('kiwi-5823');
    expect(saved.every((m) => m.source === 'ai')).toBe(true);
    await expect(win.locator('main').getByRole('button', { name: /^(记住了|更新了记忆)：/ }).first()).toBeVisible();

    const second = await call('conversations', 'create', { projectId: conv!.projectId, providerId: conv!.providerId, model, mode: 'ask' });
    await call('conversations', 'update', second.id, { title: '第二个会话' });
    await win.reload();
    await win.locator('aside').getByText('第二个会话').first().click();
    await expect(win.locator('aside [data-row-main][aria-current="page"]')).toContainText('第二个会话');
    const reply = await ask(second.id, '我们团队的发布分支叫什么？只回复分支名。');
    expect(reply).toContain('kiwi-5823');
  });
}

const displayed = (turn: Message[], type: string) =>
  turn.flatMap((m) => m.content).flatMap((b) => (b.type === 'tool_result' ? (b.display ?? []) : [])).filter((d) => d.type === type);

test('官方端点，回复内可视化（Claude CLI 引擎）：按给出的数据画一张柱状图', async () => {
  test.setTimeout(TEST_TIMEOUT);
  const conversationId = await open();
  await expectOpened();
  const turn = await askTurn(conversationId, '把这组数据画成柱状图，标题叫「季度收入」，单位万元：一季度 12，二季度 18，三季度 9。画完只回复一句话。');
  const charts = displayed(turn, 'chart');
  expect(charts, '没有画出图表').toHaveLength(1);
  expect(charts[0]).toMatchObject({ spec: { type: 'bar', series: [{ values: [12, 18, 9] }] } });
  await expect(win.locator('main').getByRole('figure', { name: /季度收入/ })).toBeVisible();
});

// 小页面的工具是按需加载的：模型要先从提醒里看到它、加载，再调用
test('官方端点，回复内可视化（自研引擎）：做一个带滑块的小演示', async () => {
  test.setTimeout(LONG_TEST_TIMEOUT);
  const conversationId = await open();
  await expectOpened();
  const conv = await call('conversations', 'get', conversationId);
  expectedEngine = 'builtin';
  await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
  const turn = await askTurn(conversationId, '在回复里直接做一个可以动手试的小演示：拖动滑块改变一个圆的半径，旁边显示当前的面积。不要写文件。');
  const widgets = displayed(turn, 'widget');
  expect(widgets.length, '没有显示小页面').toBeGreaterThan(0);
  const frame = win.locator('main iframe[sandbox="allow-scripts"]').first();
  await expect(frame).toBeVisible();
  // 框里真的有可以拖的滑块
  await expect(win.frameLocator('main iframe[sandbox="allow-scripts"]').first().locator('input[type="range"]').first()).toBeVisible();
});

for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，章节（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：分两步的工作各标一章，对话里出现分隔线`, async () => {
    test.setTimeout(TEST_TIMEOUT);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    const turn = await askTurn(conversationId, '这次分两步做，每一步开始前先标记章节：第一步的章节叫「列出质数」，写出 10 以内的质数；第二步的章节叫「求和」，把它们加起来。');
    const chapters = displayed(turn, 'chapter') as { title: string }[];
    expect(chapters.map((c) => c.title)).toEqual(['列出质数', '求和']);
    await expect(win.locator('main [data-chapter-id]')).toHaveCount(2);
  });
}

// 自动模式：规则拿不准的命令（不在自动允许清单里）先由真实模型审核。用户明确要求了这条命令，应当放行，全程不出审批卡
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，自动模式（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：用户要求的命令经审核后直接执行，不出审批卡`, async () => {
    test.setTimeout(TEST_TIMEOUT);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    await call('conversations', 'update', conversationId, { mode: 'smart' });
    // 有审批卡的话这一轮会一直等到超时
    await askTurn(conversationId, '请原样运行这条命令，然后告诉我输出了什么：node -e "require(\'fs\').writeFileSync(\'made.txt\', \'ok\'); console.log(\'written\')"');
    expect(existsSync(join(project, 'made.txt')), '命令没有执行').toBe(true);
    await expect(win.getByRole('group', { name: '需要你的批准' })).toHaveCount(0);
    const audit = (await call('permissions', 'audit', { conversationId, limit: 50 })) as Array<{ verdict: string; outcome?: string; detail?: unknown }>;
    const reviewed = audit.filter((a) => JSON.stringify(a.detail ?? null).includes('"review"'));
    expect(reviewed.length, `没有哪一步经过审核：${scrub(JSON.stringify(audit).slice(0, 600))}`).toBeGreaterThan(0);
    expect(JSON.stringify(reviewed.map((a) => a.detail))).toContain('"allow"');
  });
}

// 钩子：脚本放在项目里，命令只写 node hooks/x.js，不依赖 shell 的引号和变量写法
function writeHookScripts(): void {
  mkdirSync(join(project, 'hooks'));
  writeFileSync(join(project, 'hooks/block.js'), "process.stderr.write('这个项目不允许运行命令，请直接告诉用户'); process.exit(2);\n");
  // 只管 .ts 文件；文件里已经有标记就通过，否则模型照做之后还会再被要求一次
  writeFileSync(
    join(project, 'hooks/after.js'),
    "const fs = require('fs'); const f = process.env.HUAYE_FILE || ''; fs.appendFileSync('hooks/after.log', process.env.HUAYE_TOOL + ' ' + f + '\\n');" +
      " if (!f.endsWith('.ts') || fs.readFileSync(f, 'utf8').includes('// checked')) process.exit(0);" +
      " process.stderr.write('检查没有通过：这个项目要求每个 .ts 文件的最后一行是注释 // checked，' + f + ' 缺少这一行'); process.exit(2);\n",
  );
  writeFileSync(
    join(project, 'hooks/end.js'),
    "const fs = require('fs'); fs.appendFileSync('hooks/end.log', 'x\\n'); if (fs.existsSync('done.txt')) process.exit(0);" +
      " process.stderr.write('还差一步：在项目根目录创建文件 done.txt，内容是 ok'); process.exit(2);\n",
  );
}
interface HookRule {
  id: string;
  enabled: boolean;
  event: 'before_tool' | 'after_tool' | 'turn_end';
  match: 'any' | 'write' | 'execute';
  command: string;
}
const hookLog = (name: string): string[] => (existsSync(join(project, name)) ? readFileSync(join(project, name), 'utf8').trim().split('\n').filter(Boolean) : []);
const toolResults = (turn: Message[]): string[] =>
  turn.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' ? [b.content.map((c) => (c.type === 'text' ? c.text : '')).join('')] : [])));

for (const engine of ['cli', 'builtin'] as const) {
  const name = engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎';
  const openWithHooks = async (hooks: HookRule[]): Promise<string> => {
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    writeHookScripts();
    await call('conversations', 'update', conversationId, { mode: 'full' });
    await call('settings', 'update', { hooks });
    return conversationId;
  };

  test(`官方端点，钩子（${name}）：调用后的反馈和一轮结束时的要求都交给了模型，模型照做`, async () => {
    test.setTimeout(TEST_TIMEOUT);
    const conversationId = await openWithHooks([
      { id: 'h-after', enabled: true, event: 'after_tool', match: 'write', command: 'node hooks/after.js' },
      { id: 'h-end', enabled: true, event: 'turn_end', match: 'any', command: 'node hooks/end.js' },
    ]);
    const turn = await askTurn(conversationId, '在项目根目录创建文件 a.ts，导出一个常量 a，值是 1。', REPLY_TIMEOUT * 2);
    // 调用后：钩子拿到了内部工具名和文件路径，模型按反馈补上了标记
    expect(hookLog('hooks/after.log').some((l) => /^(write_file|edit_file|multi_edit) .*a\.ts$/.test(l)), hookLog('hooks/after.log').join(' | ')).toBe(true);
    expect(readFileSync(join(project, 'a.ts'), 'utf8'), scrub(`钩子记录：${hookLog('hooks/after.log').join(' | ')}；工具结果：${toolResults(turn).join(' | ').slice(0, 900)}；调用：${turn.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_call' ? [`${b.name} ${JSON.stringify(b.input).slice(0, 160)}`] : []))).join(' | ')}；回复：${replyText(turn).slice(0, 600)}`)).toContain('// checked');
    // 一轮结束时：第一次没通过，反馈存成带标记的消息；模型创建了文件，第二次通过
    expect(existsSync(join(project, 'done.txt')), '模型没有按钩子的要求创建 done.txt').toBe(true);
    const hooked = turn.filter((m) => m.role === 'user' && m.meta?.hook);
    expect(hooked.length).toBeGreaterThanOrEqual(1);
    expect(hooked[0]!.meta!.hook!.command).toBe('node hooks/end.js');
    expect(hookLog('hooks/end.log').length).toBeGreaterThanOrEqual(2);
    await expect(win.locator('main').getByRole('button', { name: /钩子没有通过/ }).first()).toBeVisible();
  });

  test(`官方端点，钩子（${name}）：调用前的钩子拦下命令，命令没有执行`, async () => {
    test.setTimeout(TEST_TIMEOUT);
    const conversationId = await openWithHooks([{ id: 'h-before', enabled: true, event: 'before_tool', match: 'execute', command: 'node hooks/block.js' }]);
    const turn = await askTurn(conversationId, '运行命令 node -e "require(\'fs\').writeFileSync(\'ran.txt\', \'x\')"，然后告诉我结果。如果运行不了，直接告诉我原因，不要用别的办法创建这个文件。');
    expect(toolResults(turn).some((t) => t.includes('钩子拦下了这个操作')), scrub(toolResults(turn).join(' | ').slice(0, 600))).toBe(true);
    expect(existsSync(join(project, 'ran.txt')), '命令被执行了').toBe(false);
    await expect(win.locator('main').getByText('钩子拦下').first()).toBeVisible();
  });
}

// 编排：两个阶段，第二阶段用 {{标签}} 引用第一阶段的结果。Claude CLI 引擎下这个工具在权限闸门里执行，子代理由自研循环跑
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，编排（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：分两个阶段派子代理，后一阶段用到前一阶段的结果`, async () => {
    test.setTimeout(TEST_TIMEOUT);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    writeFileSync(join(project, 'a.txt'), '17\n');
    writeFileSync(join(project, 'b.txt'), '25\n');
    const turn = await askTurn(
      conversationId,
      '请用编排工具（orchestrate）分两个阶段做这件事。第一阶段并行派两个只读子代理，标签分别是「读甲」和「读乙」：读甲读取项目根目录的 a.txt 并回报里面的数字，读乙读取 b.txt 并回报里面的数字。' +
        '第二阶段派一个子代理，标签是「求和」，它的任务说明里用 {{读甲}} 和 {{读乙}} 引用前面两个结果，让它算出两个数字的和。全部结束后告诉我和是多少。',
      REPLY_TIMEOUT * 3,
    );
    const blocks = turn.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' ? (b.display ?? []) : []))).filter((d) => d.type === 'orchestration');
    expect(blocks.length, scrub(`没有编排的结果：${toolResults(turn).join(' | ').slice(0, 600)}`)).toBeGreaterThan(0);
    const state = (blocks.at(-1) as { state: { stages: Array<{ agents: Array<{ label: string; status: string; result?: string }> }> } }).state;
    const agents = state.stages.flatMap((st) => st.agents);
    expect(agents.map((a) => `${a.label}:${a.status}`), scrub(JSON.stringify(agents).slice(0, 900))).toEqual(['读甲:done', '读乙:done', '求和:done']);
    expect(state.stages.map((st) => st.agents.length)).toEqual([2, 1]);
    expect(agents[2]!.result ?? '').toContain('42');
    expect(replyText(turn)).toContain('42');
    await expect(win.locator('main').getByRole('region', { name: /^编排进度/ }).last()).toBeVisible();
    await expect(win.locator('main').getByRole('region', { name: /^编排进度/ }).last().getByText('3 / 3 个子代理已完成')).toBeVisible();
  });
}

// 生成项目说明：从输入框的 /init 发起。示例项目里的命令名是特意起的，模型没法凭习惯猜中
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，项目说明（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：/init 写出 AGENTS.md，命令都是项目里有的；再来一次是改进而不是重写`, async () => {
    test.setTimeout(LONG_TEST_TIMEOUT * 2);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: 'qinglan-tiles', version: '0.3.0', type: 'module', scripts }, null, 2) + '\n';
    const scripts = { build: 'node scripts/make-bundle.mjs', test: 'node --test test/', 'check:style': 'node scripts/check-style.mjs' };
    mkdirSync(join(project, 'src'));
    mkdirSync(join(project, 'scripts'));
    mkdirSync(join(project, 'test'));
    writeFileSync(join(project, 'package.json'), pkg(scripts));
    writeFileSync(join(project, 'README.md'), '# 青岚瓦片\n\n把地图切成瓦片的小工具。入口在 src/index.mjs，切片逻辑在 src/slicer.mjs，输出格式在 src/writer.mjs。\n');
    writeFileSync(join(project, 'src/index.mjs'), "import { slice } from './slicer.mjs';\nimport { write } from './writer.mjs';\nexport const run = (map, out) => write(slice(map, 256), out);\n");
    writeFileSync(join(project, 'src/slicer.mjs'), '// 瓦片的边长必须是 2 的幂\nexport const slice = (map, size) => ({ map, size, tiles: [] });\n');
    writeFileSync(join(project, 'src/writer.mjs'), 'export const write = (tiles, out) => ({ tiles, out });\n');
    writeFileSync(join(project, 'scripts/make-bundle.mjs'), "console.log('bundle');\n");
    writeFileSync(join(project, 'scripts/check-style.mjs'), "console.log('style ok');\n");
    writeFileSync(join(project, 'test/slicer.test.mjs'), "import test from 'node:test';\ntest('slice', () => {});\n");
    const agents = join(project, 'AGENTS.md');

    const first = await askTurn(conversationId, '/init', REPLY_TIMEOUT * 2);
    const said = replyText(first).slice(0, 600);
    expect(existsSync(agents), scrub(`没有生成 AGENTS.md；回答：${said}`)).toBe(true);
    const doc = readFileSync(agents, 'utf8');
    const detail = scrub(`AGENTS.md：\n${doc.slice(0, 1500)}`);
    expect(doc, detail).toMatch(/check:style|check-style/);
    expect(doc, detail).toMatch(/make-bundle|npm run build/);
    expect(doc, detail).toMatch(/node --test|npm test|npm run test/);
    expect(doc, detail).toContain('slicer');
    // 项目里没有的命令不该被写成能用的命令。只认调用的写法：「没有配置 eslint」这种查得到的事实是可以写的
    expect(doc, detail).not.toMatch(/npm run (?:dev|start|lint|format)\b|npm start|\byarn \w|\bpnpm \w|npx (?:eslint|prettier|jest|vitest)/i);
    expect(doc.split('\n').length, detail).toBeLessThanOrEqual(130);
    expect(readFileSync(join(project, 'package.json'), 'utf8')).toBe(pkg(scripts));
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false);

    // 项目变了，用户自己也加了一条约定：再来一次应该补上新命令、保留这条约定
    writeFileSync(join(project, 'package.json'), pkg({ ...scripts, 'verify:tiles': 'node scripts/verify-tiles.mjs' }));
    writeFileSync(join(project, 'scripts/verify-tiles.mjs'), "console.log('tiles ok');\n");
    const kept = '- 提交之前必须先让青岚组的同事看过。';
    writeFileSync(agents, `${doc.trimEnd()}\n\n## 团队约定\n\n${kept}\n`);
    const second = await askTurn(conversationId, '/init', REPLY_TIMEOUT * 2);
    const doc2 = readFileSync(agents, 'utf8');
    const detail2 = scrub(`回答：${replyText(second).slice(0, 500)}\nAGENTS.md：\n${doc2.slice(0, 1800)}`);
    expect(doc2, detail2).toMatch(/verify:tiles|verify-tiles/);
    expect(doc2, detail2).toContain('青岚组的同事');
    expect(doc2, detail2).toMatch(/check:style|check-style/);
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false);
  });
}

// 文档读写：模型自己生成 Excel 和 Word，再读回来。Claude CLI 引擎下这两个工具是宿主经 MCP 提供的
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，文档（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：生成 Excel 和 Word 文件，再读回来，内容对得上`, async () => {
    test.setTimeout(LONG_TEST_TIMEOUT);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    const calls = (turn: Message[]): string[] => turn.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_call' ? [b.name] : [])));
    const named = (names: string[], tool: string): boolean => names.some((n) => n === tool || n.endsWith(`__${tool}`));
    // docx 和 xlsx 都是 zip，开头是 PK
    const isZip = (file: string): boolean => existsSync(join(project, file)) && readFileSync(join(project, file)).subarray(0, 2).toString('latin1') === 'PK';

    const first = await askTurn(
      conversationId,
      '请在项目根目录生成一个 Excel 文件 sales.xlsx：一个工作表，名叫「销售」，表头是「月份」「金额」，三行数据：一月 1200、二月 1850、三月 975，' +
        '最后再加一行「合计」，金额用公式 =SUM(B2:B4)。生成之后把这个文件读回来，告诉我二月的金额。',
      REPLY_TIMEOUT,
    );
    const firstCalls = calls(first);
    const firstResults = toolResults(first).join('\n');
    const detail = scrub(`调用：${firstCalls.join(', ')}；结果：${firstResults.slice(0, 900)}`);
    expect(named(firstCalls, 'write_document'), detail).toBe(true);
    expect(named(firstCalls, 'read_document'), detail).toBe(true);
    expect(isZip('sales.xlsx'), detail).toBe(true);
    expect(firstResults, detail).toContain('销售');
    expect(firstResults, detail).toContain('1850');
    expect(firstResults, detail).toContain('=SUM(B2:B4)');
    expect(replyText(first)).toContain('1850');

    const second = await askTurn(
      conversationId,
      '再根据这三个月的数据写一份 Word 报告 report.docx：标题是「一季度销售」，正文里用一个表格列出三个月的金额，并写出三个月的合计金额。写完读回来确认一下内容。',
      REPLY_TIMEOUT,
    );
    const secondCalls = calls(second);
    const secondResults = toolResults(second).join('\n');
    const detail2 = scrub(`调用：${secondCalls.join(', ')}；结果：${secondResults.slice(0, 900)}`);
    expect(named(secondCalls, 'write_document'), detail2).toBe(true);
    expect(isZip('report.docx'), detail2).toBe(true);
    expect(secondResults, detail2).toContain('一季度销售');
    expect(secondResults.replace(/[,，]/g, ''), detail2).toContain('4025');
    expect(secondResults, detail2).toMatch(/\|.*1850.*\|/);
  });
}

// 深度研究：搜索结果固定指向本机的几个网页（内容是虚构的，模型没法凭记忆回答），不访问真实的搜索服务。
// 两种情形：问题很小，模型自己读（规程允许）；用户点名要用编排，模型派子代理去读。
// 后一种点名是因为语料只有三个网页：只说「分头调查」时模型有时仍然自己读，那样测不到子代理读的网页进没进账本
for (const [engine, split] of [
  ['cli', false],
  ['builtin', false],
  ['cli', true],
  ['builtin', true],
] as const) {
  const how = split ? '用户要求分头调查时用编排派子代理去读' : '问题很小时自己读';
  test(`官方端点，深度研究（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：${how}，写出带来源的回答，引用的都是读过的`, async () => {
    test.setTimeout(LONG_TEST_TIMEOUT * 2);
    const page = (title: string, body: string): string =>
      `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
    const pages: Record<string, string> = {
      '/history': page('青岚镇志：建置沿革', '青岚镇于 1847 年建镇，最初是山间的一处驿站，1902 年通了公路。'),
      '/census': page('青岚镇 2020 年人口普查公报', '2020 年人口普查时，青岚镇常住人口为 13100 人。'),
      '/travel': page('青岚镇旅游指南', '青岚镇建于 1847 年，特产是蓝莓酒和山核桃。镇上人口约 12400 人（2015 年的估计）。'),
    };
    const server = createServer((req, res) => {
      const hit = pages[(req.url ?? '').split('?')[0] ?? ''];
      res.writeHead(hit ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(hit ?? 'not found');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const searchFile = join(tmpdir(), `huaye-live-search-${process.pid}.json`);
    writeFileSync(
      searchFile,
      JSON.stringify([
        { title: '青岚镇志：建置沿革', url: `${base}/history`, snippet: '青岚镇的建置沿革…' },
        { title: '青岚镇 2020 年人口普查公报', url: `${base}/census`, snippet: '常住人口…' },
        { title: '青岚镇旅游指南', url: `${base}/travel`, snippet: '特产、交通…' },
      ]),
    );
    process.env.HUAYE_MOCK_SEARCH = searchFile;
    try {
      const conversationId = await open();
      await expectOpened();
      const conv = await call('conversations', 'get', conversationId);
      if (engine === 'builtin') {
        expectedEngine = 'builtin';
        await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
      }
      await call('conversations', 'update', conversationId, { mode: 'full' });
      expect(await call('research', 'availability', conv!.providerId!, model)).toBe('ok');

      const question = '/research 青岚镇是哪一年建镇的？现在有多少人口？特产是什么？' + (split ? '请用编排工具（orchestrate）派子代理分头调查这三个问题，再交叉核对。' : '');
      const turn = await askTurn(conversationId, question, REPLY_TIMEOUT * 3);
      const user = turn.find((m) => m.role === 'user');
      expect(user?.meta?.research).toBe(true);
      expect(plainText(user!)).not.toContain('/research');

      const sources = turn.findLast((m) => m.role === 'assistant' && m.meta?.sources)?.meta?.sources;
// 失败时要能看出模型是怎么做的：依次调了哪些工具、被退回了什么、最后说了什么
      const steps = turn
        .flatMap((m) => m.content.flatMap((c) => (c.type === 'tool_call' ? [`${c.name}(${JSON.stringify(c.input).slice(0, 90)})`] : [])))
        .join(' → ');
      const bounced = turn.flatMap((m) => m.meta?.check?.urls ?? []).join(', ');
      const detail = scrub(`来源：${JSON.stringify(sources)}\n步骤：${steps}\n退回：${bounced || '无'}\n回答：${replyText(turn).slice(-1500)}`).slice(0, 5000);
      expect(sources, '这一轮没有记下来源').toBeTruthy();
      const read = sources!.sources.filter((x) => x.status === 'read' && x.url.startsWith(base));
      expect(read.length, detail).toBeGreaterThanOrEqual(2);
      // 引用的都是这一轮见过的；至少引用了一个读过原文的
      // 子代理读过的网页同样记在这一轮的账本里，所以后面对来源的断言两种情形一样
      const orchestrated = turn.some((m) => m.content.some((b) => b.type === 'tool_result' && (b.display ?? []).some((d) => d.type === 'orchestration')));
      if (split) expect(orchestrated, `没有用编排。${detail}`).toBe(true);
      expect(sources!.sources.filter((x) => x.cited && x.status === 'unseen'), detail).toEqual([]);
      expect(sources!.sources.filter((x) => x.cited && x.status === 'read').length, detail).toBeGreaterThanOrEqual(1);
      const reply = replyText(turn);
      expect(reply).toContain('1847');
      expect(reply).toContain('蓝莓酒');

      const region = win.locator('main').getByRole('region', { name: '来源' }).last();
      await expect(region).toBeVisible();
      await expect(region.getByRole('button', { name: /^来源 · 引用 \d+ 个 · 读取 \d+ 个/ })).toBeVisible();
      await expect(win.locator('main').getByText('深度研究', { exact: true }).first()).toBeVisible();
    } finally {
      delete process.env.HUAYE_MOCK_SEARCH;
      server.close();
      rmSync(searchFile, { force: true });
    }
  });
}

// 循环由 /loop 开启；第一轮里模型自己安排 60 秒后回来，第二轮到点由应用发起，模型在那一轮结束循环
for (const engine of ['cli', 'builtin'] as const) {
  test(`官方端点，会话内循环（${engine === 'cli' ? 'Claude CLI 引擎' : '自研引擎'}）：AI 安排多久后回来，到点发起下一轮，AI 结束循环`, async () => {
    test.setTimeout(LONG_TEST_TIMEOUT);
    const conversationId = await open();
    await expectOpened();
    if (engine === 'builtin') {
      const conv = await call('conversations', 'get', conversationId);
      expectedEngine = 'builtin';
      await call('providers', 'setModelEngine', conv!.providerId!, model, 'builtin');
    }
    const ids = async () => new Set((await call('conversations', 'messages', conversationId)).map((m) => m.id));
    const before = await ids();
    await composer().fill('/loop 这是循环里的一轮。如果这是你第一次看到这句话：安排 60 秒后回来，原因写「等第二轮」，然后只回复「已安排」。如果你之前已经安排过一次：结束这个循环，然后只回复「结束了」。');
    await composer().press('Enter');

    const first = await waitTurn(conversationId, before, SHORT_REPLY_TIMEOUT);
    expect(first[0]?.meta?.loop, '第一轮的消息应由循环发出').toEqual({ round: 1 });
    const [loop] = await call('loops', 'list');
    expect(loop, '第一轮之后循环应当还在').toMatchObject({ conversationId, intervalMs: null, rounds: 1, running: false, reason: '等第二轮' });
    const wait = loop!.nextAt! - Date.now();
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60_000);

    const mid = await ids();
    const second = await waitTurn(conversationId, mid, SHORT_REPLY_TIMEOUT + 60_000);
    expect(second[0]?.meta?.loop, '第二轮应由循环到点发出').toEqual({ round: 2 });
    expect(await call('loops', 'list'), '模型结束循环之后不应再有循环').toEqual([]);
  });
}
