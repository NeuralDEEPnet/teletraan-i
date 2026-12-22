$h = [Environment]::GetFolderPath("UserProfile")
$env:USERPROFILE = $h; $env:HOMEDRIVE = "C:"; $env:HOMEPATH = $h.Substring(2); $env:USERNAME = [Environment]::UserName
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"; $env:TEMP = $env:TMP = "$h\AppData\Local\Temp"
New-Item $env:TEMP -ItemType Directory -Force | Out-Null
whoami; whoami /groups | findstr Label; whoami /priv | findstr Se
cmd /c mklink /D "$env:TEMP\link" C:\work
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content C:\work\windows-sandbox.ps1 -Raw | Invoke-Expression"
node --version
$env:TOOL = $args[0]
node C:\work\probe\stores.ts @($args | Select-Object -Skip 1)
