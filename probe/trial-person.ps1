# What the person did: an early version from the code, then the installer from the web, then "teletraan app" on a drive.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$h = [Environment]::GetFolderPath("UserProfile")
$env:USERPROFILE = $h; $env:HOMEDRIVE = "C:"; $env:HOMEPATH = $h.Substring(2); $env:USERNAME = [Environment]::UserName
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"; $env:TEMP = $env:TMP = "$h\AppData\Local\Temp"
New-Item $env:TEMP, "$env:APPDATA\npm", C:\work\shots -ItemType Directory -Force | Out-Null
$env:TOOL = $args[0]; $env:GITHUB_SHA = $args[1]; Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
# Where Node's own installer has npm put its programs.
Get-ChildItem Env: | Where-Object Name -like "npm_config*" | ForEach-Object { "had $($_.Name)=$($_.Value)"; Remove-Item "Env:$($_.Name)" }
npm.cmd config set prefix "$env:APPDATA\npm"; $env:Path = "$env:APPDATA\npm;$env:Path"
"---- the early version"
Push-Location C:\early; npm.cmd install --no-audit --no-fund --loglevel=error | Out-Null; npm.cmd link --loglevel=error | Out-Null; Pop-Location
Get-ChildItem "$env:APPDATA\npm" -Filter "teletraan*" | ForEach-Object Name; npm.cmd prefix --global
"---- the installer of yesterday, from V:\, over it"
Set-Location V:\
powershell -NoProfile -Command "Set-ExecutionPolicy RemoteSigned -Scope CurrentUser; Import-Module PSReadLine; `$env:TELETRAAN_FROM = 'C:\work\old.tar.gz'; irm https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/82d0bfc0b7170b15ab8f46bf20c43914539b2b88/install.ps1 | iex; '---- teletraan app, as yesterday'; '' | teletraan app"
"---- the live line"
powershell -NoProfile -Command "Import-Module PSReadLine; irm https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.ps1 | iex; '---- which ones there are:'; Get-Command teletraan -All | ForEach-Object Source; teletraan help | Select-Object -First 2; '---- teletraan app'; teletraan app; 'exit code ' + `$LASTEXITCODE; Start-Sleep 6; Get-Process electron | Where-Object MainWindowTitle | ForEach-Object MainWindowTitle"
node C:\work\probe\same.mjs C:\work
"the sandbox: $(Get-ChildItem $h\.teletraan\containers -Recurse -Filter *.exe | ForEach-Object Name); the old code is still there: $(Test-Path C:\early\package.json)"
"what is on V:\ now: $((Get-ChildItem V:\ -Force | ForEach-Object Name) -join ', ')"
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
Set-Location C:\work
node --no-deprecation probe\trial.ts
