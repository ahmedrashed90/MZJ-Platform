@echo off
schtasks /Create /F /TN "MZJ Call Transcriber" /SC ONLOGON /TR "wscript.exe \"%~dp0run-hidden.vbs\""
schtasks /Run /TN "MZJ Call Transcriber"
pause
