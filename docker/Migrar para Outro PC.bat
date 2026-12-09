@echo off
setlocal
title Migrar Monitor de Unidades
cd /d "%~dp0"

echo ==================================================
echo   Migrar o Monitor de Unidades para outro PC
echo ==================================================
echo.
echo   [1] Preparar ESTE PC (exportar o banco atual)
echo   [2] Instalar e iniciar no PC NOVO
echo.
set /p OPCAO=Escolha 1 ou 2: 

if "%OPCAO%"=="1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0migrar-para-outro-pc.ps1" -Preparar
) else (
  if "%OPCAO%"=="2" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0migrar-para-outro-pc.ps1" -Instalar
  ) else (
    echo.
    echo Opcao invalida. Rode de novo e escolha 1 ou 2.
  )
)

echo.
pause
endlocal
