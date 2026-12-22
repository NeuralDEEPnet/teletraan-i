# As on a computer that has its PowerShell 7 from Microsoft's Store.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
$latest = Invoke-RestMethod https://api.github.com/repos/PowerShell/PowerShell/releases/latest -Headers @{ Authorization = "Bearer $env:GH_TOKEN" }
$bundle = $latest.assets | Where-Object name -like "*.msixbundle" | Select-Object -First 1
"getting $($bundle.name)"
Invoke-WebRequest $bundle.browser_download_url -OutFile pwsh.msixbundle -UseBasicParsing
Add-AppxPackage pwsh.msixbundle
Get-AppxPackage Microsoft.PowerShell | ForEach-Object InstallLocation
$env:Path = (($env:Path -split ";" | Where-Object { $_ -notmatch "PowerShell\\7" }) -join ";") + ";$env:LOCALAPPDATA\Microsoft\WindowsApps"
Rename-Item "C:\Program Files\PowerShell" "PowerShell-away"  # Codex also looks there without the PATH.
"pwsh is at: $((Get-Command pwsh -All -ErrorAction SilentlyContinue | ForEach-Object Source) -join ', ')"
pwsh -NoProfile -Command '$PSHOME; $PSVersionTable.PSVersion.ToString()'
"the program itself, started directly:"; & "$((Get-AppxPackage Microsoft.PowerShell).InstallLocation)\pwsh.exe" -NoProfile -Command '1+1'
foreach ($tool in "codex") { $env:TOOL = $tool; "---- $tool"; node probe\stores.ts policy }
