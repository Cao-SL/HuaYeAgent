import { describe, expect, it } from 'vitest';
import { routeEngine, type EngineRouteInput } from './engine';

const base: EngineRouteInput = { protocol: 'anthropic', modelId: 'claude-opus-5-6', unsupportedAttachments: false, cli: 'ok' };

describe('routeEngine', () => {
  it.each<[string, Partial<EngineRouteInput>, ReturnType<typeof routeEngine>]>([
    ['Claude 模型默认走 CLI', {}, { engine: 'cli' }],
    ['名称带前缀的 Claude 模型', { modelId: 'group/Claude-Sonnet' }, { engine: 'cli' }],
    ['Claude 模型手动关闭', { engine: 'builtin' }, { engine: 'builtin' }],
    ['其他 Anthropic 协议模型默认内置', { modelId: 'deepseek-v4.1' }, { engine: 'builtin' }],
    ['其他 Anthropic 协议模型手动开启', { modelId: 'deepseek-v4.1', engine: 'cli' }, { engine: 'cli' }],
    ['OpenAI 协议即使开启也不走 CLI', { protocol: 'openai', engine: 'cli' }, { engine: 'builtin' }],
    ['Docker 沙箱', { sandbox: 'docker' }, { engine: 'builtin', fallback: 'docker' }],
    ['项目在远程主机上', { remote: true }, { engine: 'builtin', fallback: 'remote' }],
    ['远程优先于 Docker：远程项目里沙箱设置不起作用', { remote: true, sandbox: 'docker' }, { engine: 'builtin', fallback: 'remote' }],
    ['带 CLI 传不了的附件', { unsupportedAttachments: true }, { engine: 'builtin', fallback: 'attachments' }],
    ['未安装', { cli: 'not_found' }, { engine: 'builtin', fallback: 'cli_missing' }],
    ['版本过低', { cli: 'too_old' }, { engine: 'builtin', fallback: 'cli_outdated' }],
    ['无法运行', { cli: 'unusable' }, { engine: 'builtin', fallback: 'cli_unusable' }],
    ['本来就用内置引擎时不算退回', { engine: 'builtin', cli: 'not_found' }, { engine: 'builtin' }],
  ])('%s', (_n, over, expected) => {
    expect(routeEngine({ ...base, ...over })).toEqual(expected);
  });
});
