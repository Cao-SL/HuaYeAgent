import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isForeignNetworkPath, touchesForeignHost } from './path-guard';

// 用 path.win32 和写死的平台名，在哪个系统上都测的是 Windows 的规则
const foreign = (abs: string, roots: string[] = ['C:\\work\\app']) => isForeignNetworkPath(abs, roots, path.win32, 'win32');

describe('isForeignNetworkPath', () => {
  it('本机盘符上的路径不算', () => {
    expect(foreign('C:\\work\\app\\a.ts')).toBe(false);
    expect(foreign('D:\\other\\b.ts')).toBe(false);
  });

  it('别的主机上的共享算，斜杠方向和大小写不影响', () => {
    expect(foreign('\\\\evil-host\\share\\a.txt')).toBe(true);
    expect(foreign('//evil-host/share/a.txt')).toBe(true);
    expect(foreign('\\\\EVIL-HOST\\share')).toBe(true);
    expect(foreign('\\\\10.0.0.9\\c$\\Windows')).toBe(true);
  });

  it('根目录自己就在那个共享上时不算，换一个共享或主机仍然算', () => {
    const roots = ['\\\\nas\\projects\\app'];
    expect(foreign('\\\\nas\\projects\\app\\src\\a.ts', roots)).toBe(false);
    expect(foreign('\\\\NAS\\Projects\\other', roots)).toBe(false);
    expect(foreign('\\\\nas\\private\\a.ts', roots)).toBe(true);
    expect(foreign('\\\\nas2\\projects\\app', roots)).toBe(true);
  });

  it('设备写法（\\\\?\\、\\\\.\\）也算，包括绕到共享上的写法', () => {
    expect(foreign('\\\\?\\UNC\\evil-host\\share\\a.txt')).toBe(true);
    expect(foreign('\\\\?\\C:\\work\\app\\a.ts')).toBe(true);
    expect(foreign('\\\\.\\pipe\\x')).toBe(true);
  });

  it('别的系统上没有这类路径', () => {
    expect(isForeignNetworkPath('//evil-host/share/a.txt', [], path.posix, 'linux')).toBe(false);
    expect(isForeignNetworkPath('\\\\evil-host\\share', [], path.posix, 'darwin')).toBe(false);
  });
});

describe('touchesForeignHost', () => {
  it.runIf(process.platform === 'win32')('Windows：别的主机上的路径不经解析就判定，本机路径放行', async () => {
    const started = Date.now();
    // .invalid 是保留的顶级域，永远解析不出来；真去连的话要等好几秒才失败
    expect(await touchesForeignHost('\\\\huaye-test.invalid\\share\\a.txt', [process.cwd()])).toBe(true);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(await touchesForeignHost(path.join(process.cwd(), 'a.txt'), [process.cwd()])).toBe(false);
  });

  it.runIf(process.platform !== 'win32')('别的系统：一律放行', async () => {
    expect(await touchesForeignHost('//evil-host/share/a.txt', [process.cwd()])).toBe(false);
  });
});
