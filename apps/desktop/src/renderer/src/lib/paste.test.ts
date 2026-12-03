import { describe, expect, it } from 'vitest';
import { TEXT_ATTACHMENT_MAX_CHARS } from '../../../shared/api';
import { LONG_PASTE_CHARS, PASTE_UNDO_MAX_CHARS, classifyPaste, nextPastedName } from './paste';

describe('classifyPaste', () => {
  it('keeps short text inline', () => {
    expect(classifyPaste('')).toEqual({ kind: 'inline' });
    expect(classifyPaste('a'.repeat(LONG_PASTE_CHARS - 1))).toEqual({ kind: 'inline' });
  });

  it('turns long text into an undoable attachment', () => {
    expect(classifyPaste('a'.repeat(LONG_PASTE_CHARS))).toEqual({
      kind: 'attachment',
      undoable: true,
      truncated: false,
    });
    expect(classifyPaste('a'.repeat(PASTE_UNDO_MAX_CHARS))).toMatchObject({ undoable: true });
  });

  // 改回文本会让输入框重新卡住，所以很长的内容不给撤销
  it('drops undo for very long text and flags truncation past the send limit', () => {
    expect(classifyPaste('a'.repeat(PASTE_UNDO_MAX_CHARS + 1))).toEqual({
      kind: 'attachment',
      undoable: false,
      truncated: false,
    });
    expect(classifyPaste('a'.repeat(TEXT_ATTACHMENT_MAX_CHARS))).toMatchObject({ truncated: false });
    expect(classifyPaste('a'.repeat(TEXT_ATTACHMENT_MAX_CHARS + 1))).toMatchObject({ truncated: true });
  });
});

describe('nextPastedName', () => {
  it('numbers pasted-text attachments after the highest existing one', () => {
    expect(nextPastedName('粘贴的文本', [])).toBe('粘贴的文本 1.txt');
    expect(nextPastedName('粘贴的文本', ['a.png', '粘贴的文本 1.txt', '粘贴的文本 3.txt'])).toBe(
      '粘贴的文本 4.txt',
    );
  });

  it('ignores lookalike names', () => {
    expect(
      nextPastedName('Pasted text', [
        'Pasted text x.txt',
        'Pasted text 2.md',
        'Pasted text 1.5.txt',
        'My Pasted text 9.txt',
      ]),
    ).toBe('Pasted text 1.txt');
  });
});
