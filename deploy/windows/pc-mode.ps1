# PC MODE: back to a normal desktop.
#  - stops the bot (its data stays in Postgres; Server Mode starts it again)
#  - removes the sign-in task
#  - puts your sleep / hibernate / screen settings back as they were
#  - quits Docker Desktop to free memory
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-SelfElevate $PSCommandPath

try {
  Write-Step 'Stopping the bot'
  if (Test-DockerReady) {
    Invoke-Compose @('stop')
    Write-Ok 'Stopped. Your data is kept.'
  } else {
    Write-Ok 'Docker is not running, nothing to stop.'
  }

  Write-Step 'Removing the sign-in task'
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Ok 'Removed.'
  } else {
    Write-Ok 'It was not there.'
  }

  Write-Step 'Restoring your power settings'
  if (Test-Path $PowerFile) {
    $before = Get-Content $PowerFile -Raw | ConvertFrom-Json
    foreach ($p in $PowerSettings) {
      $v = $before.($p.Name)
      if ($null -ne $v) { Set-AcPowerValue $p.Sub $p.Setting ([long]$v) }
    }
    powercfg /setactive SCHEME_CURRENT | Out-Null
    Remove-Item $PowerFile
    Write-Ok 'Sleep, hibernate and screen timeouts are back to what they were.'
  } else {
    Write-Warn 'No saved settings found (Server Mode was not on). Power settings left as they are.'
  }

  Write-Step 'Quitting Docker Desktop'
  Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue | Stop-Process -Force
  & { $ErrorActionPreference = 'Continue'; wsl.exe --shutdown 2>$null }
  Write-Ok 'Done.'

  Write-Host ''
  Write-Host 'PC MODE IS ON. The bot is offline until you run "Server Mode.cmd" again.' -ForegroundColor Green
} catch {
  Write-Host ''
  Write-Host "STOPPED: $_" -ForegroundColor Red
}
Read-Host "`nPress Enter to close"
