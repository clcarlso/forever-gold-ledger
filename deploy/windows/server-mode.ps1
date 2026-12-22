# SERVER MODE: keep this PC awake and the bot running.
#  - turns off sleep and hibernate while plugged in (the screen still turns off)
#  - starts Docker Desktop and the bot stack at every sign-in (scheduled task)
#  - builds and starts the stack now
# Your previous power settings are saved and put back by PC Mode. Safe to run again.
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-SelfElevate $PSCommandPath

$ScreenOffMinutes = 10

try {
  Write-Step 'Checking setup'
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker Desktop is not installed. Install it from docker.com, then run this again.' }
  $envFile = Join-Path $RepoRoot '.env'
  if (-not (Test-Path $envFile)) { throw "No .env in $RepoRoot. Copy it from your main PC first (see HOSTING.md)." }
  if (-not (Select-String -Path $envFile -Pattern '^\s*POSTGRES_PASSWORD\s*=\s*\S' -Quiet)) { throw 'Add POSTGRES_PASSWORD=<any long random text> to .env first.' }
  if (-not (Select-String -Path $envFile -Pattern '^\s*DISCORD_ALLOWED_GUILD_IDS\s*=\s*\S' -Quiet)) { throw 'Add DISCORD_ALLOWED_GUILD_IDS=<your Discord server id> to .env first.' }
  Write-Ok "Repo: $RepoRoot"

  Write-Step 'Power: no sleep while plugged in'
  if (-not (Test-Path $PowerFile)) {
    $before = @{}
    foreach ($p in $PowerSettings) { $before[$p.Name] = Get-AcPowerValue $p.Sub $p.Setting }
    $before | ConvertTo-Json | Set-Content -Path $PowerFile -Encoding UTF8
    Write-Ok "Saved your current settings to $PowerFile"
  } else {
    Write-Ok 'Already in Server Mode; your original settings are still saved.'
  }
  foreach ($p in $PowerSettings) {
    $value = if ($p.Name -eq 'screen') { $ScreenOffMinutes * 60 } else { 0 }
    Set-AcPowerValue $p.Sub $p.Setting $value
  }
  powercfg /setactive SCHEME_CURRENT | Out-Null
  Write-Ok "Sleep: never. Hibernate: never. Screen off after $ScreenOffMinutes minutes."

  Write-Step 'Start the bot at every sign-in'
  $starter = Join-Path $PSScriptRoot 'start-stack.ps1'
  $action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$starter`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force | Out-Null
  Write-Ok "Scheduled task '$TaskName' added."

  Write-Step 'Starting Docker and the bot (the first build takes a few minutes)'
  if (-not (Wait-Docker 600)) { throw 'Docker Desktop did not start within 10 minutes. Open it once by hand, then run this again.' }
  Invoke-Compose @('up', '-d', '--build')
  Invoke-Compose @('ps')

  Write-Host ''
  Write-Host 'SERVER MODE IS ON.' -ForegroundColor Green
  Write-Host 'The bot restarts by itself after crashes, and after a reboot once Windows signs in.'
  Write-Host 'Two one-time settings this script cannot change for you (see HOSTING.md):'
  Write-Host '  - Automatic sign-in after a restart (run netplwiz).'
  Write-Host '  - BIOS: "Restore on AC Power Loss" = Power On.'
  Write-Host 'Check on it any time with "Status.cmd". Go back to normal with "PC Mode.cmd".'
} catch {
  Write-Host ''
  Write-Host "STOPPED: $_" -ForegroundColor Red
}
Read-Host "`nPress Enter to close"
