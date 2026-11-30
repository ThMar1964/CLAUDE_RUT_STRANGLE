# ONE control helper (Thomas 2026-11-23, auto-capture test). Started by server.js, reads one JSON command per line on
# stdin, answers one JSON line on stdout. It only ever acts inside the OptionNET Explorer window:
#   find               -> window found?, visible bounds in physical pixels
#   click  {x,y,fw,fh} -> left click at frame pixel (x,y); the frame (fw x fh) is mapped onto the window bounds
#   wheel  {x,y,fw,fh,n} -> mouse wheel n notches (+ = up) at that point (used on the scrollbar, never a click in the grid)
#   keys   {keys}      -> SendKeys string; the server only sends Home, date digits, dots, Enter
# Every action: ONE must be the foreground window afterwards, and the screen point must belong to ONE's own window
# (nothing else on top of it). Otherwise nothing is sent and an error comes back.
param([switch]$Pipe)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class OneW {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  // Safety (2026-11-23): a click or wheel is only sent when the pointer really sits on the target (+-2 px).
  // Windows can refuse SetCursorPos; clicking anyway would hit whatever lies under the user's pointer.
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
  // Per-monitor DPI for THIS thread before every screen call: with screens at different scaling Windows refuses
  // SetCursorPos in the older modes (2026-11-23). The process-wide setting may already be fixed by loaded assemblies.
  public static void Pm() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static string Probe(int x, int y) {
    Pm(); POINT a; GetCursorPos(out a); bool ok = MoveTo(x, y); POINT b; GetCursorPos(out b); SetCursorPos(a.X, a.Y);
    return (ok ? "moved" : "REFUSED") + " to " + b.X + "," + b.Y + " (wanted " + x + "," + y + "), back to " + a.X + "," + a.Y;
  }
  public static bool MoveTo(int x, int y) {
    Pm();
    for (int i = 0; i < 5; i++) { SetCursorPos(x, y); System.Threading.Thread.Sleep(30); POINT p; GetCursorPos(out p); if (Math.Abs(p.X - x) <= 2 && Math.Abs(p.Y - y) <= 2) return true; }
    return false;
  }
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, IntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public static IntPtr Find() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512); var t = sb.ToString();
      if (t.StartsWith("OptionNET Explorer") && t.IndexOf("Chrome") < 0 && t.IndexOf("Edge") < 0) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static RECT Bounds(IntPtr h) { Pm(); RECT r; DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))); return r; }
  public static bool Front(IntPtr h) {
    if (GetForegroundWindow() == h) return true;
    keybd_event(0x12, 0, 0, IntPtr.Zero); keybd_event(0x12, 0, 2, IntPtr.Zero);   // Alt tap: lets a background process take focus
    SetForegroundWindow(h);
    for (int i = 0; i < 20 && GetForegroundWindow() != h; i++) System.Threading.Thread.Sleep(25);
    return GetForegroundWindow() == h;
  }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  // Popups ("Please Wait / Loading", the date calendar) are separate windows: the shared window picture does not show them.
  // So ask Windows which window lies on top at 32 x 20 points of the price grid. Returns "hits|who".
  public static string Cover(IntPtr one, int x0, int y0, int w, int h) {
    Pm(); var seen = new System.Collections.Generic.HashSet<IntPtr>(); var sb = new StringBuilder(); int hits = 0; uint onePid; GetWindowThreadProcessId(one, out onePid);
    for (int i = 0; i < 32; i++) for (int j = 0; j < 20; j++) {
      var p = new POINT { X = x0 + (int)((i + 0.5) * w / 32), Y = y0 + (int)((j + 0.5) * h / 20) };
      var r = GetAncestor(WindowFromPoint(p), 2); if (r == one) continue; hits++;
      if (seen.Add(r)) { var t = new StringBuilder(256); GetWindowText(r, t, 256); uint pid; GetWindowThreadProcessId(r, out pid);
        sb.Append((sb.Length > 0 ? "; " : "") + (pid == onePid ? "ONE popup" : "other window") + " \"" + t + "\""); }
    }
    return hits + "|" + sb;
  }
  // After a click the pointer leaves the ONE window (Thomas 2026-11-23: left on the strike cell it hid two strikes).
  // Back to where it was if that is outside ONE, else to the first point outside the window that lies on a screen.
  public static void Park(IntPtr one, int wx, int wy) {
    Pm(); RECT r = Bounds(one);
    Func<int, int, bool> outside = (x, y) => x < r.L || x >= r.R || y < r.T || y >= r.B;
    Func<int, int, bool> onScreen = (x, y) => { foreach (var sc in System.Windows.Forms.Screen.AllScreens) if (sc.Bounds.Contains(x, y)) return true; return false; };
    if (outside(wx, wy) && onScreen(wx, wy)) { SetCursorPos(wx, wy); return; }
    int cx = (r.L + r.R) / 2, cy = (r.T + r.B) / 2;
    int[][] c = { new[] { r.L - 60, cy }, new[] { r.R + 60, cy }, new[] { cx, r.T - 60 }, new[] { cx, r.B + 60 } };
    foreach (var p in c) if (onScreen(p[0], p[1])) { SetCursorPos(p[0], p[1]); return; }
    SetCursorPos(cx, r.T + 8);   // no screen outside ONE: its own title bar (never read)
  }
  public static bool Owns(IntPtr h, int x, int y) { Pm(); var p = new POINT { X = x, Y = y }; return GetAncestor(WindowFromPoint(p), 2) == h; }
}
"@
# Per-monitor DPI aware (2026-11-23): with screens at different scaling, the older "system aware" mode made Windows
# refuse SetCursorPos. Fallback to system aware on old Windows.
if (-not [OneW]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))) { [void][OneW]::SetProcessDPIAware() }

