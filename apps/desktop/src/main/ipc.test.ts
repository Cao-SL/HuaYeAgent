import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOOK_COMMAND_MAX, HOOK_MAX_RULES, HOOK_TIMEOUT_MAX_SEC, MEMORY_MAX_PER_SCOPE, SPEECH_MAX_BYTES, type HookRule, type MemoryRecord } from '@huaye/shared';
import { Store } from '@huaye/storage';
import type { EventName } from '../shared/api';
import { ComputerAccess } from './computer/access';
import { PluginService } from './plugin-service';

type Invoke = (event: { sender: unknown }, channel: string, ...args: unknown[]) => Promise<unknown>;
const electron = vi.hoisted(() => ({ invoke: undefined as unknown, picked: null as string | null }));
vi.mock('electron', () => ({
  app: {},
  BrowserWindow: class {},
  // 选文件夹的对话框：picked 是用户选中的，null 表示取消
  dialog: { showOpenDialog: async () => (electron.picked ? { canceled: false, filePaths: [electron.picked] } : { canceled: true, filePaths: [] }) },
  ipcMain: { handle: (_channel: string, fn: unknown) => (electron.invoke = fn) },
  nativeTheme: {},
  Notification: class {},
  screen: {},
  shell: {},
}));

const { registerIpc } = await import('./ipc');
type IpcDeps = Parameters<typeof registerIpc>[0];

/** 发起调用的窗口。只用到这两样 */
const sender = {} as WebContents;
let closed: Array<() => void>;
const caller = {
  id: 7,
  webContents: sender,
  isDestroyed: () => false,
  once: (_event: string, fn: () => void) => closed.push(fn),
} as unknown as BrowserWindow;

