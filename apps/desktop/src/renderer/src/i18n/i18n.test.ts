import { afterEach, describe, expect, it } from 'vitest';
import { detectLanguage, getLanguage, setLanguage, t, translate, type MessageKey } from './core';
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

describe('detectLanguage', () => {
  it('maps Chinese system locales to zh-CN and everything else to en-US', () => {
    expect(detectLanguage('zh-CN')).toBe('zh-CN');
    expect(detectLanguage('zh-TW')).toBe('zh-CN');
    expect(detectLanguage('en-US')).toBe('en-US');
    expect(detectLanguage('ja')).toBe('en-US');
    expect(detectLanguage(undefined)).toBe('en-US');
  });
});
