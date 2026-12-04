import { describe, expect, it } from 'vitest';
import { injectStaticHead } from './html-preview';

const CSP = 'http-equiv="Content-Security-Policy"';

describe('injectStaticHead', () => {
  it('插在 <head> 开头，页面自己的 meta 之前', () => {
    const out = injectStaticHead('<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body></body></html>');
    expect(out.startsWith('<!doctype html><html><head><meta http-equiv=')).toBe(true);
    expect(out.indexOf(CSP)).toBeLessThan(out.indexOf('charset'));
  });

  it('没有 head 时在 html 后补一个，doctype 保持在最前', () => {
    const out = injectStaticHead('<!DOCTYPE html>\n<html lang="zh"><body>hi</body></html>');
    expect(out.startsWith('<!DOCTYPE html>\n<html lang="zh"><head><meta')).toBe(true);
  });

  it('片段和只有 doctype 的文档也能注入', () => {
    expect(injectStaticHead('<p>hi</p>').startsWith('<meta')).toBe(true);
    expect(injectStaticHead('<!doctype html><p>hi</p>').startsWith('<!doctype html><meta')).toBe(true);
  });

  it('CSP 禁止脚本与连接，base 指向给定目录并转义', () => {
    const out = injectStaticHead('<p></p>', 'huaye-file://local/p/a"b/');
    expect(out).toContain("default-src 'none'");
    expect(out).not.toContain('script-src');
    expect(out).toContain('<base href="huaye-file://local/p/a&quot;b/" target="_blank">');
  });

  it('不把 <header> 误认为 <head>', () => {
    const out = injectStaticHead('<header>x</header>');
    expect(out.startsWith('<meta')).toBe(true);
  });
});