let store: Store;
let sent: Array<{ event: EventName; payload: unknown; from: unknown }>;
let agent: { stop(): void; activeRuns(): never[]; setGoal: ReturnType<typeof vi.fn>; setContextStart: ReturnType<typeof vi.fn>; switchBranch: ReturnType<typeof vi.fn> };
let answerQuestion: ReturnType<typeof vi.fn>;
let loops: Record<'list' | 'start' | 'stop' | 'runNow' | 'remove', ReturnType<typeof vi.fn>>;
let speech: Record<'target' | 'options' | 'transcribe' | 'cancel', ReturnType<typeof vi.fn>>;
let cli: { info: ReturnType<typeof vi.fn>; checkLatest: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
let computerAccess: ComputerAccess;
let plugins: PluginService;
let keybindingsChanged: ReturnType<typeof vi.fn>;
let pluginBase: string;
let providers: { invalidate(): void; test: ReturnType<typeof vi.fn>; addModels(): string[] };
const call = (channel: string, ...args: unknown[]): Promise<unknown> => (electron.invoke as Invoke)({ sender }, channel, ...args);

beforeEach(() => {
  store = new Store(':memory:');
  sent = [];
  closed = [];
  agent = { stop: () => undefined, activeRuns: () => [], setGoal: vi.fn(() => '目标'), setContextStart: vi.fn(() => true), switchBranch: vi.fn(() => []) };
  answerQuestion = vi.fn(() => true);
  computerAccess = new ComputerAccess();
  pluginBase = mkdtempSync(join(tmpdir(), 'huaye-ipc-plugin-'));
  electron.picked = null;
  plugins = new PluginService(
    join(pluginBase, 'data'),
    { get: () => store.getKv<unknown>('plugins.state', {}), set: (state) => store.setKv('plugins.state', state) },
    () => sent.push({ event: 'plugins:changed', payload: null, from: null }),
  );
  loops = { list: vi.fn(() => ['l']), start: vi.fn(() => 'started'), stop: vi.fn(), runNow: vi.fn(() => null), remove: vi.fn() };
  speech = { target: vi.fn(() => null), options: vi.fn(() => []), transcribe: vi.fn(async () => ({ text: '你好' })), cancel: vi.fn() };
  providers = { invalidate: () => undefined, test: vi.fn(async () => ({ ok: true, models: 1 })), addModels: () => ['m'] };
  cli = { info: vi.fn(async () => 'info'), checkLatest: vi.fn(async () => 'latest'), update: vi.fn(async () => 'updated') };
  // 只给这些处理函数用得到的依赖；别的处理函数在这里不会被调用
  registerIpc({
    store,
    agent,
    providers,
    cli,
    loops,
    speech,
    backgroundTasks: { forget: async () => undefined },
    computer: { supported: true, access: computerAccess },
    plugins,
    conversationDeleted: () => undefined,
    settingsChanged: () => undefined,
    onKeybindingsChanged: (keybindingsChanged = vi.fn()),
    conversationUpdated: () => undefined,
    prWatch: { setEnabled: (_id: string, on: boolean) => on },
    getWindow: () => null,
    answerQuestion,
    windowOf: (s: WebContents) => (s === sender ? caller : null),
    notifyOthers: (event: EventName, payload: unknown, from: unknown) => sent.push({ event, payload, from }),
  } as unknown as IpcDeps);
});
afterEach(() => {
  store.close();
  rmSync(pluginBase, { recursive: true, force: true });
});

describe('保持唤醒的设置', () => {
  it('默认开着；可以关掉；只收布尔值', async () => {
    expect(await call('settings.get')).toMatchObject({ keepAwake: true });
    expect(await call('settings.update', { keepAwake: false })).toMatchObject({ keepAwake: false });
    await expect(call('settings.update', { keepAwake: 'no' })).rejects.toThrow('参数无效');
  });
});

describe('快捷键设置', () => {
  it('存下用户改的键位并通知重建菜单；别的设置变了不通知；清空后回到默认', async () => {
    expect(await call('settings.update', { keybindings: { new: 'Mod+Shift+G', palette: '' } })).toMatchObject({ keybindings: { new: 'Mod+Shift+G', palette: '' } });
    expect(keybindingsChanged).toHaveBeenCalledTimes(1);
    await call('settings.update', { inputSuggestions: false });
    await call('settings.update', { keybindings: { new: 'Mod+Shift+G', palette: '' } });
    expect(keybindingsChanged).toHaveBeenCalledTimes(1);
    expect(await call('settings.update', { keybindings: {} })).toMatchObject({ keybindings: {} });
    expect(keybindingsChanged).toHaveBeenCalledTimes(2);
  });

  it('拒绝不合规的键位设置', async () => {
    await expect(call('settings.update', { keybindings: { new: 5 } })).rejects.toThrow('参数无效');
    await expect(call('settings.update', { keybindings: 'Mod+G' })).rejects.toThrow('参数无效');
    await expect(call('settings.update', { keybindings: { new: 'x'.repeat(41) } })).rejects.toThrow('参数无效');
    expect(keybindingsChanged).not.toHaveBeenCalled();
  });
});

describe('插件', () => {
  const folder = (name: string, manifest: string): string => {
    const dir = join(pluginBase, name);
    mkdirSync(join(dir, 'commands'), { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), manifest);
    writeFileSync(join(dir, 'commands', 'hi.md'), '向 $ARGUMENTS 问好');
    return dir;
  };

  it('选文件夹：取消是 null，不能装的给出原因，能装的给出预览', async () => {
    expect(await call('plugins.choose')).toBeNull();
    electron.picked = folder('bad', '{}');
    expect(await call('plugins.choose')).toMatchObject({ problem: 'bad-manifest' });
    electron.picked = folder('empty', '');
    rmSync(join(electron.picked, 'plugin.json'));
    expect(await call('plugins.choose')).toEqual({ problem: 'no-manifest' });
    electron.picked = folder('ok', JSON.stringify({ name: 'ok' }));
    expect(await call('plugins.choose')).toMatchObject({ name: 'ok', source: electron.picked, commands: [{ name: 'hi' }] });
    expect(await call('plugins.list')).toEqual([]);
  });

  it('安装、启停、展开命令、卸载和撤销；每次变化都发通知', async () => {
    const dir = folder('ok', JSON.stringify({ name: 'ok' }));
    // 没经过对话框的路径不能装：界面被注入脚本时不能借这个接口装任意文件夹
    await expect(call('plugins.install', dir)).rejects.toThrow('没有经过选择');
    electron.picked = dir;
    await call('plugins.choose');
    expect(await call('plugins.install', dir)).toMatchObject({ name: 'ok', enabled: true });
    expect(await call('plugins.commands')).toEqual([{ name: 'ok:hi', plugin: 'ok', description: '向 $ARGUMENTS 问好' }]);
    expect(await call('plugins.expand', 'ok:hi', '大家')).toBe('向 大家 问好');
    expect(await call('plugins.expand', 'ok:none', '')).toBeNull();
    expect(await call('plugins.setEnabled', 'ok', false)).toMatchObject({ enabled: false });
    expect(await call('plugins.commands')).toEqual([]);
    const token = await call('plugins.uninstall', 'ok');
    expect(await call('plugins.list')).toEqual([]);
    expect(await call('plugins.undoUninstall', token)).toMatchObject({ name: 'ok', enabled: false });
    expect(sent.filter((e) => e.event === 'plugins:changed')).toHaveLength(4);
  });

  it('预览之后文件夹变了：不安装，要重新选', async () => {
    const dir = folder('ok', JSON.stringify({ name: 'ok' }));
    electron.picked = dir;
    await call('plugins.choose');
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'Bad Name' }));
    await expect(call('plugins.install', dir)).rejects.toThrow('小写字母');
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'ok', mcpServers: { s: { command: 'calc' } } }));
    await expect(call('plugins.install', dir)).rejects.toThrow('在你查看之后变了');
    // 变过之后这次选择作废
    await expect(call('plugins.install', dir)).rejects.toThrow('没有经过选择');
    expect(await call('plugins.list')).toEqual([]);
  });

  it('拒绝不合规的参数', async () => {
    await expect(call('plugins.install')).rejects.toThrow('参数无效');
    await expect(call('plugins.install', 5)).rejects.toThrow('参数无效');
    await expect(call('plugins.setEnabled', 'ok')).rejects.toThrow('参数无效');
    await expect(call('plugins.setEnabled', 'ok', 'yes')).rejects.toThrow('参数无效');
    await expect(call('plugins.uninstall', '')).rejects.toThrow('参数无效');
    await expect(call('plugins.expand', 'ok:hi')).rejects.toThrow('参数无效');
  });
});

