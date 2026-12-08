@echo off
setlocal
cd /d "%~dp0.."

where docker >nul 2>&1
if errorlevel 1 (
  echo Docker nao encontrado. Instale o Docker Desktop e abra-o antes.
  pause
  exit /b 1
)

if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  echo Criado .env a partir de .env.example. Revise os valores antes de usar em rede.
)

echo Subindo o Monitor de Unidades no Docker...
docker compose up -d --build
if errorlevel 1 (
  echo Falha ao subir. Veja os logs com: docker compose logs monitor
  pause
  exit /b 1
)

echo Aguardando o painel responder...
for /l %%i in (1,1,30) do (
  curl -fsS http://127.0.0.1:8787/api/health >nul 2>&1 && goto ready
  timeout /t 1 >nul
)

:ready
start "" http://127.0.0.1:8787/
echo Painel: http://127.0.0.1:8787/
echo Para ver os logs: docker compose logs -f monitor
pause
