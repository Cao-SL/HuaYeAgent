import { describe, expect, it } from 'vitest';
import { appId, appOf, blockReason, groupApps, isViewOnly, matchApps, nameMatches, pickByName, type ComputerWindow } from './apps';

const SELF = 'C:\\Program Files\\HuaYe Agent\\HuaYe Agent.exe';
let next = 100;
const win = (path: string, title: string, description = '', minimized = false): ComputerWindow => ({ hwnd: next++, pid: next++, path, description, title, minimized });

const excelA = win('C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE', '预算.xlsx - Excel', 'Microsoft Excel');
const excelB = win('C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE', '报表.xlsx - Excel', 'Microsoft Excel');
const notepad = win('C:\\Windows\\System32\\notepad.exe', '密码.txt - 记事本', '记事本');
const wechat = win('D:\\Tencent\\WeChat\\WeChat.exe', '微信', '微信');
const onePassword = win('C:\\Users\\a\\AppData\\Local\\1Password\\app\\8\\1Password.exe', '1Password', '1Password');
const self = win(SELF, 'HuaYe Agent', 'HuaYe Agent');
const bare = win('D:\\Tools\\fm.exe', '文件', '');

describe('程序的身份和归组', () => {
  it('身份是完整路径（不分大小写）；名字用程序自己的说明，没有就用文件名', () => {
    expect(appId('C:\\A\\B.EXE')).toBe('c:\\a\\b.exe');
    expect(appOf(excelA)).toEqual({ id: excelA.path.toLowerCase(), name: 'Microsoft Excel', exe: 'EXCEL.EXE', path: excelA.path });
    expect(appOf(bare)).toMatchObject({ name: 'fm', exe: 'fm.exe' });
  });

  it('同一个程序的窗口归到一起，先后按叠放次序', () => {
    const apps = groupApps([notepad, excelA, wechat, excelB]);
    expect(apps.map((a) => a.exe)).toEqual(['notepad.exe', 'EXCEL.EXE', 'WeChat.exe']);
    expect(apps[1]!.windows.map((w) => w.title)).toEqual(['预算.xlsx - Excel', '报表.xlsx - Excel']);
  });

  it('同名但在别处的程序不是同一个', () => {
    const other = win('D:\\Downloads\\EXCEL.EXE', '假的', 'Microsoft Excel');
    expect(groupApps([excelA, other])).toHaveLength(2);
  });
});

describe('名字匹配', () => {
  const excel = appOf(excelA);
  it.each(['Excel', 'excel.exe', 'EXCEL', 'Microsoft Excel', 'microsoft excel', 'exc'])('「%s」对得上 Excel', (n) => expect(nameMatches(n, excel)).toBe(true));
  it.each(['', '  ', 'ex', 'Word', 'e', '预算', '预算.xlsx'])('「%s」对不上 Excel（标题不算，太短的不算）', (n) => expect(nameMatches(n, excel)).toBe(false));
  it('中文名两个字就够；「微信电脑版」对得上说明是「微信」的程序', () => {
    expect(nameMatches('微信', appOf(wechat))).toBe(true);
    expect(nameMatches('微信电脑版', appOf(wechat))).toBe(true);
    expect(nameMatches('记事本', appOf(notepad))).toBe(true);
    expect(nameMatches('记', appOf(notepad))).toBe(false);
  });
  it('文件名只有两个字母的程序：写全了才对得上', () => {
    expect(nameMatches('fm', appOf(bare))).toBe(true);
    expect(nameMatches('fm.exe', appOf(bare))).toBe(true);
    expect(nameMatches('some fm tool', appOf(bare))).toBe(false);
  });
});

describe('pickByName', () => {
  const ps5 = appOf(win('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'a', 'Windows PowerShell 5.1'));
  const ps7 = appOf(win('C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'b', 'PowerShell 7'));
  it('完全对上的优先：「powershell」只指 powershell.exe，不带上说明里有这个词的 pwsh', () => {
    expect(pickByName('powershell', [ps7, ps5])).toEqual([ps5]);
    expect(pickByName('PowerShell.exe', [ps7, ps5])).toEqual([ps5]);
    expect(pickByName('PowerShell 7', [ps7, ps5])).toEqual([ps7]);
    expect(pickByName('pwsh', [ps7, ps5])).toEqual([ps7]);
  });
  it('没有完全对上的：模糊对上的都算', () => {
    expect(pickByName('power', [ps7, ps5])).toEqual([ps7, ps5]);
    expect(pickByName('Excel', [ps7, ps5])).toEqual([]);
    expect(pickByName('', [ps7, ps5])).toEqual([]);
  });
});

describe('不能授权的名单', () => {
  it('本应用自己、密码管理器、系统的登录和安全界面', () => {
    expect(blockReason(SELF.toUpperCase(), SELF)).toBe('self');
    expect(blockReason(onePassword.path, SELF)).toBe('password');
    expect(blockReason('C:\\Program Files\\KeePassXC\\KeePassXC.exe', SELF)).toBe('password');
    expect(blockReason('C:\\Windows\\System32\\LogonUI.exe', SELF)).toBe('system');
    expect(blockReason('C:\\Windows\\System32\\consent.exe', SELF)).toBe('system');
    expect(blockReason('C:\\Windows\\System32\\CredentialUIBroker.exe', SELF)).toBe('system');
    expect(blockReason(excelA.path, SELF)).toBeNull();
    expect(blockReason(notepad.path, SELF)).toBeNull();
  });
});

describe('只能看、不能操作的程序', () => {
  const only = (path: string, console = false): boolean => isViewOnly(groupApps([{ ...win(path, 't', ''), console }])[0]!);
  it('终端、代码编辑器、浏览器、系统工具，不分大小写', () => {
    for (const exe of ['cmd.exe', 'PowerShell.exe', 'WindowsTerminal.exe', 'Code.exe', 'chrome.exe', 'msedge.exe', 'explorer.exe', 'regedit.exe']) {
      expect(only(`C:\\x\\${exe}`), exe).toBe(true);
    }
    for (const exe of ['EXCEL.EXE', 'notepad.exe', 'WeChat.exe']) expect(only(`C:\\x\\${exe}`), exe).toBe(false);
  });
  it('命令行窗口算在里面跑的程序头上：按窗口认，不看文件名', () => {
    expect(only('C:\\Python\\python.exe')).toBe(false);
    expect(only('C:\\Python\\python.exe', true)).toBe(true);
  });
});

describe('matchApps', () => {
  const running = groupApps([excelA, excelB, notepad, wechat, onePassword, self]);
  it('对上的、没对上的、不能授权的分开；同一个程序只出现一次', () => {
    const m = matchApps(['Excel', 'excel.exe', 'Photoshop', '1Password', 'HuaYe Agent', '微信'], running, SELF);
    expect(m.matched.map((a) => a.exe)).toEqual(['EXCEL.EXE', 'WeChat.exe']);
    // 没在运行的和不能授权的不分开报：不借此透露某个程序是不是开着
    expect(m.unmatched).toEqual(['Photoshop', '1Password', 'HuaYe Agent']);
    expect(m.blocked.map((b) => [b.app.exe, b.reason])).toEqual([
      ['1Password.exe', 'password'],
      ['HuaYe Agent.exe', 'self'],
    ]);
  });
  it('一个名字对上几个程序：都放到卡上让用户挑', () => {
    const other = win('D:\\Downloads\\EXCEL.EXE', '假的', 'Microsoft Excel');
    const m = matchApps(['Excel'], groupApps([excelA, other]), SELF);
    expect(m.matched.map((a) => a.path)).toEqual([excelA.path, other.path]);
  });
});