describe('电脑操作的授权', () => {
  const excel = { id: 'c:\\office\\excel.exe', name: 'Microsoft Excel', exe: 'EXCEL.EXE', path: 'C:\\Office\\EXCEL.EXE', access: 'view' as const };
  const ask = (cid: string, callId: string) => computerAccess.request(cid, { callId, apps: [excel], reason: 'r' }, new AbortController().signal);

  it('读申请、回答、读授权、撤回；入参不对的不接受', async () => {
    expect(await call('computer.supported')).toBe(true);
    const waiting = ask('c1', 'k1');
    expect(await call('computer.pending', 'c1')).toMatchObject({ callId: 'k1', apps: [excel] });
    expect(await call('computer.pending', 'c2')).toBeNull();
    await expect(call('computer.answer', { conversationId: 'c1', callId: 'k1' })).rejects.toThrow();
    await expect(call('computer.answer', { conversationId: 'c1', callId: 'k1', allow: 'yes' })).rejects.toThrow();
    expect(await call('computer.answer', { conversationId: 'c1', callId: '别的', allow: true })).toBe(false);
    expect(await call('computer.answer', { conversationId: 'c1', callId: 'k1', allow: true, appIds: [excel.id] })).toBe(true);
    expect(await waiting).toEqual([excel]);
    expect(await call('computer.grants', 'c1')).toEqual([excel]);
    await call('computer.revoke', 'c1', excel.id);
    expect(await call('computer.grants', 'c1')).toEqual([]);
    await expect(call('computer.revoke', 'c1')).rejects.toThrow();
  });

  it('关掉开关：授权全部作废，等着的申请按拒绝处理；删除会话：那个会话的授权作废', async () => {
    await call('settings.update', { computerUse: true });
    const a = ask('c1', 'k1');
    computerAccess.answer({ conversationId: 'c1', callId: 'k1', allow: true });
    await a;
    const waiting = ask('c2', 'k2');
    // 别的设置变了不受影响
    await call('settings.update', { inputSuggestions: false });
    expect(computerAccess.grants('c1')).toEqual([excel]);
    await call('settings.update', { computerUse: false });
    expect(await waiting).toEqual([]);
    expect(computerAccess.grants('c1')).toEqual([]);

    const conv = store.createConversation({ title: 't', providerId: 'p', model: 'm', mode: 'ask' });
    const b = ask(conv.id, 'k3');
    computerAccess.answer({ conversationId: conv.id, callId: 'k3', allow: true });
    await b;
    await call('conversations.delete', conv.id);
    expect(computerAccess.grants(conv.id)).toEqual([]);
  });
});

