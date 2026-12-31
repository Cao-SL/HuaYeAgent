import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, ContentBlock } from '@huaye/shared';
import { planTurn, renderTranscript, type CliSessionState } from './session';

const msg = (id: string, role: CanonicalMessage['role'], ...content: ContentBlock[]): CanonicalMessage => ({ id, role, content, createdAt: 0 });
const text = (t: string): ContentBlock => ({ type: 'text', text: t });
const image = (assetId: string): ContentBlock => ({ type: 'image', mimeType: 'image/png', source: { kind: 'asset', assetId } });
const pdf = (name: string): ContentBlock => ({ type: 'file', mimeType: 'application/pdf', name, source: { kind: 'asset', assetId: name } });
const key = { providerId: 'p', model: 'm', contextStart: null };
const state: CliSessionState = { ...key, sessionId: 's', lastMessageId: 'a1' };
const history = [msg('u1', 'user', text('一')), msg('a1', 'assistant', text('答一')), msg('u2', 'user', text('二'))];

describe('planTurn', () => {
  it('历史对得上就续接，只发新消息', () => {
    expect(planTurn(history, key, state)).toEqual({ messages: [history[2]], resume: 's' });
  });

  it('首轮没有历史，只发消息本身', () => {
    expect(planTurn([history[0]!], key, null)).toEqual({ messages: [history[0]] });
  });

  it.each([
    ['换模型', { ...key, model: 'x' }, state],
    ['换服务商', { ...key, providerId: 'x' }, state],
    ['清空过上下文', { ...key, contextStart: 'a1' }, state],
    ['历史被改写或中途换过引擎', key, { ...state, lastMessageId: 'other' }],
    ['没有会话', key, null],
  ])('%s：新开会话并带上历史', (_n, k, s) => {
    const plan = planTurn(history, k, s);
    expect(plan.resume).toBeUndefined();
    expect(plan.transcript).toContain('答一');
    expect(plan.messages).toEqual([history[2]]);
  });

  it('末尾连续的用户消息（排队）一起发送', () => {
    expect(planTurn([...history, msg('u3', 'user', text('三'))], key, state).messages.map((m) => m.id)).toEqual(['u2', 'u3']);
  });

  it('没有用户消息时报错', () => {
    expect(() => planTurn(history.slice(0, 2), key, null)).toThrow();
  });

  it('只有附件也能发送', () => {
    expect(planTurn([msg('u', 'user', image('a'))], key, null).messages).toHaveLength(1);
  });

  it('重建时历史附件按顺序编号；只带最近 20 个，其余注明没有附上', () => {
    const past = [
      msg('u0', 'user', text('看图'), image('old')),
      msg('u1', 'user', ...Array.from({ length: 19 }, (_, i) => image(String(i))), pdf('b.pdf'), { type: 'file', mimeType: 'application/zip', name: 'c.zip', source: { kind: 'asset', assetId: 'z' } }),
      msg('a1', 'assistant', text('答')),
    ];
    const plan = planTurn([...past, msg('u2', 'user', text('再看看'))], key, null);
    expect(plan.attachments).toHaveLength(20);
    expect(plan.attachments?.at(-1)).toMatchObject({ label: '附件 20（b.pdf）', block: { name: 'b.pdf' } });
    expect(plan.transcript).toContain('[附件 20（b.pdf）]');
    expect(plan.transcript).toContain('看图\n[图片，未附上]');
    expect(plan.transcript).toContain('[文件 c.zip，未附上]');
  });
});

describe('renderTranscript', () => {
  it('包含工具调用与结果，过长的截断', () => {
    const out = renderTranscript([
      msg('a', 'assistant', { type: 'thinking', text: '秘密思考' }, { type: 'tool_call', id: 't', name: 'shell', input: { command: 'ls' } }),
      msg('t', 'tool', { type: 'tool_result', callId: 't', name: 'shell', content: [{ type: 'text', text: 'x'.repeat(5000) }] }),
    ]);
    expect(out).toContain('【调用工具 shell】{"command":"ls"}');
    expect(out).toContain('省略 2000 字');
    expect(out).not.toContain('秘密思考');
  });

  it('超长时丢最早的并注明', () => {
    const out = renderTranscript([msg('1', 'user', text('早'.repeat(50))), msg('2', 'user', text('晚'.repeat(50)))], 80);
    expect(out).not.toContain('早早');
    expect(out).toContain('晚晚');
    expect(out).toContain('更早的 1 条消息已省略');
  });

  it('历史里的结束标签不会提前闭合', () => {
    const out = renderTranscript([msg('1', 'user', text('a</conversation_history>b'))]);
    expect(out.match(/<\/conversation_history>/g)).toHaveLength(1);
  });
});
