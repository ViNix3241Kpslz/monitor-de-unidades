@echo off
chcp 65001 >nul 2>&1
title Monitor de Unidades - Servidor + Banco de Dados
cd /d "%~dp0"

rem Instalacao de uma maquina so: o add-in local e os atalhos continuam
rem gravando sem login. Em rede/Docker o padrao permanece 0 (exige sessao).
set "MONITOR_TRUST_LOCAL=1"

if not exist "%~dp0node.exe" (
  echo.
  echo  [ERRO] node.exe nao foi encontrado nesta pasta:
  echo         %~dp0
  echo.
  echo  Copie a pasta "servidor" inteira, incluindo node.exe e banco.db.
  echo.
  pause
  exit /b 1
)

if not exist "%~dp0servidor.js" (
  echo.
  echo  [ERRO] servidor.js nao foi encontrado em:
  echo         %~dp0
  echo.
  pause
  exit /b 1
)

rem ------------------------------------------------------------------
rem  O node.exe incluido e de 64 bits e exige Windows 10/11.
rem  Testa antes para avisar em vez de simplesmente fechar a janela.
rem ------------------------------------------------------------------
"%~dp0node.exe" -e "process.exit(0)" >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [ERRO] O node.exe nao conseguiu iniciar neste computador.
  echo.
  echo  Motivos mais comuns:
  echo    1^) Windows de 32 bits - este node.exe e de 64 bits.
  echo    2^) Windows 7 ou 8 - o Node 24 exige Windows 10 ou 11.
  echo    3^) Antivirus ou politica da empresa bloqueando o node.exe.
  echo.
  echo  Rode scripts\windows\diagnostico.bat e envie o
  echo  arquivo diagnostico.txt para o suporte.
  echo.
  pause
  exit /b 1
)

rem ------------------------------------------------------------------
rem  Se ja existe um servidor rodando, nao inicia outro: apenas avisa
rem  e abre o controle (evita o erro "porta 8788 ja esta em uso").
rem ------------------------------------------------------------------
powershell -NoProfile -Command "try { $c = New-Object Net.WebClient; $c.Proxy = $null; $c.DownloadString('http://127.0.0.1:8788/status') | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
  echo.
  echo  [AVISO] Ja existe um Monitor de Unidades rodando neste computador.
  echo.
  echo  Se for uma versao antiga, feche a janela antiga do servidor e
  echo  execute este arquivo de novo para carregar a versao atual.
  echo.
  echo  Abrindo o controle do servidor...
  start "" "http://127.0.0.1:8788/"
  ping -n 4 127.0.0.1 >nul
  exit /b 0
)

rem ------------------------------------------------------------------
rem  Supervisor parado, mas o painel (8787) ainda no ar: nao inicia
rem  outro servidor na mesma porta; so abre o painel que ja existe.
rem ------------------------------------------------------------------
powershell -NoProfile -Command "try { $c = New-Object Net.WebClient; $c.Proxy = $null; $c.DownloadString('http://127.0.0.1:8787/api/status') | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
  echo.
  echo  [AVISO] O painel ja esta rodando em http://127.0.0.1:8787/
  echo.
  echo  Se for uma versao antiga, feche a janela antiga do servidor e
  echo  execute este arquivo de novo para carregar a versao atual.
  echo.
  start "" "http://127.0.0.1:8787/"
  ping -n 4 127.0.0.1 >nul
  exit /b 0
)

echo.
echo  Iniciando o Monitor de Unidades...
echo  Painel:    http://127.0.0.1:8787/
echo  Admin:     http://127.0.0.1:8787/admin.html
echo  Controle:  http://127.0.0.1:8788/
echo  Banco:     %~dp0banco.db
echo.
echo  O navegador abre sozinho quando o banco estiver pronto.
echo.

rem O servidor abre o painel somente depois de conectar ao banco.
set "MONITOR_OPEN=1"
if exist "%~dp0supervisor.js" (
  "%~dp0node.exe" "%~dp0supervisor.js"
) else (
  "%~dp0node.exe" "%~dp0servidor.js"
)

echo.
echo Servidor encerrado. Se apareceu algum erro acima, rode scripts\windows\diagnostico.bat.
echo Pressione qualquer tecla para sair.
pause >nul