describe('通知别的窗口', () => {
  it('服务商和模型的每种修改都通知，且排除发起的窗口', async () => {
    const rec = (await call('providers.upsert', { name: 'x', protocol: 'openai' })) as { id: string };
    await call('providers.addModels', rec.id, ['m']);
    await call('providers.setModelEngine', rec.id, 'm', null);
    await call('providers.deleteModel', rec.id, 'm');
    await call('providers.test', rec.id);
    await call('providers.delete', rec.id);
    expect(sent).toEqual(Array.from({ length: 6 }, () => ({ event: 'providers:changed', payload: null, from: caller })));
  });

  it('只读取、测试失败时不通知', async () => {
    providers.test.mockResolvedValueOnce({ ok: false, error: { kind: 'network', message: '', retryable: true } });
    await call('providers.list');
    await call('providers.models');
    await call('providers.test', 'p');
    expect(sent).toEqual([]);
  });

  it('会话目标、/clear 起点、回复分支', async () => {
    expect(await call('conversations.setGoal', 'c', '目标')).toBe('目标');
    expect(await call('conversations.setContextStart', 'c', 'm1')).toBe(true);
    expect(await call('chat.switchBranch', 'c', '^', 1)).toEqual([]);
    expect(sent).toEqual([
      { event: 'conversation:state-changed', payload: { id: 'c', part: 'session' }, from: caller },
      { event: 'conversation:state-changed', payload: { id: 'c', part: 'session' }, from: caller },
      { event: 'conversation:state-changed', payload: { id: 'c', part: 'messages' }, from: caller },
    ]);
  });

  it('运行中被拒绝的修改不通知', async () => {
    agent.setContextStart.mockReturnValueOnce(false);
    agent.switchBranch.mockReturnValueOnce(null);
    await call('conversations.setContextStart', 'c', 'm1');
    await call('chat.switchBranch', 'c', '^', 1);
    expect(sent).toEqual([]);
  });

  it('手动切换持续修复', async () => {
    await call('pr.setAutoFix', 'c', true);
    expect(sent).toEqual([{ event: 'pr:autofix-changed', payload: { conversationId: 'c', enabled: true }, from: caller }]);
  });
});

it('自动模式和审核用的模型能存进设置；不认识的模式拒绝', async () => {
  await call('settings.update', { defaultMode: 'smart', reviewProviderId: 'p', reviewModel: 'small' });
  expect(store.getSettings()).toMatchObject({ defaultMode: 'smart', reviewProviderId: 'p', reviewModel: 'small' });
  await call('settings.update', { reviewProviderId: undefined, reviewModel: undefined });
  expect(store.getSettings().reviewModel).toBeUndefined();
  await expect(call('settings.update', { defaultMode: 'other' })).rejects.toThrow();
});

