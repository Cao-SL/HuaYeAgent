/**
 * 电脑操作的辅助脚本（ADR 0005 §3）：在系统自带的 Windows PowerShell 里用 Add-Type 编译一小段 C#，
 * 直接调 user32 / dwmapi。不加原生依赖。
 *
 * 这段文字整个经标准输入送给 powershell.exe，不落盘、不进启动参数。
 * 写的时候注意：不要出现反引号、反斜杠和「美元符号加花括号」，否则要在 TS 的模板串里转义，容易出错；
 * PowerShell 里的换行用 [char]10。C# 要能被 .NET Framework 自带的编译器编译（C# 5：没有 out var、没有字符串插值）。
 */
export const HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
$stdout = [Console]::OpenStandardOutput()
function Send($o) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($o | ConvertTo-Json -Compress -Depth 6) + [char]10)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}
try {
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class HuayeWindow {
  public long hwnd { get; set; }
  public long pid { get; set; }
  public string path { get; set; }
  public string description { get; set; }
  public string title { get; set; }
  public bool minimized { get; set; }
}

public class HuayeShot {
  public string error { get; set; }
  public string png { get; set; }
  public int width { get; set; }
  public int height { get; set; }
  public bool blank { get; set; }
}

public static class HuayeWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowAttributeInt(IntPtr h, int attr, out int v, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint n);

  public static void Init() {
    // 按物理像素工作：否则高缩放的屏幕上拿到的窗口大小是缩过的
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
  }

  static string Text(IntPtr h) { StringBuilder sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  static string ClassOf(IntPtr h) { StringBuilder sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }

  public static string PathOf(uint pid) {
    // 只要「查询有限信息」的权限：别的用户、提了权的进程也能问到路径
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "";
    try {
      StringBuilder sb = new StringBuilder(1024); uint n = 1024;
      return QueryFullProcessImageName(p, 0, sb, ref n) ? sb.ToString() : "";
    } finally { CloseHandle(p); }
  }

  static string Describe(string path) {
    try { string d = FileVersionInfo.GetVersionInfo(path).FileDescription; return d == null ? "" : d.Trim(); } catch (Exception) { return ""; }
  }

  // 商店应用的顶层窗口都属于 ApplicationFrameHost，真正的程序是里面另一个进程的子窗口
  static uint RealPid(IntPtr h, uint pid, string path) {
    if (!path.EndsWith("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) return pid;
    uint found = 0;
    EnumChildWindows(h, delegate(IntPtr c, IntPtr l) {
      uint cp; GetWindowThreadProcessId(c, out cp);
      if (cp != pid && cp != 0) { found = cp; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static uint OwnerOf(IntPtr h, out string path) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    path = PathOf(pid);
    uint real = RealPid(h, pid, path);
    if (real != pid) { pid = real; path = real == 0 ? "" : PathOf(real); }
    return pid;
  }

  // 按叠放次序从上到下
  public static List<HuayeWindow> List() {
    List<HuayeWindow> all = new List<HuayeWindow>();
    Dictionary<string, string> described = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      int cloaked = 0;
      if (DwmGetWindowAttributeInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;
      string title = Text(h);
      if (title.Length == 0) return true;
      string cls = ClassOf(h);
      if (cls == "Progman" || cls == "WorkerW") return true;
      string path; uint pid = OwnerOf(h, out path);
      if (pid == 0 || path.Length == 0) return true;
      string d;
      if (!described.TryGetValue(path, out d)) { d = Describe(path); described[path] = d; }
      HuayeWindow w = new HuayeWindow();
      w.hwnd = h.ToInt64(); w.pid = pid; w.path = path; w.description = d; w.title = title; w.minimized = IsIconic(h);
      all.Add(w);
      return true;
    }, IntPtr.Zero);
    return all;
  }

  // expectPath：调用方以为这个窗口属于哪个程序。句柄可能已经被别的程序的窗口复用，对不上就不截
  public static HuayeShot Capture(long handle, string expectPath, int maxSide) {
    HuayeShot s = new HuayeShot();
    IntPtr h = new IntPtr(handle);
    if (!IsWindow(h) || !IsWindowVisible(h)) { s.error = "gone"; return s; }
    string path; OwnerOf(h, out path);
    if (!string.Equals(path, expectPath, StringComparison.OrdinalIgnoreCase)) { s.error = "changed"; return s; }
    if (IsIconic(h)) { s.error = "minimized"; return s; }

    RECT phys; GetWindowRect(h, out phys);
    RECT frame; if (DwmGetWindowAttribute(h, 9, out frame, 16) != 0) frame = phys;
    // PrintWindow 按目标窗口自己的缩放来画。不感知缩放的老程序画出来比屏幕上小，按屏幕上的大小建位图就只占左上一块
    RECT own = phys;
    try {
      IntPtr old = SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(h));
      if (old != IntPtr.Zero) { GetWindowRect(h, out own); SetThreadDpiAwarenessContext(old); }
    } catch (Exception) { own = phys; }
    int ow = own.R - own.L, oh = own.B - own.T, pw = phys.R - phys.L, ph = phys.B - phys.T;
    if (ow <= 0 || oh <= 0 || pw <= 0 || ph <= 0) { s.error = "empty"; return s; }
    double sx = (double)ow / pw, sy = (double)oh / ph;

    using (Bitmap full = new Bitmap(ow, oh, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc(); bool ok;
        try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
        if (!ok) { s.error = "capture-failed"; return s; }
      }
      // 去掉窗口四周看不见的那圈边框（拖动大小用的）
      int cx = (int)Math.Round((frame.L - phys.L) * sx), cy = (int)Math.Round((frame.T - phys.T) * sy);
      int cw = Math.Min(ow - cx, (int)Math.Round((frame.R - frame.L) * sx)), ch = Math.Min(oh - cy, (int)Math.Round((frame.B - frame.T) * sy));
      if (cx < 0 || cy < 0 || cw <= 0 || ch <= 0) { cx = 0; cy = 0; cw = ow; ch = oh; }

      // 有的程序（独占显卡画面的）截出来是全黑的：抽样看一下，告诉调用方
      bool blank = true;
      for (int i = 1; i < 16 && blank; i++) for (int j = 1; j < 16 && blank; j++) {
        Color c = full.GetPixel(cx + cw * i / 16, cy + ch * j / 16);
        if (c.R != 0 || c.G != 0 || c.B != 0) blank = false;
      }

      double k = Math.Min(1.0, (double)maxSide / Math.Max(cw, ch));
      int tw = Math.Max(1, (int)Math.Round(cw * k)), th = Math.Max(1, (int)Math.Round(ch * k));
      using (Bitmap scaled = new Bitmap(tw, th, PixelFormat.Format24bppRgb)) {
        using (Graphics g2 = Graphics.FromImage(scaled)) {
          g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g2.DrawImage(full, new Rectangle(0, 0, tw, th), new Rectangle(cx, cy, cw, ch), GraphicsUnit.Pixel);
        }
        using (MemoryStream ms = new MemoryStream()) { scaled.Save(ms, ImageFormat.Png); s.png = Convert.ToBase64String(ms.ToArray()); }
      }
      s.width = tw; s.height = th; s.blank = blank;
    }
    return s;
  }
}
'@
  [HuayeWin]::Init()
} catch {
  Send @{ ready = $false; error = [string]$_.Exception.Message }
  exit 1
}
Send @{ ready = $true }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq '') { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    switch ([string]$req.op) {
      'ping' { Send @{ id = $id; ok = $true } }
      'list' { Send @{ id = $id; ok = $true; windows = @([HuayeWin]::List()) } }
      'shot' {
        $s = [HuayeWin]::Capture([long]$req.hwnd, [string]$req.path, [int]$req.maxSide)
        if ($s.error) { Send @{ id = $id; ok = $false; error = $s.error } }
        else { Send @{ id = $id; ok = $true; png = $s.png; width = $s.width; height = $s.height; blank = $s.blank } }
      }
      default { Send @{ id = $id; ok = $false; error = 'unknown-op' } }
    }
  } catch {
    Send @{ id = $id; ok = $false; error = 'failed'; detail = [string]$_.Exception.Message }
  }
}
`;

/**
 * 引导命令：唯一出现在启动参数里的东西，内容固定。
 * 从标准输入读第一行（base64 的脚本）并执行；走 -Command 而不是 -File，所以不涉及脚本的执行策略。
 */
export const HELPER_BOOTSTRAP =
  '$s=[Console]::In.ReadLine();& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s))))';
