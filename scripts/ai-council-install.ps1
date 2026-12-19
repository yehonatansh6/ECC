# Installs the AI council watcher (Astra + Neon) as a hidden logon task for this user.
# Safe to re-run: it replaces the task and restarts the watcher. Undo: .\install-council.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$task = 'Claude AI Council'

if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $task -Confirm:$false
}
$pidFile = Join-Path $dir 'watcher.pid'
if (Test-Path $pidFile) {
  Stop-Process -Id ([int](Get-Content $pidFile)) -Force -ErrorAction SilentlyContinue
  Remove-Item $pidFile -Force
}
if ($Uninstall) { Write-Output 'AI council removed.'; return }

$node = (Get-Command node.exe).Source
foreach ($cli in 'codex.exe', 'agy.exe') {
  if (-not (Get-Command $cli -ErrorAction SilentlyContinue)) { throw "$cli is not on PATH" }
}
$script = Join-Path $dir 'ai-council.js'
$taskArgs = "--headless `"$node`" `"$script`" watch --dir `"$dir`""
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument $taskArgs -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 `
  -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Runs Astra (Codex) and Neon (Antigravity) jobs dropped into this folder by Claude threads.' | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 5
Get-Content (Join-Path $dir 'status.json')
