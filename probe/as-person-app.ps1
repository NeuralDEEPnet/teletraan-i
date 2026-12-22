# Installs Teletraan I as an ordinary person does, and lets agents work in the app.
$h = [Environment]::GetFolderPath("UserProfile")
$env:USERPROFILE = $h; $env:HOMEDRIVE = "C:"; $env:HOMEPATH = $h.Substring(2); $env:USERNAME = [Environment]::UserName
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"; $env:TEMP = $env:TMP = "$h\AppData\Local\Temp"
New-Item $env:TEMP -ItemType Directory -Force | Out-Null
$env:TOOL = $args[0]; $env:LONG = "1"; $env:TELETRAAN_FROM = "C:\work\program.tar.gz"
# Windows itself lets nobody run scripts, unless they change that.
Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
"policy: $(powershell -NoProfile -Command Get-ExecutionPolicy), pwsh: $(pwsh -NoProfile -Command Get-ExecutionPolicy)"
Set-Location C:\work
powershell -NoProfile -Command "Get-Content install.ps1 -Raw | Invoke-Expression"
$env:Path += ";$env:APPDATA\npm"
cmd /c teletraan help | Select-Object -First 4
Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Filter "Teletraan*" | ForEach-Object Name
node probe\atwork.ts
