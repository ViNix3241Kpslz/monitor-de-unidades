param(
  [switch]$ForceImport,
  [int]$WaitSeconds = 900
)

# Finaliza a instalacao do Docker no Windows:
# - abre o Docker Desktop e espera o motor subir;
# - para o servidor local (se estiver no ar);
# - importa o banco atual para o volume, se ainda nao existir;
# - sobe o container, espera o healthcheck e abre o painel.
#
# Uso (depois de reiniciar o PC):
#   .\docker\finalizar-instalacao.ps1
#   .\docker\finalizar-instalacao.ps1 -ForceImport   # reimporta o banco atual

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $env:TEMP 'monitor-docker-finalizacao.log'
$dockerExe = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
$dockerDesktop = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
$volume = 'monitor-unidades_monitor-data'
$failed = $false

New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null

function Passo($msg) {
  Write-Host ""
  Write-Host "============================================================"
  Write-Host " $msg"
  Write-Host "============================================================"
}

function Test-DockerEngine {
  try {
    & $dockerExe info *> $null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

try {
  Set-Location $root

  if (-not (Test-Path $dockerExe)) {
    $cmd = Get-Command docker.exe -ErrorAction SilentlyContinue
    if ($cmd) { $dockerExe = $cmd.Source }
  }
  if (-not (Test-Path $dockerExe)) {
    throw "Docker Desktop nao encontrado. Rode a instalacao primeiro."
  }
  $env:Path = "$(Split-Path $dockerExe);$env:Path"

  if (-not (Test-Path $dockerDesktop)) {
    throw "Docker Desktop nao encontrado em $dockerDesktop."
  }

  Passo "Abrindo o Docker Desktop"
  if (-not (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue)) {
    Start-Process $dockerDesktop | Out-Null
    # O primeiro start depois do reboot pode demorar; o polling abaixo cobre.
    Start-Sleep -Seconds 5
  }

  Passo "Esperando o motor do Docker (ate $WaitSeconds segundos)"
  $ok = $false
  for ($i = 0; $i -lt [Math]::Ceiling($WaitSeconds / 3); $i++) {
    if (Test-DockerEngine) { $ok = $true; break }
    Start-Sleep -Seconds 3
  }
  if (-not $ok) {
    throw "O motor do Docker nao subiu. Abra o Docker Desktop, aceite o contrato/licenca se aparecer e rode este script de novo."
  }
  & $dockerExe version

  Passo "Baixando as imagens base (com novas tentativas)"
  foreach ($img in @('alpine:3.20', 'node:24-bookworm-slim')) {
    $pulled = $false
    for ($i = 1; $i -le 6; $i++) {
      & $dockerExe pull --quiet $img
      if ($LASTEXITCODE -eq 0) { $pulled = $true; break }
      Write-Host "Falha ao baixar $img (tentativa $i de 6). Aguardando 20s..."
      Start-Sleep -Seconds 20
    }
    if (-not $pulled) { throw "Nao foi possivel baixar $img. Verifique internet/proxy e rode de novo." }
    Write-Host "Imagem pronta: $img"
  }

  Passo "Parando o servidor local (se estiver no ar)"
  try {
    Invoke-RestMethod -Uri 'http://127.0.0.1:8788/stop' -Method Post -TimeoutSec 8 | Out-Null
    Start-Sleep -Seconds 3
  } catch {
    Write-Host "Supervisor nao respondeu (pode ja estar parado)."
  }

  $listeners = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
  if ($listeners) {
    $pids = ($listeners.OwningProcess | Sort-Object -Unique) -join ', '
    throw "A porta 8787 ainda esta ocupada (PID(s): $pids). Feche o servidor local e rode de novo."
  }

  Passo "Preparando o .env"
  if (-not (Test-Path (Join-Path $root '.env'))) {
    Copy-Item (Join-Path $root '.env.example') (Join-Path $root '.env')
    Write-Host "Criado .env a partir de .env.example (loopback/127.0.0.1)."
  } else {
    Write-Host ".env ja existe; mantendo a configuracao atual."
  }

  Passo "Verificando o volume e o banco"
  & $dockerExe volume create $volume | Out-Null
  $hasDb = (& $dockerExe run --rm --mount "type=volume,source=$volume,target=/data" alpine:3.20 sh -c "test -f /data/banco.db && echo yes || echo no").Trim()
  Write-Host "Banco no volume: $hasDb"

  if ($ForceImport -or $hasDb -ne 'yes') {
    Passo "Importando o banco atual para o volume"
    & (Join-Path $root 'docker\importar-banco.ps1') -Volume $volume
  } else {
    Write-Host "Banco ja existe no volume; importacao ignorada (use -ForceImport para substituir)."
  }

  Passo "Subindo o container"
  & $dockerExe compose up -d --build
  if ($LASTEXITCODE -ne 0) { throw "Falha no docker compose up." }

  Passo "Esperando o painel responder"
  $health = $null
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 3
      if ($health.ok) { break }
    } catch { }
    Start-Sleep -Seconds 2
  }
  if (-not $health -or -not $health.ok) {
    & $dockerExe compose logs --tail 40 monitor
    throw "O painel nao respondeu. Veja os logs acima."
  }

  Passo "Conferindo os dados"
  $status = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/status' -TimeoutSec 5
  $report = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/report/outages?days=0' -TimeoutSec 5
  Write-Host "Versao: $($status.version)"
  Write-Host "Unidades: $($status.units) | IPs monitorados: $($status.targets) | Coletor: $($status.sampler)"
  Write-Host "Quedas registradas: $($report.totals.incidents) | Unidades afetadas: $($report.totals.unitsWithFalls)"

  Passo "Container"
  & $dockerExe compose ps

  Write-Host ""
  Write-Host "Tudo pronto. Abrindo o painel em http://127.0.0.1:8787/"
  Start-Process 'http://127.0.0.1:8787/'
} catch {
  $failed = $true
  Write-Host ""
  Write-Host "ERRO: $($_.Exception.Message)"
  Write-Host "Log completo: $log"
} finally {
  Stop-Transcript | Out-Null
}

if ($failed) { exit 1 }
