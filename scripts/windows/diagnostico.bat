@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1
title Diagnostico - Monitor de Unidades
set "ROOT=%~dp0..\.."
cd /d "%ROOT%"

set "OUT=%ROOT%\diagnostico.txt"
set "NODE=%ROOT%\servidor\node.exe"
set "ERROS=0"

echo ============================================================ > "%OUT%"
echo  Monitor de Unidades - diagnostico >> "%OUT%"
echo  Gerado em %DATE% %TIME% >> "%OUT%"
echo  Pasta: %ROOT%\ >> "%OUT%"
echo ============================================================ >> "%OUT%"
echo. >> "%OUT%"

echo [1/7] Lendo o sistema operacional...
echo --- 1. Sistema operacional --- >> "%OUT%"
ver >> "%OUT%" 2>&1
echo PROCESSOR_ARCHITECTURE=%PROCESSOR_ARCHITECTURE% >> "%OUT%"
echo PROCESSOR_IDENTIFIER=%PROCESSOR_IDENTIFIER% >> "%OUT%"
echo NUMBER_OF_PROCESSORS=%NUMBER_OF_PROCESSORS% >> "%OUT%"
powershell -NoProfile -Command "try { $o = Get-CimInstance Win32_OperatingSystem; $o.Caption + ' | versao ' + $o.Version + ' | build ' + $o.BuildNumber + ' | ' + $o.OSArchitecture } catch { 'nao foi possivel ler via PowerShell' }" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [2/7] Conferindo os arquivos...
echo --- 2. Arquivos essenciais --- >> "%OUT%"
for %%F in ("servidor\node.exe" "servidor\servidor.js" "servidor\supervisor.js" "servidor\banco.db" "public\vendor\xlsx.full.min.js" "public\index.html" "public\admin.html") do (
  if exist "%%~F" (
    for %%S in ("%%~F") do echo   OK    %%~F  ^(%%~zS bytes^) >> "%OUT%"
  ) else (
    echo   FALTA %%~F >> "%OUT%"
    set /a ERROS+=1
  )
)
echo. >> "%OUT%"

echo [3/7] Testando o node.exe...
echo --- 3. node.exe --- >> "%OUT%"
if not exist "%NODE%" (
  echo   FALHOU: servidor\node.exe nao existe. >> "%OUT%"
  set /a ERROS+=1
) else (
  "%NODE%" -v >> "%OUT%" 2>&1
  if errorlevel 1 (
    echo   FALHOU: o node.exe nao executa nesta maquina. >> "%OUT%"
    set /a ERROS+=1
  ) else (
    "%NODE%" -e "console.log('plataforma=' + process.platform + ' arquitetura=' + process.arch)" >> "%OUT%" 2>&1
    "%NODE%" -e "try { require('node:sqlite'); console.log('node:sqlite OK'); } catch (e) { console.log('node:sqlite FALHOU: ' + e.message); process.exit(1); }" >> "%OUT%" 2>&1
    if errorlevel 1 set /a ERROS+=1
  )
)
echo. >> "%OUT%"

echo [4/7] Testando a pasta e o banco...
echo --- 4. Gravacao e banco --- >> "%OUT%"
echo teste> "%ROOT%\diagnostico-escrita.tmp" 2>>"%OUT%"
if exist "%ROOT%\diagnostico-escrita.tmp" (
  echo   OK: a pasta permite gravar arquivos. >> "%OUT%"
  del "%ROOT%\diagnostico-escrita.tmp" >nul 2>&1
) else (
  echo   FALHOU: a pasta esta somente leitura ou sem permissao. >> "%OUT%"
  set /a ERROS+=1
)
if exist "%ROOT%\servidor\banco.db" (
  "%NODE%" -e "try { const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(process.argv[1], { readOnly: true }); const u = d.prepare('SELECT COUNT(*) AS c FROM units').get().c; const i = d.prepare('SELECT COUNT(*) AS c FROM unit_ips').get().c; console.log('banco OK: ' + u + ' unidades e ' + i + ' IP(s)'); d.close(); } catch (e) { console.log('banco FALHOU: ' + e.message); process.exit(1); }" "%ROOT%\servidor\banco.db" >> "%OUT%" 2>&1
  if errorlevel 1 set /a ERROS+=1
) else (
  echo   banco.db nao existe: o servidor criara um novo com a base de Caieiras. >> "%OUT%"
)
echo. >> "%OUT%"

echo [5/7] Verificando as portas 8787 e 8788...
echo --- 5. Portas 8787/8788 --- >> "%OUT%"
netstat -ano | findstr /C:":8787" /C:":8788" >> "%OUT%" 2>&1
if errorlevel 1 echo   Nenhuma conexao nas portas 8787/8788 ^(normal se o servidor esta parado^). >> "%OUT%"
echo. >> "%OUT%"

echo [6/7] Testando a resposta do servidor...
echo --- 6. Resposta do servidor --- >> "%OUT%"
powershell -NoProfile -Command "try { $c = New-Object Net.WebClient; $c.Proxy = $null; $r = $c.DownloadString('http://127.0.0.1:8787/api/status'); 'Respondeu: ' + $r } catch { 'Sem resposta em http://127.0.0.1:8787/api/status' }" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [7/7] Lendo o servidor.log...
echo --- 7. servidor.log (ultimas 25 linhas) --- >> "%OUT%"
if exist "%ROOT%\servidor\servidor.log" (
  powershell -NoProfile -Command "Get-Content -Path 'servidor\servidor.log' -Tail 25" >> "%OUT%" 2>&1
) else (
  echo   servidor.log ainda nao existe: o servidor nunca chegou a iniciar. >> "%OUT%"
)
echo. >> "%OUT%"

echo ============================================================ >> "%OUT%"
if %ERROS%==0 (
  echo  Resultado: nenhum problema basico encontrado. >> "%OUT%"
) else (
  echo  Resultado: %ERROS% problema^(s^) encontrado^(s^). Veja os itens FALTA/FALHOU. >> "%OUT%"
)
echo ============================================================ >> "%OUT%"

echo.
echo  Diagnostico concluido.
echo  Arquivo: %OUT%
echo.
type "%OUT%"
echo.
echo  Envie o arquivo diagnostico.txt para o suporte.
echo.
start "" notepad "%OUT%"
pause
