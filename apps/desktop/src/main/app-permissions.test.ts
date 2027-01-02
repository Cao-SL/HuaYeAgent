import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allowAppPermission, type AppPage, type PermissionDetails } from './app-permissions';

const file = resolve('应用 目录', 'app.asar', 'out', 'renderer', 'index.html');
const built: AppPage = { file };
const dev: AppPage = { devUrl: 'http://localhost:5173', file };
const fileUrl = pathToFileURL(file).href;

const cases: Array<[string, AppPage, PermissionDetails]> = [
  ['开发', dev, { isMainFrame: true, requestingUrl: 'http://localhost:5173/', securityOrigin: 'http://localhost:5173/' }],
  ['构建后', built, { isMainFrame: true, requestingUrl: fileUrl, securityOrigin: 'file:///' }],
];

describe.each(cases)('麦克风权限（%s）', (_name, page, own) => {
  const request = (patch: Partial<PermissionDetails>): boolean => allowAppPermission('media', { ...own, mediaTypes: ['audio'], ...patch }, page);
  const check = (patch: Partial<PermissionDetails>): boolean => allowAppPermission('media', { ...own, mediaType: 'audio', ...patch }, page);

  it('应用自己的页面只要声音时放行，副窗口也一样', () => {
    expect(request({})).toBe(true);
    expect(check({})).toBe(true);
    expect(check({ securityOrigin: undefined })).toBe(true);
    expect(request({ requestingUrl: `${own.requestingUrl}#/c/abc` })).toBe(true);
  });

  it('带摄像头、类型不明的拒绝', () => {
    expect(request({ mediaTypes: ['video'] })).toBe(false);
    expect(request({ mediaTypes: ['audio', 'video'] })).toBe(false);
    expect(request({ mediaTypes: [] })).toBe(false);
    expect(check({ mediaType: 'video' })).toBe(false);
    expect(check({ mediaType: 'unknown' })).toBe(false);
    expect(check({ mediaType: undefined })).toBe(false);
  });

  it('沙箱 iframe 拒绝', () => {
    expect(request({ isMainFrame: false, requestingUrl: 'about:srcdoc', securityOrigin: '' })).toBe(false);
    // 检查时 Electron 给的是主页面的地址，只剩来源能认出它
    expect(check({ securityOrigin: '' })).toBe(false);
    expect(check({ securityOrigin: 'null' })).toBe(false);
  });

  it('别的来源拒绝', () => {
    for (const requestingUrl of ['https://example.com/', 'http://localhost:9999/', pathToFileURL(join(file, '..', 'other.html')).href, 'about:blank', '', undefined]) {
      expect(request({ requestingUrl })).toBe(false);
    }
    expect(check({ securityOrigin: 'https://example.com/' })).toBe(false);
  });
});

it('其他权限保持 Electron 的默认行为', () => {
  const frame: PermissionDetails = { isMainFrame: false, requestingUrl: 'about:srcdoc' };
  for (const p of ['clipboard-sanitized-write', 'clipboard-read', 'notifications', 'fullscreen', 'openExternal']) {
    expect(allowAppPermission(p, frame, built)).toBe(true);
  }
  expect(allowAppPermission('deprecated-sync-clipboard-read', frame, built)).toBe(false);
});