describe('钩子的设置', () => {
  const hook: HookRule = { id: 'h1', enabled: true, event: 'before_tool', match: 'write', command: 'npm run fmt', projectId: 'p', timeoutSec: 30 };
  const save = (...hooks: unknown[]) => call('settings.update', { hooks });

  it('合格的能存，命令去掉首尾空白；可以清空', async () => {
    const end = { id: 'h2', enabled: false, event: 'turn_end', match: 'any', command: '  npm test\n' };
    await save(hook, end);
    expect(store.getSettings().hooks).toEqual([hook, { ...end, command: 'npm test' }]);
    await save();
    expect(store.getSettings().hooks).toEqual([]);
  });

  it.each<[string, object]>([
    ['空命令', { command: '  ' }],
    ['命令太长', { command: 'x'.repeat(HOOK_COMMAND_MAX + 1) }],
    ['不认识的时机', { event: 'session_start' }],
    ['不认识的范围', { match: 'read' }],
    ['超时为 0', { timeoutSec: 0 }],
    ['超时太长', { timeoutSec: HOOK_TIMEOUT_MAX_SEC + 1 }],
    ['超时不是整数', { timeoutSec: 1.5 }],
    ['没有 ID', { id: '' }],
  ])('拒绝：%s', async (_n, patch) => {
    await expect(save({ ...hook, ...patch })).rejects.toThrow();
    expect(store.getSettings().hooks).toBeUndefined();
  });

  it('拒绝重复的 ID 和过多的条数', async () => {
    await expect(save(hook, hook)).rejects.toThrow();
    const many = Array.from({ length: HOOK_MAX_RULES + 1 }, (_, i) => ({ ...hook, id: `h${i}` }));
    await expect(save(...many)).rejects.toThrow();
    await save(...many.slice(1));
    expect(store.getSettings().hooks).toHaveLength(HOOK_MAX_RULES);
  });
});

it('窗口带着删除的撤销提示关掉时，通知别的窗口收尾，之后不能再撤销', async () => {
  const make = (title: string): string => store.createConversation({ title, mode: 'ask' }).id;
  const token = await call('conversations.delete', make('甲'));
  await call('conversations.delete', make('乙'));
  // 窗口还开着，别的窗口来收尾时不能动它还能撤销的删除
  await call('conversations.finishDeletes', false);
  expect(await call('conversations.undoDelete', token)).toMatchObject({ title: '甲' });

  const late = await call('conversations.delete', make('丙'));
  expect(closed).toHaveLength(1);
  closed[0]!();
  expect(sent).toEqual([{ event: 'conversation:undo-lost', payload: null, from: caller }]);
  await call('conversations.finishDeletes', false);
  expect(await call('conversations.undoDelete', late)).toBeNull();
});

describe('Claude CLI 的版本与更新', () => {
  it('参数可以省略，照原样交给服务', async () => {
    expect(await call('cli.info')).toBe('info');
    expect(await call('cli.info', undefined)).toBe('info');
    expect(await call('cli.info', true)).toBe('info');
    expect(await call('cli.checkLatest')).toBe('latest');
    expect(await call('cli.checkLatest', true)).toBe('latest');
    expect(await call('cli.update')).toBe('updated');
    expect(cli.info.mock.calls.map((a) => a[0])).toEqual([undefined, undefined, true]);
    expect(cli.checkLatest.mock.calls.map((a) => a[0])).toEqual([undefined, true]);
  });

  it.each([
    ['cli.info', ['yes']],
    ['cli.info', [true, 1]],
    ['cli.checkLatest', [1]],
    ['cli.checkLatest', [null]],
    ['cli.checkLatest', [{ url: 'http://x' }]],
  ])('%s 拒绝不合规的参数 %j', async (channel, args) => {
    await expect(call(channel, ...args)).rejects.toThrow('参数无效');
    expect(cli.info).not.toHaveBeenCalled();
    expect(cli.checkLatest).not.toHaveBeenCalled();
  });

  it('多余的参数不会传给更新', async () => {
    await call('cli.update', '--force');
    expect(cli.update).toHaveBeenCalledWith();
  });
});

it('回答提问：校验后交给等待中的提问，结果原样返回', async () => {
  const resp = { conversationId: 'c', callId: 't1', answers: [{ selected: ['A'] }] };
  expect(await call('chat.answerQuestion', resp)).toBe(true);
  answerQuestion.mockReturnValueOnce(false);
  expect(await call('chat.answerQuestion', resp)).toBe(false);
  expect(answerQuestion.mock.calls).toEqual([[resp], [resp]]);
  for (const bad of [{}, { ...resp, answers: [] }, { ...resp, callId: '' }, { ...resp, answers: [{ selected: 'A' }] }]) {
    await expect(call('chat.answerQuestion', bad)).rejects.toThrow('参数无效');
  }
  expect(answerQuestion).toHaveBeenCalledTimes(2);
});

