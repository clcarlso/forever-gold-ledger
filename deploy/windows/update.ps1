# UPDATE: download the latest bot from GitHub, rebuild, restart, and refresh the slash commands.
# Your data stays in Postgres. Works in Server Mode or PC Mode (it starts Docker if needed).
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  Write-Step 'Downloading the latest code'
  Push-Location $RepoRoot
  try {
    git pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw 'git pull failed (see above). Local edits in the repo folder can cause this.' }
  } finally { Pop-Location }

  Write-Step 'Rebuilding and restarting (a few minutes)'
  if (-not (Wait-Docker 600)) { throw 'Docker Desktop did not start within 10 minutes.' }
  Invoke-Compose @('up', '-d', '--build')

  Write-Step 'Refreshing slash commands in Discord'
  Invoke-Compose @('run', '--rm', '--no-deps', 'bot', 'pnpm', 'bot:register')

  Write-Host "`nUPDATED." -ForegroundColor Green
} catch {
  Write-Host "`nSTOPPED: $_" -ForegroundColor Red
}
Read-Host "`nPress Enter to close"
