import { afterEach, describe, expect, it } from 'vitest';
import { initMainI18n, MAIN_DICTIONARIES, mt, mtText } from './i18n';

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();
}

describe('main-process i18n', () => {
  afterEach(() => initMainI18n(() => 'zh-CN'));

  it('en-US and zh-CN have the same keys and placeholders', () => {
    const zh = MAIN_DICTIONARIES['zh-CN'];
    const en = MAIN_DICTIONARIES['en-US'];
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
      expect({ key, p: placeholders(en[key]) }).toEqual({ key, p: placeholders(zh[key]) });
    }
  });

  it('reads the language from settings on every call', () => {
    let lang: 'zh-CN' | 'en-US' = 'zh-CN';
    initMainI18n(() => lang);
    expect(mt('menu.newChat')).toBe('新会话');
    lang = 'en-US';
    expect(mt('menu.newChat')).toBe('New Session');
    expect(mt('error.providerDisabled', { name: 'X' })).toBe('The model provider “X” is turned off');
  });

  it('mtText renders structured action text in the current language, falling back to stored text', () => {
    let lang: 'zh-CN' | 'en-US' = 'en-US';
    initMainI18n(() => lang);
    const ref = { key: 'action.webFetch', params: { url: 'https://example.com' } };
    expect(mtText(ref, '读取网页 https://example.com')).toBe('Fetch https://example.com');
    lang = 'zh-CN';
    expect(mtText(ref, 'x')).toBe('读取网页 https://example.com');
    expect(mtText(undefined, '旧摘要')).toBe('旧摘要');
    expect(mtText({ key: 'action.fromTheFuture' }, '旧摘要')).toBe('旧摘要');
  });

  it('falls back to Chinese when settings cannot be read', () => {
    initMainI18n(() => {
      throw new Error('database closed');
    });
    expect(mt('notify.done')).toBe('任务完成');
  });
});
