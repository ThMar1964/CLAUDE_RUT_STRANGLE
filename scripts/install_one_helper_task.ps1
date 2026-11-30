# One-time setup (Thomas 2026-11-24): registers the Windows task "RUT Strangle ONE helper".
# It starts the ONE helper with administrator rights WITHOUT a UAC prompt - at every logon, and whenever the app
# (Auto test tab -> Start ONE helper) or start_one_helper.bat asks for it. Reason: the UAC prompt opened by the app
# often hid behind other windows and expired, so "nothing popped up".
# Run once as administrator: right-click -> "Run with PowerShell" in an admin terminal, or double-click
# install_one_helper_task.bat (asks for administrator rights once).
$ErrorActionPreference = 'Stop'
$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$data = if ($env:RUT_STRANGLE_DATA) { $env:RUT_STRANGLE_DATA } else { Join-Path $env:LOCALAPPDATA 'CLAUDE_RUT_STRANGLE' }
if (-not (Test-Path $data)) { New-Item -ItemType Directory -Path $data | Out-Null }
$local = Join-Path $data 'one_ctl.ps1'
Copy-Item (Join-Path $here 'one_ctl.ps1') $local -Force
$user = "$env:USERDOMAIN\$env:USERNAME"
$act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$local`" -Pipe"
$trg = New-ScheduledTaskTrigger -AtLogOn -User $user
$pri = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'RUT Strangle ONE helper' -Action $act -Trigger $trg -Principal $pri -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName 'RUT Strangle ONE helper'
"Task 'RUT Strangle ONE helper' registered and started (user $user, highest rights, also at every logon)."
Read-Host 'Press Enter to close'
