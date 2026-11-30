# Creates the "RUT Strangle" desktop link with the green "RUT" icon.
$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = (Resolve-Path (Join-Path $here '..')).Path
if (-not (Test-Path (Join-Path $root 'start_rut_strangle.bat'))) { throw "start_rut_strangle.bat not found under $root" }
$desktop = [Environment]::GetFolderPath('Desktop')
$link = Join-Path $desktop 'RUT Strangle.lnk'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($link)
$s.TargetPath = Join-Path $root 'start_rut_strangle.bat'
$s.WorkingDirectory = $root
$s.IconLocation = (Join-Path $root 'assets\rut-strangle.ico') + ',0'
$s.Description = 'RUT Strangle - ONE capture for the RUT short strangle backtest (local server, port 6549)'
$s.Save()
$check = $sh.CreateShortcut($link)
"Desktop link: $link"
"  target: $($check.TargetPath)"
"  icon:   $($check.IconLocation)"
