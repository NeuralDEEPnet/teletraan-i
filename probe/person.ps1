param([string] $what, [string] $script = "as-person.ps1")
# Runs the trial as an ordinary person: without the rights of an admin, and without Developer Mode.
$ErrorActionPreference = "Stop"
$key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
"Developer Mode was: " + (Get-ItemProperty $key -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
if (-not (Test-Path $key)) { New-Item $key | Out-Null }
Set-ItemProperty $key AllowDevelopmentWithoutDevLicense 0 -Type DWord
Copy-Item $PWD C:\work -Recurse
$secret = ConvertTo-SecureString ([guid]::NewGuid().ToString() + "aA1!") -AsPlainText -Force
New-LocalUser person -Password $secret | Out-Null
Add-LocalGroupMember Users person
$who = New-Object PSCredential(".\person", $secret)
if ($script -ne "as-person.ps1") { Set-ExecutionPolicy Restricted -Scope LocalMachine -Force -ErrorAction SilentlyContinue; pwsh -NoProfile -Command "Set-ExecutionPolicy Restricted -Scope LocalMachine -Force" }
$started = Get-Date
Start-Process powershell -Credential $who -LoadUserProfile -WorkingDirectory C:\work -Wait -RedirectStandardOutput C:\work\out.txt -RedirectStandardError C:\work\err.txt -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\work\probe\$script $what"
"took $([int]((Get-Date) - $started).TotalSeconds) s"
Get-Content C:\work\out.txt; Get-Content C:\work\err.txt
