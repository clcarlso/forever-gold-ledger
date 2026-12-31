# Run at sign-in by the scheduled task that Server Mode creates (hidden window).
# Starts Docker Desktop, waits for it, then makes sure the bot stack is up.
# Output goes to %LOCALAPPDATA%\ForeverGoldLedger\start.log.
. (Join-Path $PSScriptRoot 'common.ps1')

Start-Transcript -Path $StartLog -Append | Out-Null
try {
  Write-Host "$(Get-Date -Format s) starting"
  if (-not (Wait-Docker 900)) { throw 'Docker did not start within 15 minutes.' }
  Invoke-Compose @('up', '-d')
  Write-Host "$(Get-Date -Format s) stack is up"
} catch {
  Write-Host "$(Get-Date -Format s) ERROR: $_"
  exit 1
} finally {
  Stop-Transcript | Out-Null
}
