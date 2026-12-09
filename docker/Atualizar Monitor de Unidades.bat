@echo off
setlocal
title Atualizar Monitor de Unidades
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar-monitor.ps1" -Rebuild
if errorlevel 1 (
  echo.
  echo Falha ao atualizar o monitor.
  echo Log: %LOCALAPPDATA%\MonitorUnidades\iniciar.log
  pause
)
endlocal
