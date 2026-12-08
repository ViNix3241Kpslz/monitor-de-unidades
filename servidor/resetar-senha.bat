@echo off
chcp 65001 >nul
title Monitor de Unidades - Redefinir senha do admin
echo.
echo  Gerando uma senha temporaria aleatoria para o administrador...
echo.
"%~dp0node.exe" "%~dp0resetar-senha.js"
echo.
pause
