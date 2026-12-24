param([string] $name = "person")
# Runs the trial as an ordinary person: without the rights of an admin, without Developer Mode, and with no scripts allowed.
$ErrorActionPreference = "Continue"
$key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
if (-not (Test-Path $key)) { New-Item $key | Out-Null }
Set-ItemProperty $key AllowDevelopmentWithoutDevLicense 0 -Type DWord
Copy-Item $PWD C:\work -Recurse
$secret = ConvertTo-SecureString ([guid]::NewGuid().ToString() + "aA1!") -AsPlainText -Force
New-LocalUser $name -Password $secret | Out-Null
Add-LocalGroupMember Users $name
icacls C:\work /grant "${name}:(OI)(CI)F" /T /Q | Out-Null
$who = New-Object PSCredential(".\$name", $secret)
Set-ExecutionPolicy Restricted -Scope LocalMachine -Force -ErrorAction SilentlyContinue
git config --system --unset-all core.longpaths; git config --system --unset-all safe.directory
$p = Start-Process powershell -Credential $who -LoadUserProfile -WorkingDirectory C:\work -PassThru -RedirectStandardOutput C:\work\out.txt -RedirectStandardError C:\work\err.txt -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\work\probe\as-person.ps1"
$p.WaitForExit(36 * 60000) | Out-Null
Get-Content C:\work\out.txt -Encoding UTF8; "---- errors"; Get-Content C:\work\err.txt | Select-Object -Last 40
