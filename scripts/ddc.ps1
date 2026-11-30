# Monitor settings over DDC/CI (Thomas 2026-11-24): read or set VCP codes on every physical monitor.
#   ddc.ps1                    -> list brightness, contrast, R/G/B gain, colour preset per monitor
#   ddc.ps1 -Set 0x1A=100,0x14=5  -> set codes (hex or decimal) on every monitor, with read-back and retries
param([string[]]$Set)
$src = @"
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class DdcM {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct PM { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string d; }
  public delegate bool MEP(IntPtr hm, IntPtr hdc, IntPtr r, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MEP f, IntPtr l);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hm, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hm, uint n, [Out] PM[] a);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out uint cur, out uint max);
  [DllImport("dxva2.dll")] public static extern bool SetVCPFeature(IntPtr h, byte code, uint v);
  public static List<IntPtr> All() { var o = new List<IntPtr>(); EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (hm, a, b, c) => { uint n; if (GetNumberOfPhysicalMonitorsFromHMONITOR(hm, out n) && n > 0) { var pm = new PM[n]; GetPhysicalMonitorsFromHMONITOR(hm, n, pm); foreach (var p in pm) o.Add(p.h); } return true; }, IntPtr.Zero); return o; }
  public static long Get(IntPtr h, byte c) { uint cur, mx; for (int i = 0; i < 3; i++) { if (GetVCPFeatureAndVCPFeatureReply(h, c, IntPtr.Zero, out cur, out mx)) return cur; System.Threading.Thread.Sleep(60); } return -1; }
}
"@
if (-not ('DdcM' -as [type])) { Add-Type -TypeDefinition $src }
$mons = [DdcM]::All()
foreach ($pair in $Set) {
  $k, $v = $pair -split '='; $code = [byte][Convert]::ToInt32($k, $(if ($k -like '0x*') { 16 } else { 10 })); $val = [uint32]$v
  foreach ($h in $mons) { for ($t = 0; $t -lt 6; $t++) { [void][DdcM]::SetVCPFeature($h, $code, $val); Start-Sleep -Milliseconds 200; if ([DdcM]::Get($h, $code) -eq $val) { break } } }
}
$i = 0; foreach ($h in $mons) { $i++; "monitor ${i}: bright $([DdcM]::Get($h,0x10)) contrast $([DdcM]::Get($h,0x12)) R/G/B $([DdcM]::Get($h,0x16))/$([DdcM]::Get($h,0x18))/$([DdcM]::Get($h,0x1A)) preset $([DdcM]::Get($h,0x14))" }
