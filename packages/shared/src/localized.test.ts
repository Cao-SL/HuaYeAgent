import { describe, expect, it } from 'vitest';
import {
  ACTION_TEXT_EN,
  ACTION_TEXT_ZH,
  actionText,
  localizeAction,
  localizedTextSchema,
  lt,
  summaryOf,
  type LocalizedText,
} from './localized';

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

describe('action text templates', () => {
  it('en-US covers exactly the zh-CN keys with the same placeholders', () => {
    expect(Object.keys(ACTION_TEXT_EN).sort()).toEqual(Object.keys(ACTION_TEXT_ZH).sort());
    for (const [key, zh] of Object.entries(ACTION_TEXT_ZH)) {
      const en = ACTION_TEXT_EN[key as keyof typeof ACTION_TEXT_ZH];
      expect({ key, p: placeholders(en) }).toEqual({ key, p: placeholders(zh) });
    }
  });
});

describe('formatLocalized', () => {
  const reason = lt('decision.execUnsafe', {
    mode: lt('decision.mode.ask'),
    issues: [lt('decision.unsafe.heredoc'), lt('decision.unsafe.quoteUnclosed')],
  });

  it('renders nested refs and lists with the language separator', () => {
    expect(actionText(reason)).toBe('手动模式：命令包含 heredoc、引号未闭合，无法安全判定，需要确认');
    expect(localizeAction(reason, 'en-US')).toBe(
      'Manual mode: the command contains a heredoc, has an unclosed quote, so it can’t be checked safely and needs confirmation',
    );
  });

  it('picks plural forms by count only in languages that have them', () => {
    expect(localizeAction(lt('action.patchMany', { count: 1 }), 'en-US')).toBe('Modify 1 file');
    expect(localizeAction(lt('action.patchMany', { count: 3 }), 'en-US')).toBe('Modify 3 files');
    expect(actionText(lt('action.patchMany', { count: 3 }))).toBe('修改 3 个文件');
  });

  it('does not treat a literal | in a template as a plural separator without count', () => {
    expect(localizeAction(lt('decision.blacklist.remoteScriptPipe'), 'en-US')).toContain('(curl … | sh)');
  });

  it('returns null for unknown keys at any depth so callers can fall back to stored text', () => {
    expect(localizeAction({ key: 'action.removedLater' }, 'en-US')).toBeNull();
    expect(
      localizeAction({ key: 'decision.ruleAllow', params: { pattern: { key: 'nope' } } }, 'en-US'),
    ).toBeNull();
    // 原型链上的名字不能被当成模板
    expect(localizeAction({ key: 'constructor' }, 'en-US')).toBeNull();
  });

  it('summaryOf keeps the Chinese summary and the ref in sync', () => {
    const s = summaryOf('action.webFetch', { url: 'https://example.com' });
    expect(s.summary).toBe('读取网页 https://example.com');
    expect(localizeAction(s.summaryRef, 'en-US')).toBe('Fetch https://example.com');
  });
});

describe('localizedTextSchema', () => {
  it('accepts nested refs and lists, rejects malformed data', () => {
    const ok: LocalizedText = { key: 'a', params: { n: 1, s: 'x', r: { key: 'b' }, l: ['y', { key: 'c' }] } };
    expect(localizedTextSchema.safeParse(ok).success).toBe(true);
    expect(localizedTextSchema.safeParse({ bad: 1 }).success).toBe(false);
    expect(localizedTextSchema.safeParse({ key: 'a', params: { x: { nokey: true } } }).success).toBe(false);
  });
});
