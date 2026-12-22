$h = [Environment]::GetFolderPath("UserProfile")
$env:USERPROFILE = $h; $env:HOMEDRIVE = "C:"; $env:HOMEPATH = $h.Substring(2); $env:USERNAME = [Environment]::UserName
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"; $env:TEMP = $env:TMP = "$h\AppData\Local\Temp"
New-Item $env:TEMP -ItemType Directory -Force | Out-Null
Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
"policy: $(powershell -NoProfile -Command Get-ExecutionPolicy), pwsh: $(pwsh -NoProfile -Command Get-ExecutionPolicy)"
$env:TOOL = $args[0]
if ($env:TOOL -eq "claude") { powershell -NoProfile -Command "Get-Content C:\work\windows-sandbox.ps1 -Raw | Invoke-Expression" }
node C:\work\probe\stores.ts policy
# As on a computer that only has the PowerShell of Windows itself.
$env:Path = ($env:Path -split ";" | Where-Object { $_ -notmatch "PowerShell\\7" }) -join ";"
node C:\work\probe\stores.ts policy
