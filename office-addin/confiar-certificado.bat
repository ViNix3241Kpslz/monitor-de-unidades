@echo off
chcp 65001 >nul
title Monitor de Unidades - Confiar no certificado do add-in
cd /d "%~dp0"

if not exist "certs\localhost.cer" (
  echo.
  echo  [ERRO] Certificado nao encontrado em certs\localhost.cer
  echo         Copie a pasta office-addin inteira, incluindo a pasta certs.
  echo.
  pause
  exit /b 1
)

echo.
echo  Instalando o certificado de desenvolvimento no seu usuario...
echo  O certificado vale apenas para localhost/127.0.0.1 (nao e uma CA).
echo.
certutil -delstore -user Root localhost >nul 2>&1
certutil -addstore -user Root "certs\localhost.cer"
if errorlevel 1 (
  echo.
  echo  [ERRO] Nao foi possivel instalar o certificado.
  echo         Execute este arquivo novamente e aceite o aviso do Windows.
  echo.
) else (
  echo.
  echo  Certificado instalado. Abra https://localhost:3000/taskpane.html
  echo  e confira se o cadeado aparece sem aviso.
  echo.
)
pause
