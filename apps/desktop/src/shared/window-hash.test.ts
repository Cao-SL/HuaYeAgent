import { describe, expect, it } from 'vitest';
import { conversationHash, parseConversationHash } from './window-hash';

describe('window hash', () => {
  it('round-trips a conversation id through dev and file URLs', () => {
    for (const base of ['http://localhost:5173/', 'file:///D:/app/renderer/index.html']) {
      expect(parseConversationHash(base + conversationHash('conv_a/b #1'))).toEqual({ conversationId: 'conv_a/b #1' });
    }
  });

  it('tells a secondary window without a conversation from the main window', () => {
    expect(parseConversationHash(`file:///x/index.html${conversationHash(null)}`)).toEqual({ conversationId: null });
    expect(parseConversationHash('file:///x/index.html')).toBeNull();
    expect(parseConversationHash('')).toBeNull();
  });

  it('survives a malformed hash', () => {
    expect(parseConversationHash('#/c/%E4%A')).toEqual({ conversationId: null });
  });
});
