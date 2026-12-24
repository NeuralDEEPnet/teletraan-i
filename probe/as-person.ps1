$h = [Environment]::GetFolderPath("UserProfile")
$env:USERPROFILE = $h; $env:HOMEDRIVE = "C:"; $env:HOMEPATH = $h.Substring(2); $env:USERNAME = [Environment]::UserName
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"; $env:TEMP = $env:TMP = "$h\AppData\Local\Temp"
New-Item $env:TEMP -ItemType Directory -Force | Out-Null
Remove-Item Env:PSExecutionPolicyPreference, Env:GITHUB_*, Env:RUNNER_* -ErrorAction SilentlyContinue
"I am $env:USERNAME on $([Environment]::OSVersion.Version), codex: $((Get-Command codex -ErrorAction SilentlyContinue).Source), claude: $((Get-Command claude -ErrorAction SilentlyContinue).Source)"
"== install from the public line"
powershell -NoProfile -Command "irm https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.ps1 | iex"
$env:Path += ";$env:APPDATA\npm"
"== update to the version under trial"
$env:TELETRAAN_FROM = "C:\work\program.tar.gz"
cmd /c teletraan update
Remove-Item Env:TELETRAAN_FROM
Set-Location C:\work
node probe\real.ts
