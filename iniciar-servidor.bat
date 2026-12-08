@echo off
chcp 65001 >nul 2>&1
title Monitor de Unidades - Servidor
cd /d "%~dp0"

if not exist "%~dp0servidor\" goto :semPasta
if not exist "%~dp0servidor\iniciar.bat" goto :semIniciar

call "%~dp0servidor\iniciar.bat"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" goto :falhou
exit /b 0

:semPasta
echo.
echo  [ERRO] A pasta "servidor" nao foi encontrada ao lado deste arquivo.
echo.
echo  Causa comum: o .7z/.zip foi aberto direto no 7-Zip/WinRAR, sem extrair.
echo  Outra causa: a copia para este computador veio incompleta.
echo.
echo  Extraia o pacote inteiro para uma pasta (ex.: Documentos\projeto ips)
echo  e execute o iniciar-servidor.bat de dentro dela.
echo.
echo  Pasta atual: %~dp0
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
echo  Rode o diagnostico.bat nesta pasta e envie o arquivo diagnostico.txt.
echo.
echo  Pressione qualquer tecla para fechar.
pause >nul
exit /b %RC%