function Get-One {
  $h = [OneW]::Find()
  if ($h -eq [IntPtr]::Zero) { throw 'ONE window not found (title "OptionNET Explorer").' }
  if ([OneW]::IsIconic($h)) { throw 'ONE is minimised.' }
  $r = [OneW]::Bounds($h)
  return @{ h = $h; x = $r.L; y = $r.T; w = $r.R - $r.L; h2 = $r.B - $r.T }
}
function Get-ScreenPoint($one, $c) {
  $fw = [double]$c.fw; $fh = [double]$c.fh
  if ($fw -le 0 -or $fh -le 0) { throw 'Frame size missing.' }
  $sx = $one.w / $fw; $sy = $one.h2 / $fh
  if ([Math]::Abs($sx - $sy) -gt 0.02 -or [Math]::Abs($sx - 1) -gt 0.25) { throw "ONE window is $($one.w)x$($one.h2), the frame was ${fw}x${fh}: resize ONE back or set the control points again." }
  $px = [int][Math]::Round($one.x + [double]$c.x * $sx); $py = [int][Math]::Round($one.y + [double]$c.y * $sy)
  if ($px -lt $one.x -or $px -ge $one.x + $one.w -or $py -lt $one.y -or $py -ge $one.y + $one.h2) { throw 'Point outside the ONE window.' }
  return @($px, $py)
}
function Use-Front($one) { if (-not [OneW]::Front($one.h)) { throw 'Could not bring ONE to the front (another window holds the focus).' } }

