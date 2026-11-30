param([string]$OutIco, [string]$PreviewPng)
# Green calendar icon for RUT Strangle: emerald tile, white calendar sheet with "RUT" header and one marked Wednesday.
Add-Type -AssemblyName System.Drawing

function New-RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure(); return $p
}
function C([int]$a, [int]$r, [int]$g, [int]$b) { [System.Drawing.Color]::FromArgb($a, $r, $g, $b) }

function Draw-Icon([int]$S) {
  $bmp = New-Object System.Drawing.Bitmap $S, $S, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.Clear([System.Drawing.Color]::Transparent)
  $k = $S / 256.0

  # Tile: deep emerald -> fresh green, soft top highlight.
  $tile = New-RoundRect (6*$k) (6*$k) (244*$k) (244*$k) (52*$k)
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush ([System.Drawing.PointF]::new(0, $S)), ([System.Drawing.PointF]::new($S, 0)), (C 255 4 120 87), (C 255 74 222 128)
  $g.FillPath($grad, $tile)
  $hl = New-Object System.Drawing.Drawing2D.LinearGradientBrush ([System.Drawing.PointF]::new(0, 0)), ([System.Drawing.PointF]::new(0, 120*$k)), (C 80 255 255 255), (C 0 255 255 255)
  $g.SetClip($tile); $g.FillRectangle($hl, 0, 0, $S, 120*$k); $g.ResetClip()
  $g.DrawPath((New-Object System.Drawing.Pen (C 150 187 247 208), ([float](3*$k))), $tile)

  # Soft shadow under the sheet.
  $shadow = New-RoundRect (46*$k) (58*$k) (172*$k) (164*$k) (20*$k)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C 60 6 78 59)), $shadow)

  # Calendar sheet.
  $sheet = New-RoundRect (40*$k) (50*$k) (176*$k) (164*$k) (20*$k)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C 255 255 253 245)), $sheet)

  # Header band (dark green) with "RUT".
  $g.SetClip($sheet)
  $g.FillRectangle((New-Object System.Drawing.SolidBrush (C 255 6 78 59)), 40*$k, 50*$k, 176*$k, 54*$k)
  $g.ResetClip()
  if ($S -ge 32) {
    $font = New-Object System.Drawing.Font 'Segoe UI', ([float](38*$k)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat; $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
    $g.DrawString('RUT', $font, (New-Object System.Drawing.SolidBrush (C 255 209 250 229)), (New-Object System.Drawing.RectangleF (40*$k), (52*$k), (176*$k), (52*$k)), $fmt)
  }

  # Binder rings.
  $ring = New-Object System.Drawing.SolidBrush (C 255 2 44 34)
  foreach ($x in @(82, 158)) { $g.FillPath($ring, (New-RoundRect (($x-7)*$k) (34*$k) (14*$k) (36*$k) (7*$k))) }

  # Day grid: 4 x 3 cells, one marked Friday (yellow with a check).
  $cell = New-Object System.Drawing.SolidBrush (C 255 187 247 208)
  $cw = 30; $ch = 24; $gx = 10; $gy = 10; $x0 = 56; $y0 = 116
  for ($r = 0; $r -lt 3; $r++) { for ($c = 0; $c -lt 4; $c++) {
    $x = $x0 + $c * ($cw + $gx); $y = $y0 + $r * ($ch + $gy)
    if ($r -eq 1 -and $c -eq 2) { continue }
    $g.FillPath($cell, (New-RoundRect ($x*$k) ($y*$k) ($cw*$k) ($ch*$k) (5*$k)))
  } }
  # Marked day: green circle with white check, slightly larger than a cell.
  $mx = $x0 + 2 * ($cw + $gx) + $cw/2; $my = $y0 + 1 * ($ch + $gy) + $ch/2
  $g.FillEllipse((New-Object System.Drawing.SolidBrush (C 255 4 120 87)), ($mx-24)*$k, ($my-24)*$k, 48*$k, 48*$k)
  $pen = New-Object System.Drawing.Pen (C 255 255 255 255), ([float]([Math]::Max(1.5, 8*$k)))
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  $g.DrawLines($pen, [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(($mx-12)*$k, ($my+1)*$k),
    [System.Drawing.PointF]::new(($mx-3)*$k, ($my+10)*$k),
    [System.Drawing.PointF]::new(($mx+13)*$k, ($my-9)*$k)))

  $g.Dispose(); return $bmp
}

# ICO with PNG-compressed images (supported since Windows Vista).
$sizes = 256, 128, 64, 48, 32, 24, 16
$pngs = foreach ($s in $sizes) { $b = Draw-Icon $s; $ms = New-Object System.IO.MemoryStream; $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); if ($s -eq 256 -and $PreviewPng) { $b.Save($PreviewPng) }; if ($s -eq 64) { $b.Save((Join-Path (Split-Path $OutIco) '..\public\favicon.png')) }; $b.Dispose(); ,$ms.ToArray() }
$fs = [System.IO.File]::Create($OutIco); $w = New-Object System.IO.BinaryWriter $fs
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $dim = if ($s -ge 256) { 0 } else { $s }
  $w.Write([Byte]$dim); $w.Write([Byte]$dim); $w.Write([Byte]0); $w.Write([Byte]0)
  $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$pngs[$i].Length); $w.Write([UInt32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Close(); $fs.Close()
"icon written: $OutIco"