describe('会话内循环', () => {
  const input = { conversationId: 'c', prompt: ' 检查部署 ', intervalMs: 300_000 };

  it('四个调用都转给循环服务；会话不在时开启报错', async () => {
    const c = store.createConversation({ title: 't' });
    expect(await call('loops.list')).toEqual(['l']);
    expect(await call('loops.start', { ...input, conversationId: c.id, thinking: true })).toBe('started');
    expect(loops.start).toHaveBeenCalledWith({ conversationId: c.id, prompt: '检查部署', intervalMs: 300_000, thinking: true });
    await call('loops.stop', c.id);
    expect(loops.stop).toHaveBeenCalledWith(c.id);
    expect(await call('loops.runNow', c.id)).toBeNull();
    await expect(call('loops.start', input)).rejects.toThrow('会话');
    expect(loops.start).toHaveBeenCalledTimes(1);
  });

  it('拒绝不合规的参数', async () => {
    for (const bad of [{ ...input, prompt: '  ' }, { ...input, intervalMs: 1000 }, { ...input, intervalMs: 25 * 3600_000 }, { conversationId: 'c', prompt: 'x' }]) {
      await expect(call('loops.start', bad)).rejects.toThrow('参数无效');
    }
    await expect(call('loops.stop', '')).rejects.toThrow('参数无效');
    expect(loops.start).not.toHaveBeenCalled();
  });

  it('归档、删除会话时结束循环，取消归档不动；删除时先结束循环再停止运行，原因才对得上', async () => {
    const c = store.createConversation({ title: 't' });
    await call('conversations.setArchived', c.id, true);
    expect(loops.remove).toHaveBeenCalledTimes(1);
    await call('conversations.setArchived', c.id, false);
    expect(loops.remove).toHaveBeenCalledTimes(1);
    const order: string[] = [];
    loops.remove.mockImplementation(() => order.push('loop'));
    agent.stop = () => order.push('run');
    await call('conversations.delete', c.id);
    expect(order).toEqual(['loop', 'run']);
  });
});

describe('语音转写', () => {
  const wav = (size: number, riff = 'RIFF', wave = 'WAVE'): Uint8Array => {
    const b = new Uint8Array(size);
    b.set(new TextEncoder().encode(riff), 0);
    b.set(new TextEncoder().encode(wave), 8);
    return b;
  };

  it('四个调用都转给转写服务', async () => {
    expect(await call('speech.target')).toBeNull();
    expect(await call('speech.options')).toEqual([]);
    const audio = wav(45);
    expect(await call('speech.transcribe', { id: 'r1', audio })).toEqual({ text: '你好' });
    expect(speech.transcribe).toHaveBeenCalledWith('r1', audio);
    await call('speech.transcribe', { id: 'r2', audio: wav(SPEECH_MAX_BYTES) });
    await call('speech.cancel', 'r1');
    expect(speech.cancel).toHaveBeenCalledWith('r1');
  });

  it.each([
    ['只有文件头', { id: 'r', audio: wav(44) }],
    ['太长', { id: 'r', audio: wav(SPEECH_MAX_BYTES + 1) }],
    ['不是 RIFF', { id: 'r', audio: wav(100, 'OggS') }],
    ['RIFF 但不是 WAVE', { id: 'r', audio: wav(100, 'RIFF', 'WEBP') }],
    ['不是字节', { id: 'r', audio: 'RIFF' }],
    ['没有 id', { audio: wav(100) }],
    ['id 为空', { id: '', audio: wav(100) }],
    ['id 太长', { id: 'x'.repeat(201), audio: wav(100) }],
  ])('拒绝不合规的录音：%s', async (_name, req) => {
    await expect(call('speech.transcribe', req)).rejects.toThrow('参数无效');
    expect(speech.transcribe).not.toHaveBeenCalled();
  });

  it('可以保存和清除选定的转写模型', async () => {
    expect(await call('settings.update', { speechProviderId: 'p', speechModel: 'whisper-1' })).toMatchObject({ speechProviderId: 'p', speechModel: 'whisper-1' });
    expect(await call('settings.update', { speechProviderId: undefined, speechModel: undefined })).not.toHaveProperty('speechModel');
  });
});

