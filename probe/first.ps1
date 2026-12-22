# What the person did: an early version from the source, then the installer, then "teletraan app" in a plain folder.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
"Windows: $([Environment]::OSVersion.Version), PowerShell $($PSVersionTable.PSVersion), policy $(Get-ExecutionPolicy)"
"---- the kind of processor, in a window that a person types in, where PSReadLine is loaded"
powershell -NoProfile -Command "[Runtime.InteropServices.RuntimeInformation].Assembly.Location; 'before: [' + [Runtime.InteropServices.RuntimeInformation]::OSArchitecture + ']'"
powershell -NoProfile -Command "Import-Module PSReadLine; (Get-Module PSReadLine).Version.ToString(); [Runtime.InteropServices.RuntimeInformation].Assembly.Location; 'after: [' + [Runtime.InteropServices.RuntimeInformation]::OSArchitecture + ']'; try { [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() } catch { `"`$_`" }"
Get-Module PSReadLine -ListAvailable | ForEach-Object { "$($_.Version) $($_.ModuleBase)" }
"registry: " + (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment").PROCESSOR_ARCHITECTURE + ", variable: $env:PROCESSOR_ARCHITECTURE $env:PROCESSOR_ARCHITEW6432"
"---- the early version, set up as its README said"
git clone -q . C:\early; Push-Location C:\early; git checkout -q 7346426; npm.cmd install --no-audit --no-fund --loglevel=error | Out-Null; npm.cmd link --loglevel=error | Out-Null; Pop-Location
"npm puts programs in: $(npm.cmd prefix --global)"
Get-ChildItem (npm.cmd prefix --global) -Filter "teletraan*" | ForEach-Object FullName
"---- the installer"
git archive --format=tar.gz --prefix=teletraan-i/ --output=program.tar.gz HEAD
$env:TELETRAAN_FROM = "$PWD\program.tar.gz"
powershell -NoProfile -Command "Import-Module PSReadLine; Get-Content install.ps1 -Raw | Invoke-Expression; 'which ones there are:'; Get-Command teletraan -All | ForEach-Object Source; 'what help says:'; teletraan help | Select-Object -First 3"
