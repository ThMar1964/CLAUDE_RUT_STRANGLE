@echo off
rem Starts the ONE helper as administrator (ONE itself runs as administrator, so the helper must too).
rem Copies the script to the local data folder first: an administrator process may not see the Google Drive letter.
set "DATA=%LOCALAPPDATA%\CLAUDE_RUT_STRANGLE"
if not "%RUT_STRANGLE_DATA%"=="" set "DATA=%RUT_STRANGLE_DATA%"
if not exist "%DATA%" mkdir "%DATA%"
copy /y "%~dp0scripts\one_ctl.ps1" "%DATA%\one_ctl.ps1" >nul
schtasks /run /tn "RUT Strangle ONE helper" >nul 2>&1 && exit /b 0
powershell -NoProfile -Command "Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%DATA%\one_ctl.ps1\" -Pipe'"
