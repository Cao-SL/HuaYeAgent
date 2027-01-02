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
using System.Threading;

public class HuayeWindow {
  public long hwnd { get; set; }
  public long pid { get; set; }
  public string path { get; set; }
  public string description { get; set; }
  public string title { get; set; }
  public bool minimized { get; set; }
  public bool console { get; set; }
}

public class HuayeShot {
  public string error { get; set; }
  public string png { get; set; }
  public int width { get; set; }
  public int height { get; set; }
  public bool blank { get; set; }
  public int frameW { get; set; }
  public int frameH { get; set; }
  public int regionX { get; set; }
  public int regionY { get; set; }
  public int regionW { get; set; }
  public int regionH { get; set; }
}

public class HuayeAct {
  public string error { get; set; }
  public int sent { get; set; }
  public long by { get; set; }
}

public static class HuayeWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint size, time; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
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
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, out int value, int size, out int needed);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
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

  // 控制台窗口：里面是什么程序都一样，往里输入就是在命令行里输入
  static bool IsConsole(string cls) { return cls == "ConsoleWindowClass" || cls == "CASCADIA_HOSTING_WINDOW_CLASS" || cls == "PseudoConsoleWindow"; }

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
      w.hwnd = h.ToInt64(); w.pid = pid; w.path = path; w.description = d; w.title = title; w.minimized = IsIconic(h); w.console = IsConsole(cls);
      all.Add(w);
      return true;
    }, IntPtr.Zero);
    return all;
  }

  static RECT FrameOf(IntPtr h) {
    RECT r; if (DwmGetWindowAttribute(h, 9, out r, 16) != 0) GetWindowRect(h, out r);
    return r;
  }

  // 画一个窗口，去掉四周看不见的那圈边框（拖动大小用的）。位图按窗口自己眼里的像素，可能比屏幕上小
  static Bitmap Render(IntPtr h, out string error) {
    error = null;
    RECT phys; GetWindowRect(h, out phys);
    RECT frame = FrameOf(h);
    // PrintWindow 按目标窗口自己的缩放来画。不感知缩放的老程序画出来比屏幕上小，按屏幕上的大小建位图就只占左上一块
    RECT own = phys;
    try {
      IntPtr old = SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(h));
      if (old != IntPtr.Zero) { GetWindowRect(h, out own); SetThreadDpiAwarenessContext(old); }
    } catch (Exception) { own = phys; }
    int ow = own.R - own.L, oh = own.B - own.T, pw = phys.R - phys.L, ph = phys.B - phys.T;
    if (ow <= 0 || oh <= 0 || pw <= 0 || ph <= 0) { error = "empty"; return null; }
    double sx = (double)ow / pw, sy = (double)oh / ph;
    using (Bitmap full = new Bitmap(ow, oh, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc(); bool ok;
        try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
        if (!ok) { error = "capture-failed"; return null; }
      }
      int cx = (int)Math.Round((frame.L - phys.L) * sx), cy = (int)Math.Round((frame.T - phys.T) * sy);
      int cw = Math.Min(ow - cx, (int)Math.Round((frame.R - frame.L) * sx)), ch = Math.Min(oh - cy, (int)Math.Round((frame.B - frame.T) * sy));
      if (cx < 0 || cy < 0 || cw <= 0 || ch <= 0) { cx = 0; cy = 0; cw = ow; ch = oh; }
      Bitmap cut = new Bitmap(cw, ch, PixelFormat.Format24bppRgb);
      using (Graphics g2 = Graphics.FromImage(cut)) g2.DrawImage(full, new Rectangle(0, 0, cw, ch), new Rectangle(cx, cy, cw, ch), GraphicsUnit.Pixel);
      return cut;
    }
  }

  // 菜单、下拉列表是单独的顶层窗口，没有标题。不把它们画上去，AI 点开菜单之后就什么也看不到
  static bool IsPopup(IntPtr h, IntPtr main, uint pid) {
    if (h == main || h == IntPtr.Zero || !IsWindowVisible(h)) return false;
    uint p; GetWindowThreadProcessId(h, out p);
    if (p != pid) return false;
    string cls = ClassOf(h);
    if (cls == "#32768") return true;
    return cls != "SysShadow" && Text(h).Length == 0;
  }

  // 叠在主窗口上面的弹出层，从下到上
  static List<IntPtr> Popups(IntPtr main, RECT frame) {
    List<IntPtr> found = new List<IntPtr>();
    uint pid; GetWindowThreadProcessId(main, out pid);
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (h == main) return false;
      if (!IsPopup(h, main, pid)) return true;
      int cloaked = 0;
      if (DwmGetWindowAttributeInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      // 鼠标点不到的是阴影、光晕这类装饰
      if ((GetWindowLong(h, -20) & 0x20) != 0) return true;
      RECT r = FrameOf(h);
      if (r.R - r.L < 16 || r.B - r.T < 16) return true;
      if (r.L > frame.R + 8 || r.R < frame.L - 8 || r.T > frame.B + 8 || r.B < frame.T - 8) return true;
      if (found.Count < 8) found.Insert(0, h);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // expectPath：调用方以为这个窗口属于哪个程序。句柄可能已经被别的程序的窗口复用，对不上就不动它
  static string Verify(IntPtr h, string expectPath) {
    if (!IsWindow(h) || !IsWindowVisible(h)) return "gone";
    string path; OwnerOf(h, out path);
    if (!string.Equals(path, expectPath, StringComparison.OrdinalIgnoreCase)) return "changed";
    return IsIconic(h) ? "minimized" : null;
  }

  public static HuayeShot Capture(long handle, string expectPath, int maxSide) {
    HuayeShot s = new HuayeShot();
    IntPtr h = new IntPtr(handle);
    s.error = Verify(h, expectPath);
    if (s.error != null) return s;
    RECT frame = FrameOf(h);
    int fw = frame.R - frame.L, fh = frame.B - frame.T;
    if (fw <= 0 || fh <= 0) { s.error = "empty"; return s; }

    string error;
    using (Bitmap body = Render(h, out error)) {
      if (body == null) { s.error = error; return s; }
      // 有的程序（独占显卡画面的）截出来是全黑的：抽样看一下，告诉调用方
      bool blank = true;
      for (int i = 1; i < 16 && blank; i++) for (int j = 1; j < 16 && blank; j++) {
        Color c = body.GetPixel(body.Width * i / 16, body.Height * j / 16);
        if (c.R != 0 || c.G != 0 || c.B != 0) blank = false;
      }

      // 画面范围：主窗口和弹出层合起来，弹出层可能伸到窗口外面
      List<IntPtr> popups = Popups(h, frame);
      RECT all = frame;
      foreach (IntPtr p in popups) {
        RECT r = FrameOf(p);
        all.L = Math.Min(all.L, r.L); all.T = Math.Min(all.T, r.T); all.R = Math.Max(all.R, r.R); all.B = Math.Max(all.B, r.B);
      }
      int aw = all.R - all.L, ah = all.B - all.T;
      double sx = (double)body.Width / fw, sy = (double)body.Height / fh;
      double k = Math.Min(1.0, (double)maxSide / Math.Max(aw * sx, ah * sy));
      int tw = Math.Max(1, (int)Math.Round(aw * sx * k)), th = Math.Max(1, (int)Math.Round(ah * sy * k));
      using (Bitmap canvas = new Bitmap(tw, th, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(canvas)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.Clear(Color.Gray);
          Place(g, body, frame, all, tw, th);
          foreach (IntPtr p in popups) {
            string skipped;
            using (Bitmap b = Render(p, out skipped)) if (b != null) Place(g, b, FrameOf(p), all, tw, th);
          }
        }
        using (MemoryStream ms = new MemoryStream()) { canvas.Save(ms, ImageFormat.Png); s.png = Convert.ToBase64String(ms.ToArray()); }
      }
      s.width = tw; s.height = th; s.blank = blank;
      s.frameW = fw; s.frameH = fh; s.regionX = all.L - frame.L; s.regionY = all.T - frame.T; s.regionW = aw; s.regionH = ah;
    }
    return s;
  }

  static void Place(Graphics g, Bitmap b, RECT at, RECT all, int tw, int th) {
    double kx = (double)tw / (all.R - all.L), ky = (double)th / (all.B - all.T);
    int l = (int)Math.Round((at.L - all.L) * kx), t = (int)Math.Round((at.T - all.T) * ky);
    int r = (int)Math.Round((at.R - all.L) * kx), d = (int)Math.Round((at.B - all.T) * ky);
    g.DrawImage(b, new Rectangle(l, t, r - l, d - t), new Rectangle(0, 0, b.Width, b.Height), GraphicsUnit.Pixel);
  }

  // ---- 操作 ----

  static uint lastOwnInput = 0;

  static void Post(List<INPUT> list) {
    INPUT[] a = list.ToArray();
    uint n = SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT)));
    lastOwnInput = GetTickCount();
    // 锁屏、系统的提权界面在前面时一个也发不出去
    if (n != a.Length) throw new InvalidOperationException("blocked");
  }

  static INPUT Key(int vk, int ch, bool up) {
    INPUT i = new INPUT(); i.type = 1;
    uint flags = up ? 2u : 0u;
    if (vk != 0) {
      i.u.ki.vk = (ushort)vk; i.u.ki.scan = (ushort)MapVirtualKey((uint)vk, 0);
      // 方向键、翻页这些和小键盘共用扫描码，要标明不是小键盘上的
      if ((vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E) flags |= 1;
    } else { i.u.ki.scan = (ushort)ch; flags |= 4; }
    i.u.ki.flags = flags;
    return i;
  }

  static INPUT Mouse(uint flags, int data) {
    INPUT i = new INPUT(); i.type = 0; i.u.mi.flags = flags; i.u.mi.data = unchecked((uint)data);
    return i;
  }

  static INPUT MoveTo(POINT p) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    INPUT i = Mouse(0x0001 | 0x8000 | 0x4000, 0);
    i.u.mi.dx = (int)(((long)(p.X - vx) * 65536 + vw / 2) / vw); i.u.mi.dy = (int)(((long)(p.Y - vy) * 65536 + vh / 2) / vh);
    return i;
  }

  static bool InFront(IntPtr h, uint pid) {
    IntPtr f = GetForegroundWindow();
    return f == h || IsPopup(f, h, pid);
  }

  // 用户自己刚动过键盘鼠标（不算我们发出去的）
  static bool UserActive() {
    LASTINPUTINFO i = new LASTINPUTINFO(); i.size = 8;
    if (!GetLastInputInfo(ref i)) return false;
    if (unchecked((int)(i.time - lastOwnInput)) <= 50 && lastOwnInput != 0) return false;
    return unchecked(GetTickCount() - i.time) < 1500;
  }

  // 用户按着修饰键或鼠标键：这时发出去的字会变成组合键，点击会变成拖动
  static bool Holding() {
    foreach (int vk in new int[] { 1, 2, 4, 0x10, 0x11, 0x12, 0x5B, 0x5C }) if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true;
    return false;
  }

  static string Focus(IntPtr h, uint pid) {
    // 弹着对话框的窗口不收输入
    if (!IsWindowEnabled(h)) return "disabled";
    if (!InFront(h, pid)) {
      // 用户正在别处打字时抢前台，后半句就打进目标窗口里了
      for (int i = 0; UserActive(); i++) { if (i >= 80) return "user-busy"; Thread.Sleep(100); }
      SetForegroundWindow(h);
      for (int i = 0; i < 6 && !InFront(h, pid); i++) Thread.Sleep(50);
      if (!InFront(h, pid)) {
        // 系统不让后台进程抢前台：接到当前前台窗口的输入队列上再切。不发任何按键
        uint p; uint other = GetWindowThreadProcessId(GetForegroundWindow(), out p); uint me = GetCurrentThreadId();
        bool attached = other != 0 && other != me && AttachThreadInput(me, other, true);
        try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, other, false); }
        for (int i = 0; i < 10 && !InFront(h, pid); i++) Thread.Sleep(50);
      }
      // 切过之后仍然一个前台窗口都没有：锁屏了，或者远程桌面的客户端最小化了，系统这时不收输入
      if (!InFront(h, pid)) return GetForegroundWindow() == IntPtr.Zero ? "blocked" : "not-foreground";
      // 刚切过来，等它把自己画好、焦点落定
      Thread.Sleep(120);
    }
    for (int i = 0; Holding(); i++) { if (i >= 20) return "user-busy"; Thread.Sleep(100); }
    return InFront(h, pid) ? null : "not-foreground";
  }

  // 以管理员身份运行的程序收不到普通权限进程发的输入，而且系统不报错
  static bool Elevated(uint pid) {
    IntPtr self;
    int mine = 0, theirs = 0, n;
    if (OpenProcessToken(Process.GetCurrentProcess().Handle, 8, out self)) { GetTokenInformation(self, 20, out mine, 4, out n); CloseHandle(self); }
    if (mine != 0) return false;
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return true;
    try {
      IntPtr t;
      if (!OpenProcessToken(p, 8, out t)) return true;
      try { return GetTokenInformation(t, 20, out theirs, 4, out n) && theirs != 0; } finally { CloseHandle(t); }
    } finally { CloseHandle(p); }
  }

  // 那个点上最上面的是不是目标窗口（或它的弹出层）。by 是挡在上面的窗口的进程
  static string At(IntPtr h, uint pid, POINT p, HuayeAct r) {
    if (MonitorFromPoint(p, 0) == IntPtr.Zero) return "offscreen";
    IntPtr root = GetAncestor(WindowFromPoint(p), 2);
    // 前台刚被抢走又切回来时，系统有时只给了前台、没把窗口提到上面。已经是前台了才提，不会打断别的程序
    if (root != h && !IsPopup(root, h, pid) && GetForegroundWindow() == h) {
      BringWindowToTop(h);
      for (int i = 0; i < 6 && root != h; i++) { Thread.Sleep(40); root = GetAncestor(WindowFromPoint(p), 2); }
    }
    if (root == h || IsPopup(root, h, pid)) { r.by = 0; return null; }
    uint by; GetWindowThreadProcessId(root, out by); r.by = by;
    return "covered";
  }

  // kind：click / double / right / scroll / type / key。dx、dy 相对窗口可见边框的左上角，物理像素
  public static HuayeAct Act(long handle, string expectPath, int fw, int fh, string kind, int dx, int dy, string text, int[] keys, int amount, bool sideways) {
    HuayeAct r = new HuayeAct();
    IntPtr h = new IntPtr(handle);
    r.error = Verify(h, expectPath);
    if (r.error != null) return r;
    if (IsConsole(ClassOf(h))) { r.error = "console"; return r; }
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (Elevated(pid)) { r.error = "elevated"; return r; }
    try {
      r.error = Focus(h, pid);
      if (r.error != null) return r;
      RECT f = FrameOf(h);
      if (kind == "type") { Type(h, pid, text, r); return r; }
      if (kind == "key") {
        for (int i = 0; i < amount; i++) {
          if (!InFront(h, pid)) { r.error = "not-foreground"; return r; }
          List<INPUT> list = new List<INPUT>();
          foreach (int vk in keys) list.Add(Key(vk, 0, false));
          for (int j = keys.Length - 1; j >= 0; j--) list.Add(Key(keys[j], 0, true));
          Post(list); Drain(h, list.Count); r.sent++;
          Thread.Sleep(30);
        }
        return r;
      }
      // 图是按那时的窗口大小截的，大小变了坐标就对不上
      if (Math.Abs(f.R - f.L - fw) > 2 || Math.Abs(f.B - f.T - fh) > 2) { r.error = "resized"; return r; }
      POINT p; p.X = f.L + dx; p.Y = f.T + dy;
      r.error = At(h, pid, p, r);
      if (r.error != null) return r;
      // 先移过去停一下：有的控件要先知道鼠标来了才认点击
      List<INPUT> move = new List<INPUT>(); move.Add(MoveTo(p)); Post(move);
      Thread.Sleep(40);
      if (!InFront(h, pid)) { r.error = "not-foreground"; return r; }
      r.error = At(h, pid, p, r);
      if (r.error != null) return r;
      // 移动和按下、松开一次发出去：中间插不进用户的鼠标移动
      List<INPUT> act = new List<INPUT>(); act.Add(MoveTo(p));
      if (kind == "scroll") {
        for (int i = 0; i < Math.Abs(amount); i++) act.Add(Mouse(sideways ? 0x1000u : 0x0800u, amount > 0 ? 120 : -120));
      } else {
        // 用户把左右键对调过的话，物理左键就是「右键」
        bool right = (kind == "right") != (GetSystemMetrics(23) != 0);
        for (int i = 0; i < (kind == "double" ? 2 : 1); i++) { act.Add(Mouse(right ? 8u : 2u, 0)); act.Add(Mouse(right ? 16u : 4u, 0)); }
      }
      Post(act); r.sent = 1;
    } catch (InvalidOperationException) { r.error = "blocked"; }
    return r;
  }

  // 一小段一小段地发，每段之前都确认前台还是它；换行可能打开对话框，所以单独成段
  // 等目标把刚发的输入处理完再发下一段。不等的话，慢的程序会积下几百个字，用户叫停之后还会接着往外冒。
  // 系统没有「队列空了吗」可问：空消息每个来回之间目标至少处理一条排着的消息，来回够多次就是处理完了。
  // 只等一小会儿：目标卡住时宁可积一点，也不能拖到整个请求超时
  static void Drain(IntPtr h, int events) {
    int start = Environment.TickCount; IntPtr result;
    for (int i = 0; i < events * 2 + 2; i++) {
      int left = 300 - unchecked(Environment.TickCount - start);
      if (left <= 0 || SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 2, (uint)left, out result) == IntPtr.Zero) return;
    }
  }

  static void Type(IntPtr h, uint pid, string text, HuayeAct r) {
    int i = 0;
    while (i < text.Length) {
      if (!InFront(h, pid) || !IsWindowEnabled(h)) { r.error = "not-foreground"; return; }
      if (Holding()) { r.error = "user-busy"; return; }
      List<INPUT> list = new List<INPUT>();
      int start = i; bool special = false;
      while (i < text.Length && i - start < 16) {
        char c = text[i];
        if (c == (char)13) { i++; continue; }
        if (c == (char)10 || c == (char)9) {
          if (i > start && list.Count > 0) break;
          int vk = c == (char)10 ? 0x0D : 0x09;
          list.Add(Key(vk, 0, false)); list.Add(Key(vk, 0, true)); i++; special = true; break;
        }
        list.Add(Key(0, c, false)); list.Add(Key(0, c, true)); i++;
      }
      if (list.Count > 0) { Post(list); Drain(h, list.Count); }
      r.sent = i;
      Thread.Sleep(special ? 60 : 15);
    }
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
        else { Send @{ id = $id; ok = $true; png = $s.png; width = $s.width; height = $s.height; blank = $s.blank; frameW = $s.frameW; frameH = $s.frameH; regionX = $s.regionX; regionY = $s.regionY; regionW = $s.regionW; regionH = $s.regionH } }
      }
      'act' {
        $a = [HuayeWin]::Act([long]$req.hwnd, [string]$req.path, [int]$req.frameW, [int]$req.frameH, [string]$req.kind, [int]$req.dx, [int]$req.dy, [string]$req.text, [int[]]@($req.keys), [int]$req.amount, [bool]$req.sideways)
        Send @{ id = $id; ok = $true; error = [string]$a.error; sent = $a.sent; by = $a.by }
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
