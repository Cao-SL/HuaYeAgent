import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ConsoleBuffer, clickScript, describeLoadError, hostOf, isLocalHost, normalizeUrl, pageTextScript, typeScript } from './browser-page';

describe('normalizeUrl', () => {
  it.each([
    ['localhost:5173', 'http://localhost:5173/'],
    ['localhost', 'http://localhost/'],
    ['127.0.0.1:3000/a?b=1#c', 'http://127.0.0.1:3000/a?b=1#c'],
    ['[::1]:8080', 'http://[::1]:8080/'],
    ['app.localhost:3000', 'http://app.localhost:3000/'],
    ['example.com', 'https://example.com/'],
    ['example.com:8443/x', 'https://example.com:8443/x'],
    ['  http://example.com  ', 'http://example.com/'],
    ['HTTPS://Example.com', 'https://example.com/'],
    ['localhost.evil.com', 'https://localhost.evil.com/'],
  ])('%s → %s', (input, out) => expect(normalizeUrl(input)).toBe(out));

  it.each(['', '   ', 'hello world', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'chrome://gpu', 'http://'])('拒绝 %j', (input) =>
    expect(normalizeUrl(input)).toBeNull(),
  );
});

describe('isLocalHost', () => {
  const local = (url: string) => isLocalHost(hostOf(url)!);
  it('只认本机地址', () => {
    for (const u of ['http://localhost:1', 'http://127.0.0.1', 'http://[::1]:3', 'http://a.b.localhost']) expect(local(u), u).toBe(true);
    for (const u of ['http://localhost@evil.com', 'http://localhost.evil.com', 'http://notlocalhost', 'http://192.168.1.2', 'http://0.0.0.0', 'http://127.0.0.1.nip.io']) expect(local(u), u).toBe(false);
  });
});

describe('页面脚本', () => {
  it('参数里的引号、反引号、换行、行分隔符都只是数据', () => {
    const evil = '"]\'); globalThis.pwned = 1; //`${1}`\n\u2028\\';
    let seen: unknown;
    const ctx: Record<string, unknown> = {
      document: {
        querySelectorAll: (s: string) => {
          seen = s;
          return [];
        },
      },
    };
    for (const script of [clickScript({ selector: evil }), typeScript(evil, evil, true)]) {
      expect(script).not.toContain('\u2028');
      expect(runInNewContext(script, ctx)).toMatchObject({ ok: false, error: 'not-found' });
      expect(seen).toBe(evil);
    }
    expect(ctx.pwned).toBeUndefined();
  });

  it('选择器写错时说明原因', () => {
    const document = {
      querySelectorAll: () => {
        throw new SyntaxError('bad');
      },
    };
    expect(runInNewContext(clickScript({ selector: '#(' }), { document })).toMatchObject({ error: 'bad-selector' });
  });

  it('取文字时截断并给出总长度', () => {
    expect(runInNewContext(pageTextScript(3), { document: { body: { innerText: 'abcdef' } } })).toEqual({ text: 'abc', total: 6 });
    expect(runInNewContext(pageTextScript(3), { document: { body: null } })).toEqual({ text: '', total: 0 });
  });
});

describe('ConsoleBuffer', () => {
  it('只留最近 200 条，超长的截断', () => {
    const b = new ConsoleBuffer();
    for (let i = 0; i < 205; i++) b.push({ level: 'info', message: `m${i}` });
    expect(b.list()).toHaveLength(200);
    expect(b.list()[0]!.message).toBe('m5');
    b.push({ level: 'error', message: 'x'.repeat(5000) });
    expect(b.list().at(-1)!.message).toHaveLength(2001);
    b.clear();
    expect(b.list()).toEqual([]);
  });
});

it('describeLoadError 给出两种语言的原因', () => {
  expect(describeLoadError('ERR_CONNECTION_REFUSED', 'zh-CN')).toContain('服务可能没有启动');
  expect(describeLoadError('ERR_CERT_DATE_INVALID', 'en-US')).toContain('certificate');
  expect(describeLoadError('ERR_SOMETHING', 'zh-CN')).toContain('ERR_SOMETHING');
});
