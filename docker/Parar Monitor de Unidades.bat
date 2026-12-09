@echo off
setlocal
title Parar Monitor de Unidades
cd /d "%~dp0.."
set "DOCKER=C:\Program Files\Docker\Docker\resources\bin\docker.exe"
if not exist "%DOCKER%" set "DOCKER=docker.exe"
"%DOCKER%" compose down --remove-orphans
if errorlevel 1 (
  echo.
  echo Falha ao parar o monitor. O Docker Desktop esta aberto?
  pause
)
endlocal
