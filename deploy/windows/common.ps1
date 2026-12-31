# Shared helpers for the Server Mode / PC Mode scripts. Dot-sourced, not run directly.

$ErrorActionPreference = 'Stop'
$RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$StateDir   = Join-Path $env:LOCALAPPDATA 'ForeverGoldLedger'
$PowerFile  = Join-Path $StateDir 'power-before-server-mode.json'
$StartLog   = Join-Path $StateDir 'start.log'
$TaskName   = 'Forever Gold Ledger - start bot at sign-in'
$DockerExe  = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Re-launch the calling script as administrator (one UAC prompt) and stop this copy.
function Invoke-SelfElevate([string]$ScriptPath) {
  if (Test-Admin) { return }
  Write-Host 'Asking Windows for administrator rights...'
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$ScriptPath`"")
  exit
}

function Write-Step([string]$Text) { Write-Host "`n== $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text)   { Write-Host "   $Text" -ForegroundColor Green }
function Write-Warn([string]$Text) { Write-Host "   $Text" -ForegroundColor Yellow }

# Power settings we change, as powercfg aliases. Values are seconds; 0 = never.
$PowerSettings = @(
  @{ Name = 'sleep';     Sub = 'SUB_SLEEP'; Setting = 'STANDBYIDLE' },
  @{ Name = 'hibernate'; Sub = 'SUB_SLEEP'; Setting = 'HIBERNATEIDLE' },
  @{ Name = 'screen';    Sub = 'SUB_VIDEO'; Setting = 'VIDEOIDLE' }
)

# Current plugged-in ("AC") value of one setting, in seconds, or $null if it can't be read.
function Get-AcPowerValue([string]$Sub, [string]$Setting) {
  $ErrorActionPreference = 'Continue'  # Windows PowerShell 5.1 turns redirected stderr into errors
  $out = powercfg /query SCHEME_CURRENT $Sub $Setting 2>$null
  # The output ends with the current AC index, then the DC index (after min/max/increment lines).
  # Matching only the hex values keeps this working on any Windows language.
  $hex = @($out | Select-String -Pattern ':\s*0x([0-9a-fA-F]{8})\s*$' | ForEach-Object { $_.Matches[0].Groups[1].Value })
  if ($hex.Count -lt 2) { return $null }
  return [Convert]::ToInt64($hex[$hex.Count - 2], 16)
}

function Set-AcPowerValue([string]$Sub, [string]$Setting, [long]$Seconds) {
  powercfg /setacvalueindex SCHEME_CURRENT $Sub $Setting $Seconds | Out-Null
}

function Test-DockerReady {
  $ErrorActionPreference = 'Continue'
  docker info *> $null
  return ($LASTEXITCODE -eq 0)
}

# Start Docker Desktop if needed and wait until the engine answers (up to $TimeoutSec).
function Wait-Docker([int]$TimeoutSec = 600) {
  if (Test-DockerReady) { return $true }
  if (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
    if (-not (Test-Path $DockerExe)) { throw "Docker Desktop is not installed (looked for $DockerExe)." }
    Start-Process -FilePath $DockerExe | Out-Null
  }
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    if (Test-DockerReady) { return $true }
  }
  return $false
}

function Invoke-Compose([string[]]$ComposeArgs) {
  Push-Location $RepoRoot
  try {
    & docker compose @ComposeArgs
    if ($LASTEXITCODE -ne 0) { throw "docker compose $($ComposeArgs -join ' ') failed (exit $LASTEXITCODE)." }
  } finally { Pop-Location }
}
