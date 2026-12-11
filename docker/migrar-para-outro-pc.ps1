#requires -Version 5.1
[CmdletBinding()]
param(
  [switch]$Preparar,
  [switch]$Instalar,
  [switch]$ReimportarBanco,
  [switch]$Rebuild,
  [string]$DesktopPath = ''
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DockerDir = $PSScriptRoot
if (-not $DesktopPath) { $DesktopPath = [Environment]::GetFolderPath('Desktop') }

$LogDir = Join-Path $env:LOCALAPPDATA 'MonitorUnidades'
$LogFile = Join-Path $LogDir 'migracao.log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$VolumeName = 'monitor-unidades_monitor-data'
$ContainerName = 'monitor-unidades'
$DbPath = Join-Path $ProjectRoot 'servidor\banco.db'
$DockerDesktopExe = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'

try {
  $package = Get-Content -LiteralPath (Join-Path $ProjectRoot 'package.json') -Raw | ConvertFrom-Json
  $ImageName = "monitor-de-unidades:$($package.version)"
} catch {
  $ImageName = 'monitor-de-unidades:3.11.0'
}

function Write-Log {
  param([string]$Message, [string]$Level = 'INFO')
  $line = ('[{0:yyyy-MM-dd HH:mm:ss}] [{1}] {2}' -f (Get-Date), $Level, $Message)
  Write-Host $line
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

function Test-Admin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Resolve-DockerExe {
  $candidates = @(
    'C:\Program Files\Docker\Docker\resources\bin\docker.exe',
    (Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  $command = Get-Command docker.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  return $null
}

function Test-DockerEngine {
  param([string]$Exe)
  if (-not $Exe) { return $false }
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $null = & $Exe info 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = $oldEap
  return ($code -eq 0)
}

function Test-Wsl {
  $command = Get-Command wsl.exe -ErrorAction SilentlyContinue
  if (-not $command) { return $false }
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $null = & wsl.exe --status 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = $oldEap
  return ($code -eq 0)
}

function Start-DockerDesktop {
  param([string]$Exe)
  if (Test-Path -LiteralPath $DockerDesktopExe) {
    Write-Log 'Abrindo o Docker Desktop...'
    Start-Process -FilePath $DockerDesktopExe | Out-Null
  } elseif ($Exe) {
    Write-Log 'Solicitando ao Docker que inicie...'
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    (& $Exe desktop start 2>&1) | ForEach-Object { Write-Log $_ }
    $ErrorActionPreference = $oldEap
  }

  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if (Test-DockerEngine $Exe) { return $true }
  }
  return $false
}

function Install-Prerequisites {
  $needReboot = $false

  if (-not (Test-Wsl)) {
    Write-Log 'WSL 2 nao encontrado. Instalando...'
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    (& wsl.exe --install --no-distribution 2>&1) | ForEach-Object { Write-Log $_ }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $oldEap
    if ($code -ne 0) { Write-Log "wsl --install retornou codigo $code." 'AVISO' }
    $needReboot = $true
  } else {
    Write-Log 'WSL 2 ja esta instalado.'
  }

  $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($winget) {
    Write-Log 'Instalando o Docker Desktop pelo winget (pode demorar varios minutos)...'
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    (& winget.exe install -e --id Docker.DockerDesktop --silent --disable-interactivity --accept-package-agreements --accept-source-agreements 2>&1) | ForEach-Object { Write-Log $_ }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $oldEap
    if ($code -ne 0) {
      Write-Log "winget retornou codigo $code. Se o Docker ja estava instalado, isso pode ser normal." 'AVISO'
    }
  } else {
    Write-Log 'winget nao encontrado. Baixando o instalador oficial do Docker...'
    $url = 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe'
    $installer = Join-Path $env:TEMP 'DockerDesktopInstaller.exe'
    Invoke-WebRequest -Uri $url -OutFile $installer -UseBasicParsing
    $process = Start-Process -FilePath $installer -ArgumentList @('install', '--quiet', '--accept-license') -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Instalador do Docker retornou codigo $($process.ExitCode)." }
  }

  return $needReboot
}

function Wait-Healthy {
  param([string]$Exe, [int]$Attempts = 60)
  for ($i = 0; $i -lt $Attempts; $i++) {
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $status = & $Exe inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $ContainerName 2>$null
    $ErrorActionPreference = $oldEap
    if ($status -eq 'healthy' -or $status -eq 'running') { return $true }
    if ($status -eq 'unhealthy' -or $status -eq 'exited' -or $status -eq 'dead') { return $false }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Export-VolumeDb {
  param([string]$Destination)

  Push-Location -LiteralPath $ProjectRoot
  try {
    Write-Log 'Subindo o container para exportar o banco...'
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    (& $script:DockerExe compose up -d 2>&1) | ForEach-Object { Write-Log $_ }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $oldEap
    if ($code -ne 0) { throw 'Falha ao subir o container.' }

    if (-not (Wait-Healthy -Exe $script:DockerExe)) {
      throw 'O container nao ficou saudavel; nao foi possivel exportar o banco.'
    }

    $js = @'
const fs = require('node:fs');
const target = '/data/.migracao-banco.db';
try { fs.unlinkSync(target); } catch {}
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/data/banco.db');
db.exec("VACUUM INTO '" + target + "'");
db.close();
const check = new DatabaseSync(target, { readOnly: true });
const one = (sql) => Object.values(check.prepare(sql).get())[0];
console.log('STATS ' + JSON.stringify({
  integrity: one('PRAGMA integrity_check'),
  units: one('SELECT COUNT(*) FROM units'),
  ips: one('SELECT COUNT(*) FROM unit_ips'),
  checks: one('SELECT COUNT(*) FROM checks'),
  incidents: one('SELECT COUNT(*) FROM incidents')
}));
check.close();
'@

    $output = $js | & $script:DockerExe exec -i $ContainerName node - 2>&1
    if ($LASTEXITCODE -ne 0) {
      throw "Falha ao gerar a copia do banco: $output"
    }
    $statsLine = @($output) | Where-Object { $_ -like 'STATS *' } | Select-Object -Last 1
    if ($statsLine) { Write-Log $statsLine.Replace('STATS ', 'Banco: ') }

    $destinationDir = Split-Path -Parent $Destination
    New-Item -ItemType Directory -Force -Path $destinationDir | Out-Null
    if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Force }

    Write-Log 'Copiando o banco para a pasta do projeto...'
    & $script:DockerExe cp "${ContainerName}:/data/.migracao-banco.db" $Destination
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao copiar o banco do container.' }
    & $script:DockerExe exec $ContainerName rm -f /data/.migracao-banco.db | Out-Null

    if (-not (Test-Path -LiteralPath $Destination) -or (Get-Item -LiteralPath $Destination).Length -eq 0) {
      throw "O arquivo $Destination nao foi gerado."
    }
    $sizeKb = [math]::Round((Get-Item -LiteralPath $Destination).Length / 1KB, 1)
    Write-Log "Banco exportado: $Destination ($sizeKb KB)"
  } finally {
    Pop-Location
  }
}

function Invoke-Preparar {
  Write-Log '=== ETAPA 1: exportar o banco do PC atual ==='

  if (-not $script:DockerExe) {
    throw 'Docker nao encontrado neste PC. Se o banco ja esta em servidor\banco.db, copie a pasta inteira e use a opcao 2 no PC novo.'
  }

  if (-not (Test-DockerEngine $script:DockerExe)) {
    Write-Log 'Docker parado. Tentando iniciar...'
    if (-not (Start-DockerDesktop $script:DockerExe)) {
      throw 'Nao foi possivel iniciar o Docker. Abra o Docker Desktop e rode de novo.'
    }
  }

  $stamp = Get-Date -Format 'yyyy-MM-dd-HHmmss'
  $backupDir = Join-Path $ProjectRoot "backups\migracao-$stamp"
  if (Test-Path -LiteralPath $DbPath) {
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    Copy-Item -LiteralPath $DbPath -Destination (Join-Path $backupDir 'banco.db') -Force
    Write-Log "Copia do banco anterior guardada em: $backupDir"
  }

  Export-VolumeDb -Destination $DbPath

  Write-Log 'ETAPA 1 concluida.'
  Write-Log 'Agora copie a pasta inteira do projeto para o outro PC.'
  Write-Log 'No PC novo, abra docker\Migrar para Outro PC.bat e escolha a opcao 2.'
}

function Invoke-Instalar {
  Write-Log '=== ETAPA 2: instalar e iniciar no PC novo ==='

  if (-not (Test-Admin)) {
    Write-Log 'Solicitando permissao de administrador...'
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Instalar')
    if ($ReimportarBanco) { $arguments += '-ReimportarBanco' }
    if ($Rebuild) { $arguments += '-Rebuild' }
    if ($DesktopPath) { $arguments += @('-DesktopPath', "`"$DesktopPath`"") }
    try {
      $elevated = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $arguments -WorkingDirectory $DockerDir -PassThru -Wait
      exit $elevated.ExitCode
    } catch {
      throw 'Permissao de administrador negada.'
    }
  }

  $script:DockerExe = Resolve-DockerExe
  $needReboot = $false
  if (-not $script:DockerExe) {
    $needReboot = Install-Prerequisites
    $script:DockerExe = Resolve-DockerExe
  } else {
    Write-Log 'Docker ja esta instalado.'
  }

  if (-not $script:DockerExe) {
    Write-Log 'O Docker foi instalado, mas o comando ainda nao aparece.' 'AVISO'
    Write-Log 'Reinicie o PC e rode este script novamente (opcao 2).' 'AVISO'
    exit 2
  }

  if (-not (Test-DockerEngine $script:DockerExe)) {
    Write-Log 'Iniciando o Docker Desktop...'
    if (-not (Start-DockerDesktop $script:DockerExe)) {
      Write-Log 'O Docker ainda nao esta pronto.' 'AVISO'
      Write-Log 'Reinicie o PC (ou faca logoff/login) e rode a opcao 2 novamente.' 'AVISO'
      exit 2
    }
  }
  Write-Log 'Docker pronto.'

  $envFile = Join-Path $ProjectRoot '.env'
  if (-not (Test-Path -LiteralPath $envFile)) {
    $example = Join-Path $ProjectRoot '.env.example'
    if (Test-Path -LiteralPath $example) {
      Copy-Item -LiteralPath $example -Destination $envFile
      Write-Log 'Criado .env a partir do .env.example. Revise os valores.'
    }
  }

  Push-Location -LiteralPath $ProjectRoot
  try {
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $script:DockerExe image inspect $ImageName *> $null
    $imageExists = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $oldEap

    if ($Rebuild -or -not $imageExists) {
      Write-Log "Construindo a imagem $ImageName (pode demorar)..."
      & $script:DockerExe compose build
      if ($LASTEXITCODE -ne 0) { throw 'Falha no build da imagem.' }
    } else {
      Write-Log "Imagem $ImageName ja existe."
    }

    $volumes = & $script:DockerExe volume ls --filter "name=^${VolumeName}$" --format '{{.Name}}'
    $volumeExists = ($volumes -contains $VolumeName)

    if ($volumeExists -and -not $ReimportarBanco) {
      Write-Log 'O volume de dados ja existe; mantendo o banco atual.'
      Write-Log 'Para sobrescrever com servidor\banco.db, use -ReimportarBanco.'
    } else {
      if (-not (Test-Path -LiteralPath $DbPath)) {
        throw "Banco nao encontrado em $DbPath. Copie a pasta inteira do PC antigo."
      }

      if ($volumeExists) {
        $stamp = Get-Date -Format 'yyyy-MM-dd-HHmmss'
        $backup = Join-Path $ProjectRoot "backups\volume-$stamp\banco.db"
        Write-Log 'Fazendo backup do volume antes de sobrescrever...'
        try {
          Export-VolumeDb -Destination $backup
        } catch {
          Write-Log ("Nao foi possivel salvar o backup do volume: " + $_.Exception.Message) 'AVISO'
        }
      }

      Write-Log 'Importando servidor\banco.db para o volume...'
      & (Join-Path $DockerDir 'importar-banco.ps1') -Database $DbPath
      if ($LASTEXITCODE -ne 0) { throw 'Falha ao importar o banco.' }
    }

    Write-Log 'Subindo o painel...'
    $iniciar = Join-Path $DockerDir 'iniciar-monitor.ps1'
    $process = Start-Process -FilePath 'powershell.exe' `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$iniciar`"") `
      -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 0) {
      throw 'O painel nao iniciou; veja o log em %LOCALAPPDATA%\MonitorUnidades\iniciar.log.'
    }
  } finally {
    Pop-Location
  }

  $atalhos = Join-Path $DockerDir 'criar-atalhos.ps1'
  if (Test-Path -LiteralPath $atalhos) {
    try {
      & $atalhos -DesktopPath $DesktopPath
    } catch {
      Write-Log ("Nao foi possivel recriar os atalhos: " + $_.Exception.Message) 'AVISO'
    }
  }

  Write-Log 'ETAPA 2 concluida: monitor no ar em http://127.0.0.1:8787/'
}

$script:DockerExe = Resolve-DockerExe

try {
  if ($Preparar -and $Instalar) { throw 'Use apenas -Preparar ou -Instalar.' }

  if ($Preparar) {
    Invoke-Preparar
  } elseif ($Instalar) {
    Invoke-Instalar
  } else {
    Write-Host 'Uso:'
    Write-Host '  .\migrar-para-outro-pc.ps1 -Preparar   # no PC antigo'
    Write-Host '  .\migrar-para-outro-pc.ps1 -Instalar   # no PC novo'
    exit 1
  }

  Write-Log 'Concluido.'
  exit 0
} catch {
  Write-Log ("ERRO: " + $_.Exception.Message) 'ERRO'
  exit 1
}
