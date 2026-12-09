param(
  [string]$Database = '',
  [string]$Volume = 'monitor-unidades_monitor-data',
  [string]$Image = 'alpine:3.20'
)

# Copia o banco atual para o volume Docker antes da primeira subida.
# Uso: .\docker\importar-banco.ps1
#      .\docker\importar-banco.ps1 -Database "C:\copia\banco.db"

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Database) { $Database = Join-Path $root 'servidor\banco.db' }

$dockerExe = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
if (-not (Test-Path $dockerExe)) {
  $cmd = Get-Command docker.exe -ErrorAction SilentlyContinue
  if ($cmd) { $dockerExe = $cmd.Source }
}
if (-not (Test-Path $dockerExe)) {
  throw 'Docker nao encontrado. Instale o Docker Desktop e abra-o antes de rodar este script.'
}
$env:Path = "$(Split-Path $dockerExe);$env:Path"

if (-not (Test-Path -LiteralPath $Database -PathType Leaf)) { throw "Banco nao encontrado: $Database" }
$db = (Resolve-Path -LiteralPath $Database).Path
if (Test-Path -LiteralPath "${db}-wal") {
  throw "Existe ${db}-wal. Pare o servidor local por completo e faca checkpoint antes de copiar."
}

$name = Split-Path -Leaf $db

# O caminho do projeto tem espacos e acento; copiar para uma pasta simples
# evita problemas de bind mount no Docker Desktop.
$stage = Join-Path $env:TEMP 'monitor-docker-import'
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
Copy-Item -LiteralPath $db -Destination (Join-Path $stage 'banco.db') -Force

$oldEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$copyCode = 0

Push-Location $root
try {
  Write-Host 'Parando o container (se existir)...'
  (& $dockerExe compose stop monitor 2>&1) | Out-Null

  Write-Host "Garantindo o volume $Volume..."
  (& $dockerExe volume create $Volume 2>&1) | Out-Null

  Write-Host "Copiando $name para o volume..."
  & $dockerExe run --rm `
    --mount "type=bind,source=$stage,target=/backup,readonly" `
    --mount "type=volume,source=$Volume,target=/data" `
    $Image sh -c "cp '/backup/banco.db' /data/banco.db && rm -f /data/banco.db-wal /data/banco.db-shm && chown 1000:1000 /data /data/banco.db && chmod 0775 /data && chmod 0644 /data/banco.db" 2>&1 | ForEach-Object { Write-Host $_ }
  $copyCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $oldEap
  Pop-Location
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}

if ($copyCode -ne 0) { throw "Falha ao copiar o banco (codigo $copyCode)." }
Write-Host 'Banco copiado. Agora rode: docker compose up -d'
