param([string] $what, [string] $script = "as-person.ps1", [string] $name = "person")
# Runs the trial as an ordinary person: without the rights of an admin, and without Developer Mode.
$ErrorActionPreference = "Continue"
# A name that Windows allows: with a space, a special letter and an apostrophe.
if ($name -eq "special") { $name = "Zo$([char]0xEB) O'Brien" }
$key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
"Developer Mode was: " + (Get-ItemProperty $key -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
if (-not (Test-Path $key)) { New-Item $key | Out-Null }
Set-ItemProperty $key AllowDevelopmentWithoutDevLicense 0 -Type DWord
Copy-Item $PWD C:\work -Recurse
$secret = ConvertTo-SecureString ([guid]::NewGuid().ToString() + "aA1!") -AsPlainText -Force
New-LocalUser $name -Password $secret | Out-Null
Add-LocalGroupMember Users $name
$who = New-Object PSCredential(".\$name", $secret)
if ($script -ne "as-person.ps1") { Set-ExecutionPolicy Restricted -Scope LocalMachine -Force -ErrorAction SilentlyContinue; pwsh -NoProfile -Command "Set-ExecutionPolicy Restricted -Scope LocalMachine -Force" }
"Git's own settings here: " + ((git config --system --list | Select-String "longpaths|safe|symlinks|autocrlf") -join ", ")
git config --system --unset-all core.longpaths; git config --system --unset-all safe.directory
Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem LongPathsEnabled 0 -Type DWord
$started = Get-Date
Start-Process powershell -Credential $who -LoadUserProfile -WorkingDirectory C:\work -Wait -RedirectStandardOutput C:\work\out.txt -RedirectStandardError C:\work\err.txt -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\work\probe\$script $what"
"took $([int]((Get-Date) - $started).TotalSeconds) s"
Get-Content C:\work\out.txt; Get-Content C:\work\err.txt