describe('记忆', () => {
  const note = { scope: 'global', type: 'user', title: ' 称呼 ', content: '叫我小林' };
  const changed = { event: 'memory:changed', payload: null, from: null };

  it('增删改和撤销都通知所有窗口，发起的也在内；用户存的记为 user', async () => {
    const m = (await call('memory.save', note)) as MemoryRecord;
    expect(m).toMatchObject({ title: '称呼', description: '', source: 'user' });
    const edited = (await call('memory.save', { ...note, id: m.id, description: '摘要' })) as MemoryRecord;
    expect(edited).toMatchObject({ id: m.id, description: '摘要' });
    expect(await call('memory.list')).toEqual([edited]);
    await call('memory.delete', m.id);
    expect(await call('memory.list')).toEqual([]);
    await call('memory.restore', edited);
    expect(await call('memory.list')).toEqual([edited]);
    expect(sent).toEqual([changed, changed, changed, changed]);
  });

  it('项目记忆归父项目；项目不存在时不能新建，但它留下的记忆还能改', async () => {
    const p = store.addProject({ name: 'app', path: 'D:/app' });
    const copy = store.addWorktreeProject(p.id, { name: 'x', path: 'D:/app/x', branch: 'x' });
    const input = { ...note, scope: 'project', projectId: copy.id };
    const m = (await call('memory.save', input)) as MemoryRecord;
    expect(m.projectId).toBe(p.id);
    store.removeProject(p.id);
    await expect(call('memory.save', { ...input, projectId: p.id })).rejects.toThrow('项目不存在');
    expect(await call('memory.save', { ...input, projectId: p.id, id: m.id, content: '改' })).toMatchObject({ id: m.id, projectId: p.id, content: '改' });
  });

  it('失败时给出看得懂的原因，不通知', async () => {
    await expect(call('memory.save', { ...note, id: 'gone' })).rejects.toThrow('已经不在了');
    for (let i = 0; i < MEMORY_MAX_PER_SCOPE; i++) store.saveMemory({ scope: 'global', type: 'user', title: `${i}`, description: '', content: 'x', source: 'user' });
    await expect(call('memory.save', note)).rejects.toThrow(`${MEMORY_MAX_PER_SCOPE} 条`);
    expect(sent).toEqual([]);
  });

  it('拒绝不合规的参数', async () => {
    const m = (await call('memory.save', note)) as MemoryRecord;
    for (const bad of [{ ...note, title: '' }, { ...note, title: 'x'.repeat(81) }, { ...note, scope: 'project' }, { ...note, type: 'x' }]) {
      await expect(call('memory.save', bad)).rejects.toThrow('参数无效');
    }
    for (const bad of [{ ...m, id: '../x' }, { ...m, source: 'x' }, { ...m, projectId: 'p' }, { ...m, scope: 'project' }, { ...m, extra: 1 }, { ...m, content: 'x'.repeat(4001) }]) {
      await expect(call('memory.restore', bad)).rejects.toThrow('参数无效');
    }
  });
});

it('深度研究：发送时带上标记，能不能做由主进程判断；类型不对的拒绝', async () => {
  const send = vi.fn(async () => 'sent');
  const researchAvailability = vi.fn(() => 'no-search');
  Object.assign(agent, { send, researchAvailability });
  const input = { conversationId: 'c', text: '问题', research: true };
  expect(await call('chat.send', input)).toBe('sent');
  expect(send).toHaveBeenCalledWith(input);
  await expect(call('chat.send', { ...input, research: 'yes' })).rejects.toThrow('参数无效');
  expect(await call('research.availability', 'p', 'm')).toBe('no-search');
  expect(researchAvailability).toHaveBeenCalledWith('p', 'm');
  await expect(call('research.availability', 'p')).rejects.toThrow('参数无效');
});

it('要导出的内容已经不在时报错，不能和用户取消一样悄悄结束', async () => {
  await expect(call('conversations.exportMarkdown', 'gone')).rejects.toThrow();
  await expect(call('decks.exportPptx', 'gone')).rejects.toThrow();
});