# Keys this helper will ever send (also checked by the server). Since it runs as administrator (ONE requires that, its own
# manifest says requireAdministrator), it re-checks everything itself: only ONE's shortcuts, Home/Enter and date characters.
# v0.26.2: + Shift+F4 (+30 min, Thomas 2026-11-28) for the LEAPS run's high-bar times
$KeyOk = '^(\^\{F1\}|\+\{F1\}|\+\{F4\}|\{F[1-4]\}|\^\{LEFT\}|\^\{RIGHT\}|\{UP\}|\{DOWN\}|\{(UP|DOWN) ([1-9]|[1-5][0-9]|60)\}|\{PGUP\}|\{PGDN\}|\^\{HOME\}|\^\{END\}|\{HOME\}|\{ENTER\}|[0-9./-]{1,10})$'
function Invoke-Line([string]$line) {
  $id = $null
  try {
    $c = $line | ConvertFrom-Json; $id = $c.id
    switch ($c.op) {
      'ping' { $adm = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); return @{ id = $id; ok = $true; admin = $adm; pid = $PID } }
      'find' { $o = Get-One; return @{ id = $id; ok = $true; x = $o.x; y = $o.y; w = $o.w; h = $o.h2; front = ([OneW]::GetForegroundWindow() -eq $o.h) } }
      'click' {
        $o = Get-One; $p = Get-ScreenPoint $o $c; Use-Front $o
        if (-not [OneW]::Owns($o.h, $p[0], $p[1])) { throw 'Something covers ONE at that point (popup or other window): click not sent.' }
        [OneW]::Pm(); $was = New-Object OneW+POINT; [void][OneW]::GetCursorPos([ref]$was)
        if (-not [OneW]::MoveTo($p[0], $p[1])) { throw "Windows did not move the mouse pointer to ONE ($($p[0]),$($p[1])): nothing clicked." }; Start-Sleep -Milliseconds 40
        [OneW]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 30; [OneW]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
        # Pointer out of the ONE window (2026-11-23): left on the strike cell it covered two strike numbers, which were then not read.
        Start-Sleep -Milliseconds 30; [OneW]::Park($o.h, $was.X, $was.Y)
        return @{ id = $id; ok = $true; sx = $p[0]; sy = $p[1] }
      }
      'cover' {
        # ONE to the front first (as before every key / click), then: is anything still on top of the grid?
        $o = Get-One; Use-Front $o; Start-Sleep -Milliseconds 80
        $a = Get-ScreenPoint $o ([pscustomobject]@{ x = $c.x; y = $c.y; fw = $c.fw; fh = $c.fh })
        $b = Get-ScreenPoint $o ([pscustomobject]@{ x = [double]$c.x + [double]$c.w - 1; y = [double]$c.y + [double]$c.h - 1; fw = $c.fw; fh = $c.fh })
        $r = [OneW]::Cover($o.h, $a[0], $a[1], $b[0] - $a[0] + 1, $b[1] - $a[1] + 1).Split('|', 2)
        return @{ id = $id; ok = $true; hits = [int]$r[0]; total = 640; who = $r[1] }
      }
      'probe' { $o = Get-One; $p = Get-ScreenPoint $o $c; return @{ id = $id; ok = $true; probe = [OneW]::Probe($p[0], $p[1]) } }
      'wheel' {
        $o = Get-One; $p = Get-ScreenPoint $o $c; Use-Front $o
        if (-not [OneW]::Owns($o.h, $p[0], $p[1])) { throw 'Something covers ONE at that point: wheel not sent.' }
        [OneW]::Pm(); $was = New-Object OneW+POINT; [void][OneW]::GetCursorPos([ref]$was)
        if (-not [OneW]::MoveTo($p[0], $p[1])) { throw "Windows did not move the mouse pointer to ONE ($($p[0]),$($p[1])): nothing sent." }; Start-Sleep -Milliseconds 40
        $n = [int]$c.n; $step = if ($n -gt 0) { 120 } else { -120 }
        for ($i = 0; $i -lt [Math]::Abs($n); $i++) { [OneW]::mouse_event(0x0800, 0, 0, $step, [IntPtr]::Zero); Start-Sleep -Milliseconds 30 }
        [OneW]::Park($o.h, $was.X, $was.Y)
        return @{ id = $id; ok = $true }
      }
      'keys' {
        $k = [string]$c.keys; if ($k -notmatch $KeyOk) { throw "Key text not allowed: $k" }
        $o = Get-One; Use-Front $o
        [System.Windows.Forms.SendKeys]::SendWait($k)
        return @{ id = $id; ok = $true }
      }
      # hotkeys (v0.27.1, as in CLAUDE_EARNINGS): Pause/Break = pause / resume, Scroll Lock = stop; ONE keeps the focus and ignores both
      'hotkeys' { $p = [OneW]::GetAsyncKeyState(0x13); $k = [OneW]::GetAsyncKeyState(0x91); return @{ id = $id; ok = $true; pause = (($p -band 0x8001) -ne 0); stop = (($k -band 0x8001) -ne 0) } }
      'quit' { $script:Quit = $true; return @{ id = $id; ok = $true } }
      default { throw "Unknown command $($c.op)" }
    }
  } catch { return @{ id = $id; ok = $false; error = $_.Exception.Message } }
}
$script:Quit = $false

if ($Pipe) {
  # Started as administrator by the app (Auto test tab -> Start ONE helper). Waits on \\.\pipe\rut_one_ctl; only the
  # signed-in user (and administrators) may connect. One instance only: a second start finds the pipe taken and ends.
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $sec = New-Object System.IO.Pipes.PipeSecurity
  $sec.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($user, [System.IO.Pipes.PipeAccessRights]::ReadWrite, [System.Security.AccessControl.AccessControlType]::Allow)))
  $sec.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule((New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544'), [System.IO.Pipes.PipeAccessRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)))
  while (-not $script:Quit) {
    try { $srv = New-Object System.IO.Pipes.NamedPipeServerStream('rut_one_ctl', [System.IO.Pipes.PipeDirection]::InOut, 1, [System.IO.Pipes.PipeTransmissionMode]::Byte, [System.IO.Pipes.PipeOptions]::None, 4096, 4096, $sec) }
    catch { break }   # pipe already taken: another helper is running
    $srv.WaitForConnection()
    $rd = New-Object IO.StreamReader($srv); $wr = New-Object IO.StreamWriter($srv); $wr.AutoFlush = $true
    try {
      while (-not $script:Quit -and $null -ne ($line = $rd.ReadLine())) {
        if (-not $line.Trim()) { continue }
        $wr.WriteLine(((Invoke-Line $line) | ConvertTo-Json -Compress -Depth 4))
      }
    } catch { }
    try { $srv.Dispose() } catch { }
  }
} else {
  # stdin / stdout (tests from a console)
  while (-not $script:Quit) {
    $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }; if (-not $line.Trim()) { continue }
    [Console]::Out.WriteLine(((Invoke-Line $line) | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush()
  }
}
