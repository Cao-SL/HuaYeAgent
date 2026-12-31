import { afterEach, describe, expect, it } from 'vitest';
import { detectLanguage, getLanguage, setLanguage, t, translate, translateText, type MessageKey } from './core';
import { enUS } from './en-US';
import { zhCN } from './zh-CN';

/** 每种复数形式里的 {占位符} 集合；翻译漏掉或拼错占位符会导致界面直接显示 {name} */
function placeholders(text: string): string[] {
  return text.split('|').map((form) =>
    [...form.matchAll(/\{(\w+)\}/g)]
      .map((m) => m[1])
      .sort()
      .join(','),
  );
}

function parity(a: Record<string, string>, b: Record<string, string>): void {
  expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
  for (const key of Object.keys(a)) {
    const pa = new Set(placeholders(a[key]!));
    const pb = new Set(placeholders(b[key]!));
    // 单复数形式数量可以不同（中文没有复数），但出现过的占位符集合必须一致
    expect({ key, placeholders: [...pb].sort() }).toEqual({ key, placeholders: [...pa].sort() });
  }
}

describe('renderer dictionaries', () => {
  it('en-US and zh-CN have the same keys and placeholders', () => {
    parity(zhCN, enUS);
  });

  it('no translation is empty', () => {
    for (const [key, value] of [...Object.entries(zhCN), ...Object.entries(enUS)]) {
      expect(value.trim(), key).not.toBe('');
    }
  });
});

describe('translate', () => {
  afterEach(() => setLanguage('zh-CN'));

  it('interpolates named params', () => {
    expect(translate('en-US', 'common.deletedName', { name: 'Foo' })).toBe('Deleted “Foo”');
    expect(translate('zh-CN', 'common.deletedName', { name: 'Foo' })).toBe('已删除「Foo」');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(translate('en-US', 'common.deletedName', { other: 1 })).toBe('Deleted “{name}”');
  });

  it('picks the plural form from count', () => {
    expect(translate('en-US', 'changes.files', { count: 1 })).toBe('1 file');
    expect(translate('en-US', 'changes.files', { count: 3 })).toBe('3 files');
    expect(translate('en-US', 'changes.files', { count: 0 })).toBe('0 files');
    expect(translate('zh-CN', 'changes.files', { count: 3 })).toBe('3 个文件');
  });

  it('falls back to Chinese, then to the key, for unknown entries', () => {
    const missing = 'does.not.exist' as MessageKey;
    expect(translate('en-US', missing)).toBe('does.not.exist');
  });

  it('t() follows the module-level language', () => {
    setLanguage('en-US');
    expect(getLanguage()).toBe('en-US');
    expect(t('common.newChat')).toBe(enUS['common.newChat']);
    setLanguage('zh-CN');
    expect(t('common.newChat')).toBe(zhCN['common.newChat']);
  });
});

describe('translateText (permission summaries and reasons)', () => {
  const summaryRef = { key: 'action.webFetch', params: { url: 'https://example.com' } };
  const reasonRef = {
    key: 'decision.networkHostsAsk',
    params: { mode: { key: 'decision.mode.ask' }, hosts: ['example.com'] },
  };

  it('formats structured refs in both languages', () => {
    expect(translateText('en-US', summaryRef, 'x')).toBe('Fetch https://example.com');
    expect(translateText('zh-CN', summaryRef, 'x')).toBe('读取网页 https://example.com');
    expect(translateText('en-US', reasonRef, 'x')).toBe('Manual mode: network access (example.com) needs confirmation');
    expect(translateText('zh-CN', reasonRef, 'x')).toBe('手动模式：访问网络（example.com）需要确认');
  });

  it('falls back to the stored text for legacy rows and unknown keys', () => {
    expect(translateText('en-US', undefined, '读取 a.txt')).toBe('读取 a.txt');
    expect(translateText('en-US', { key: 'action.fromNewerVersion' }, '旧文本')).toBe('旧文本');
    expect(translateText('en-US', { key: 'common.newChat', params: { x: { key: 'missing' } } }, '旧文本')).toBe('旧文本');
  });
});

describe('detectLanguage', () => {
  it('maps Chinese system locales to zh-CN and everything else to en-US', () => {
    expect(detectLanguage('zh-CN')).toBe('zh-CN');
    expect(detectLanguage('zh-TW')).toBe('zh-CN');
    expect(detectLanguage('en-US')).toBe('en-US');
    expect(detectLanguage('ja')).toBe('en-US');
    expect(detectLanguage(undefined)).toBe('en-US');
  });
});
