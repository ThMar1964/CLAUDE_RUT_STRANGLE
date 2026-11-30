@echo off
rem One-time setup: registers the Windows task that starts the ONE helper as administrator without a UAC prompt.
rem Asks for administrator rights once. The script runs from a local copy (an admin process may not see the Google Drive letter).
set "TMPS=%TEMP%\install_one_helper_task"
if not exist "%TMPS%" mkdir "%TMPS%"
copy /y "%~dp0scripts\install_one_helper_task.ps1" "%TMPS%\install_one_helper_task.ps1" >nul
copy /y "%~dp0scripts\one_ctl.ps1" "%TMPS%\one_ctl.ps1" >nul
powershell -NoProfile -Command "Start-Process -FilePath powershell.exe -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%TMPS%\install_one_helper_task.ps1\"'"
