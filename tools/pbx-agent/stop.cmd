@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pbx-agent.ps1" -Mode Uninstall
pause
