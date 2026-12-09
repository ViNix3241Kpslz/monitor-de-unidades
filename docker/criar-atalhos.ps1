#requires -Version 5.1
param(
  [string]$DesktopPath = ''
)

$ErrorActionPreference = 'Stop'

if (-not $DesktopPath) { $DesktopPath = [Environment]::GetFolderPath('Desktop') }
$DockerDir = $PSScriptRoot
$ProjectRoot = Split-Path -Parent $DockerDir

if (-not (Test-Path -LiteralPath $DesktopPath)) {
  New-Item -ItemType Directory -Force -Path $DesktopPath | Out-Null
}

$iconLocation = "$env:SystemRoot\System32\imageres.dll,109"
$iconDir = Join-Path $env:LOCALAPPDATA 'MonitorUnidades'
$iconPath = Join-Path $iconDir 'monitor.ico'
$png = Join-Path $ProjectRoot 'office-addin\assets\icon-80.png'

if (Test-Path -LiteralPath $png) {
  try {
    New-Item -ItemType Directory -Force -Path $iconDir | Out-Null
    Add-Type -AssemblyName System.Drawing
    $image = [System.Drawing.Image]::FromFile($png)
    $bitmap = New-Object System.Drawing.Bitmap 64, 64
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.DrawImage($image, 0, 0, 64, 64)
    $graphics.Dispose()
    $icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $stream = [System.IO.File]::Create($iconPath)
    $icon.Save($stream)
    $stream.Close()
    $icon.Dispose()
    $bitmap.Dispose()
    $image.Dispose()
    $iconLocation = "$iconPath,0"
  } catch {
    $iconLocation = "$env:SystemRoot\System32\imageres.dll,109"
  }
}

$script:Shell = New-Object -ComObject WScript.Shell
$script:IconLocation = $iconLocation

function New-Shortcut {
  param(
    [string]$Name,
    [string]$Target,
    [string]$Description
  )
  $path = Join-Path $DesktopPath "$Name.lnk"
  $shortcut = $script:Shell.CreateShortcut($path)
  $shortcut.TargetPath = $Target
  $shortcut.WorkingDirectory = $ProjectRoot
  $shortcut.IconLocation = $script:IconLocation
  $shortcut.Description = $Description
  $shortcut.Save()
  Write-Host "Atalho criado: $path"
}

New-Shortcut `
  -Name 'Monitor de Unidades' `
  -Target (Join-Path $DockerDir 'Iniciar Monitor de Unidades.bat') `
  -Description 'Iniciar o Docker e o Monitor de Unidades'

New-Shortcut `
  -Name 'Parar Monitor de Unidades' `
  -Target (Join-Path $DockerDir 'Parar Monitor de Unidades.bat') `
  -Description 'Parar o Monitor de Unidades (preserva o banco)'

Write-Host 'Atalhos prontos na Area de Trabalho.'
