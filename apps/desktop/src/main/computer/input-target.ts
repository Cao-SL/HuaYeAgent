import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

/**
 * 只给测试用：一个自己的小窗口程序，把收到的点击、文字、滚动一行一个 JSON 写到标准输出。
 * 真实的鼠标键盘输入只发给它，不碰用户开着的任何程序。用系统自带的编译器现场编译。
 */
const SOURCE = `
using System;
using System.Drawing;
using System.Text;
using System.Windows.Forms;
public static class P {
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  static void Log(string ev, string v) { Console.Out.WriteLine("{\\"ev\\":\\"" + ev + "\\",\\"v\\":\\"" + Convert.ToBase64String(Encoding.UTF8.GetBytes(v)) + "\\"}"); Console.Out.Flush(); }
  [STAThread] public static void Main(string[] a) {
    if (a.Length > 1 && a[1] == "aware") SetProcessDPIAware();
    Application.EnableVisualStyles();
    Form f = new Form(); f.Text = a[0]; f.StartPosition = FormStartPosition.Manual; f.Location = new Point(120, 120); f.ClientSize = new Size(560, 420); f.KeyPreview = true;
    Font font = new Font("Segoe UI", 10);
    f.KeyDown += delegate(object s, KeyEventArgs e) { Log("key", e.KeyData.ToString()); };
    MenuStrip menu = new MenuStrip(); ToolStripMenuItem file = new ToolStripMenuItem("File"); ToolStripMenuItem open = new ToolStripMenuItem("Open dialog");
    file.DropDownItems.Add(open); file.DropDownItems.Add(new ToolStripMenuItem("Second")); menu.Items.Add(file); f.MainMenuStrip = menu; f.Controls.Add(menu);
    file.DropDownItems[1].Click += delegate { Log("menu", "second"); };
    open.Click += delegate { Log("menu", "open"); Form d = new Form(); d.Text = a[0] + " dialog"; d.ClientSize = new Size(260, 120); d.StartPosition = FormStartPosition.CenterParent;
      Button ok = new Button(); ok.Text = "Close"; ok.SetBounds(20, 20, 100, 40); ok.Click += delegate { d.Close(); }; d.Controls.Add(ok); d.AcceptButton = ok; d.ShowDialog(f); Log("dialog", "closed"); };
    Panel pad = new Panel(); pad.SetBounds(20, 40, 240, 120); pad.BackColor = Color.SteelBlue; f.Controls.Add(pad);
    pad.MouseDown += delegate(object s, MouseEventArgs e) { Log("down", e.Button + " " + e.X + " " + e.Y); };
    pad.MouseDoubleClick += delegate(object s, MouseEventArgs e) { Log("double", e.X + " " + e.Y); };
    ContextMenuStrip ctx = new ContextMenuStrip(); ctx.Items.Add("Alpha"); ctx.Items.Add("Beta"); ctx.ItemClicked += delegate(object s, ToolStripItemClickedEventArgs e) { Log("context", e.ClickedItem.Text); }; pad.ContextMenuStrip = ctx;
    ComboBox combo = new ComboBox(); combo.DropDownStyle = ComboBoxStyle.DropDownList; combo.SetBounds(280, 40, 240, 30); combo.Items.AddRange(new object[] { "one", "two", "three" }); combo.Font = font;
    combo.SelectedIndexChanged += delegate { Log("combo", combo.Text); }; f.Controls.Add(combo);
    TextBox box = new TextBox(); box.Multiline = true; box.AcceptsTab = true; box.ScrollBars = ScrollBars.Vertical; box.SetBounds(20, 180, 500, 90); box.Font = font; box.TextChanged += delegate { Log("text", box.Text); }; f.Controls.Add(box);
    ListBox list = new ListBox(); list.SetBounds(20, 290, 500, 110); list.Font = font; for (int i = 0; i < 200; i++) list.Items.Add("row " + i); f.Controls.Add(list);
    Timer t = new Timer(); t.Interval = 50; int top = 0; t.Tick += delegate { if (list.TopIndex != top) { top = list.TopIndex; Log("scroll", top.ToString()); } }; t.Start();
    f.Shown += delegate { Log("ready", ""); };
    // 标准输入里来一个窗口句柄就把前台让给它：只有正在前台的程序能这么做，别的程序抢不走
    System.Threading.Thread orders = new System.Threading.Thread(delegate() { string line; while ((line = Console.In.ReadLine()) != null) SetForegroundWindow(new IntPtr(long.Parse(line))); });
    orders.IsBackground = true; orders.Start();
    Application.Run(f);
  }
}`;

export interface TargetEvent {
  ev: string;
  v: string;
}

/** 编译一次，返回可执行文件的路径 */
export function buildTarget(dir: string): string {
  const exe = join(dir, 'huaye-input-target.exe');
  const r = spawnSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -TypeDefinition ([Console]::In.ReadToEnd()) -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms, System.Drawing -OutputAssembly $env:HUAYE_TARGET_OUT'],
    { input: SOURCE, env: { ...process.env, HUAYE_TARGET_OUT: exe }, encoding: 'utf8', windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`测试程序没编译成：${r.stderr}`);
  return exe;
}

export class InputTarget {
  readonly events: TargetEvent[] = [];
  private readonly proc: ChildProcess;

  constructor(exe: string, readonly title: string, aware = false) {
    this.proc = spawn(exe, [title, aware ? 'aware' : 'unaware'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    this.proc.stdout!.on('data', (d: Buffer) => {
      buffer += d.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const e = JSON.parse(line) as TargetEvent;
        this.events.push({ ev: e.ev, v: Buffer.from(e.v, 'base64').toString('utf8') });
      }
    });
  }

  /** 某一种事件的内容，按发生的先后 */
  of(ev: string): string[] {
    return this.events.filter((e) => e.ev === ev).map((e) => e.v);
  }

  /** 把前台让给另一个测试窗口（自己得正在前台） */
  yieldTo(hwnd: number): void {
    this.proc.stdin!.write(`${hwnd}\n`);
  }

  close(): void {
    this.proc.kill();
  }
}
