@echo off
setlocal
title Monitor de Unidades
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar-monitor.ps1"
if errorlevel 1 (
  echo.
  echo O monitor nao iniciou.
  echo Log: %LOCALAPPDATA%\MonitorUnidades\iniciar.log
  pause
)
endlocal
