@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0finalizar-instalacao.ps1" %*
echo.
pause
