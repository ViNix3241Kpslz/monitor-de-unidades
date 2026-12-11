#requires -Version 5.1
[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$Rebuild
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $env:LOCALAPPDATA 'MonitorUnidades'
$LogFile = Join-Path $LogDir 'iniciar.log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 1MB)) {
  Move-Item -LiteralPath $LogFile -Destination ($LogFile + '.old') -Force
}

function Write-Log {
  param([string]$Message, [string]$Level = 'INFO')
  $line = ('[{0:yyyy-MM-dd HH:mm:ss}] [{1}] {2}' -f (Get-Date), $Level, $Message)
  Write-Host $line
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

function Stop-WithError {
  param([string]$Message)
  Write-Log $Message 'ERRO'
  exit 1
}

$dockerExe = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
if (-not (Test-Path -LiteralPath $dockerExe)) {
  $cmd = Get-Command docker.exe -ErrorAction SilentlyContinue
  if ($cmd) { $dockerExe = $cmd.Source }
}
if (-not (Test-Path -LiteralPath $dockerExe)) {
  Stop-WithError 'Docker nao encontrado. Instale o Docker Desktop: https://www.docker.com/products/docker-desktop/'
}

function Test-DockerEngine {
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $null = & $dockerExe info 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = $oldEap
  return ($code -eq 0)
}

Write-Log '=== Iniciando o Monitor de Unidades ==='
Write-Log 'Verificando o Docker...'

if (-not (Test-DockerEngine)) {
  Write-Log 'Docker Desktop nao esta rodando. Iniciando...'
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $desktopOutput = & $dockerExe desktop start 2>&1
  $ErrorActionPreference = $oldEap
  $desktopOutput | ForEach-Object { Write-Log $_ }
  Start-Sleep -Seconds 2

  if (-not (Test-DockerEngine)) {
    $desktopExe = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
    if (Test-Path -LiteralPath $desktopExe) {
      Start-Process -FilePath $desktopExe | Out-Null
    }
  }

  $ready = $false
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if (Test-DockerEngine) { $ready = $true; break }
  }
  if (-not $ready) {
    Stop-WithError 'O Docker nao ficou pronto em 3 minutos. Abra o Docker Desktop e tente de novo.'
  }
  Write-Log 'Docker pronto.'
} else {
  Write-Log 'Docker ja esta rodando.'
}

$envFile = Join-Path $ProjectRoot '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  $example = Join-Path $ProjectRoot '.env.example'
  if (-not (Test-Path -LiteralPath $example)) {
    Stop-WithError 'Arquivo .env.example nao encontrado.'
  }
  Copy-Item -LiteralPath $example -Destination $envFile
  Write-Log 'Criado .env a partir do .env.example.'
}

try {
  $listeners = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction Stop
  foreach ($l in $listeners) {
    $proc = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -notmatch 'docker|com\.docker') {
      Stop-WithError ('A porta 8787 esta em uso por {0} (PID {1}). Feche o servidor local (scripts\windows\iniciar-servidor.bat) e tente de novo.' -f $proc.ProcessName, $l.OwningProcess)
    }
  }
} catch [System.Management.Automation.CommandNotFoundException] {
} catch {
}

$volumeName = 'monitor-unidades_monitor-data'
$vols = & $dockerExe volume ls --filter ('name=^{0}$' -f $volumeName) --format '{{.Name}}'
if ($vols -notcontains $volumeName) {
  $db = Join-Path $ProjectRoot 'servidor\banco.db'
  if (Test-Path -LiteralPath $db) {
    Write-Log 'Primeira execucao: importando o banco para o volume...'
    try {
      & (Join-Path $PSScriptRoot 'importar-banco.ps1') -Database $db
    } catch {
      Stop-WithError ('Falha ao importar o banco: ' + $_.Exception.Message)
    }
  } else {
    Write-Log 'Volume novo e servidor\banco.db ausente. O sistema vai criar a base inicial.' 'AVISO'
  }
} else {
  Write-Log 'Volume do banco ja existe.'
}

Set-Location -LiteralPath $ProjectRoot
$image = 'monitor-de-unidades:3.11.0'
& $dockerExe image inspect $image *> $null
$imageExists = ($LASTEXITCODE -eq 0)

if ($Rebuild -or -not $imageExists) {
  Write-Log 'Construindo a imagem Docker...'
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $buildOutput = & $dockerExe compose build 2>&1
  $buildCode = $LASTEXITCODE
  $ErrorActionPreference = $oldEap
  $buildOutput | ForEach-Object { Write-Log $_ }
  if ($buildCode -ne 0) { Stop-WithError 'Falha no build da imagem.' }
} else {
  Write-Log 'Imagem Docker ja existe.'
}

Write-Log 'Subindo o container...'
$oldEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$upOutput = & $dockerExe compose up -d 2>&1
$upCode = $LASTEXITCODE
$ErrorActionPreference = $oldEap
$upOutput | ForEach-Object { Write-Log $_ }
if ($upCode -ne 0) { Stop-WithError 'Falha ao subir o container.' }

$healthUrl = 'http://127.0.0.1:8787/api/health'
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $r = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 3
    if ($r.ok) { $healthy = $true; break }
  } catch {
  }
  Start-Sleep -Seconds 2
}

if (-not $healthy) {
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  (& $dockerExe compose ps 2>&1) | ForEach-Object { Write-Log $_ }
  (& $dockerExe compose logs --tail 40 2>&1) | ForEach-Object { Write-Log $_ }
  $ErrorActionPreference = $oldEap
  Stop-WithError 'O painel nao respondeu em 2 minutos. Veja o log acima.'
}

if (-not $NoBrowser) {
  Start-Process 'http://127.0.0.1:8787/'
}

Write-Log 'Monitor pronto: http://127.0.0.1:8787/'
$oldEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
(& $dockerExe compose ps 2>&1) | ForEach-Object { Write-Log $_ }
$ErrorActionPreference = $oldEap
exit 0
