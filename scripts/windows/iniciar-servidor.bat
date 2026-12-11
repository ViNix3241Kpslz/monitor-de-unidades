@echo off
chcp 65001 >nul 2>&1
title Monitor de Unidades - Servidor
set "ROOT=%~dp0..\.."
cd /d "%ROOT%"

if not exist "%ROOT%\servidor\" goto :semPasta
if not exist "%ROOT%\servidor\iniciar.bat" goto :semIniciar

call "%ROOT%\servidor\iniciar.bat"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" goto :falhou
exit /b 0

:semPasta
echo.
echo  [ERRO] A pasta "servidor" nao foi encontrada na raiz do projeto.
echo.
echo  Causa comum: o .7z/.zip foi aberto direto no 7-Zip/WinRAR, sem extrair.
echo  Outra causa: a copia para este computador veio incompleta.
echo.
echo  Extraia o pacote inteiro para uma pasta (ex.: Documentos\projeto ips)
echo  e execute scripts\windows\iniciar-servidor.bat de dentro dela.
echo.
echo  Pasta atual: %ROOT%\
echo.
echo  Pressione qualquer tecla para fechar.
pause >nul
exit /b 1

:semIniciar
echo.
echo  [ERRO] Falta o arquivo servidor\iniciar.bat.
echo.
echo  Copie a pasta "servidor" inteira, com node.exe, servidor.js e banco.db.
echo.
echo  Pressione qualquer tecla para fechar.
pause >nul
exit /b 1

:falhou
echo.
echo  O servidor nao iniciou ^(codigo %RC%^).
echo  Rode scripts\windows\diagnostico.bat e envie o arquivo diagnostico.txt.
echo.
echo  Pressione qualquer tecla para fechar.
pause >nul
exit /b %RC%
