@echo off
cd /d "%~dp0"
title RUT Strangle

echo =============================================
echo   RUT STRANGLE - ONE CAPTURE
echo =============================================
echo.

REM GitHub sync: commit local changes and push (data stays local, see .gitignore).
git add -A 2>nul
git diff --cached --quiet 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo Local changes found - pushing to GitHub...
    git commit -m "Auto-Sync %DATE% %TIME%" >nul 2>&1
)
git push origin main >nul 2>&1
if errorlevel 1 (
    echo [WARNING] GitHub push failed - starting with the local state
) else (
    echo GitHub up to date.
)
echo.

set NODE_NO_WARNINGS=1
set "APP_URL=http://localhost:6549"

REM 0. close the console windows of earlier starts (cmd.exe running this .bat), except this window.
powershell -NoProfile -Command "$me = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)).ParentProcessId; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*start_rut_strangle.bat*' -and $_.ProcessId -ne $me } | ForEach-Object { Write-Host ('Old RUT Strangle window ' + $_.ProcessId + ' is closed...'); Stop-Process -Id $_.ProcessId -Force }"

REM 1. stop every old server of THIS project (matched by its full path),
REM 2. free port 6549, 3. wait until the port is released.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*CLAUDE_RUT_STRANGLE*server.js*' } | ForEach-Object { Write-Host ('Old server PID ' + $_.ProcessId + ' is stopped...'); Stop-Process -Id $_.ProcessId -Force }"

for /f "tokens=5" %%a in ('netstat -aon -p tcp ^| findstr /R /C:"^[ ]*TCP[ ]*127.0.0.1:6549[ ]"') do (
  if not "%%a"=="0" (
    echo Port 6549 used by PID %%a - stopping it...
    taskkill /PID %%a /F >nul 2>&1
  )
)

timeout /t 2 /nobreak >nul

REM ONE helper: end the old one (it keeps its old key list), then start the current script.
echo Restarting the ONE helper...
schtasks /end /tn "RUT Strangle ONE helper" >nul 2>&1
timeout /t 1 /nobreak >nul
call "%~dp0start_one_helper.bat"
echo.

REM Safe database copy into OneDrive (server is stopped now), newest 5 kept.
node --no-warnings "%~dp0scripts\backup_db.js"
echo.

echo Server: %APP_URL%
echo Stop with CTRL+C
echo.
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$url=$env:APP_URL; for($i=0; $i -lt 120; $i++){ try { $client=[Net.Sockets.TcpClient]::new('127.0.0.1',6549); $client.Close(); Start-Process $url; exit 0 } catch { Start-Sleep -Milliseconds 250 } }; Start-Process $url"
REM Full path, so the next start can find and stop exactly this server.
node --use-system-ca --no-warnings "%~dp0server.js"

echo.
echo =============================================
echo   Server stopped
echo =============================================
pause
