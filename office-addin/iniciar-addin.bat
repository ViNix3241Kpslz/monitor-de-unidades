@echo off
chcp 65001 >nul
title Monitor de Unidades - Add-in do Excel
cd /d "%~dp0"

set "NODE=%~dp0..\servidor\node.exe"
if not exist "%NODE%" set "NODE=node"

echo.
echo  Iniciando o add-in do Excel em https://localhost:3000/taskpane.html
echo  O servidor principal deve estar ligado em http://127.0.0.1:8787
echo.
"%NODE%" servir.js
echo.
echo Add-in encerrado. Pressione qualquer tecla para sair.
pause >nul
