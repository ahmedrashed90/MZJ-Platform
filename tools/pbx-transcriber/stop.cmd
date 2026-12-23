@echo off
schtasks /End /TN "MZJ Call Transcriber"
schtasks /Delete /F /TN "MZJ Call Transcriber"
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*transcriber.py run*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
pause
