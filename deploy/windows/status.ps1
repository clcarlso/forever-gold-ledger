# STATUS: is the bot up, and what has it logged lately? Changes nothing.
. (Join-Path $PSScriptRoot 'common.ps1')

$mode = if (Test-Path $PowerFile) { 'SERVER MODE' } else { 'PC MODE' }
Write-Host "This PC is in $mode." -ForegroundColor Cyan

if (-not (Test-DockerReady)) {
  Write-Warn 'Docker is not running, so the bot is offline.'
} else {
  Write-Step 'Services (db, bot, worker, backup should say "Up"; migrate "Exited (0)")'
  Invoke-Compose @('ps', '-a')
  Write-Step 'Bot: last 40 lines'
  Invoke-Compose @('logs', '--tail', '40', 'bot')
  Write-Step 'Worker: last 15 lines'
  Invoke-Compose @('logs', '--tail', '15', 'worker')
}
if (Test-Path $StartLog) {
  Write-Step 'Sign-in starter: last 5 lines'
  Get-Content $StartLog -Tail 5
}
Write-Host "`nLive bot log: open PowerShell in $RepoRoot and run: docker compose logs -f bot   (Ctrl+C stops watching)"
Read-Host "`nPress Enter to close"
