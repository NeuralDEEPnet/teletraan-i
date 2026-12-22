# Installs Teletraan I, or brings it up to date:
#   irm https://raw.githubusercontent.com/NeuralDEEPnet/teletraan-i/main/install.ps1 | iex
# Everything goes into .teletraan\program in your home folder, and one small file goes on your PATH.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "Teletraan I needs Git. Get it from https://git-scm.com" }
  if (-not (Get-Command node -ErrorAction SilentlyContinue) -or [version](node -p process.versions.node) -lt [version]"22.18") { throw "Teletraan I needs Node 22.18 or later. Get it from https://nodejs.org" }

  $program = Join-Path $HOME ".teletraan\program"
  $new = "$program.new"
  if (Test-Path $new) { Remove-Item $new -Recurse -Force }
  New-Item $new -ItemType Directory -Force | Out-Null
  try {
    Write-Host "Getting Teletraan I ..."
    $file = Join-Path $new "program.tar.gz"
    if ($env:TELETRAAN_FROM) { Copy-Item $env:TELETRAAN_FROM $file }
    else { Invoke-WebRequest "https://github.com/NeuralDEEPnet/teletraan-i/archive/refs/heads/main.tar.gz" -OutFile $file -UseBasicParsing }
    tar.exe -xzf $file -C $new --strip-components 1
    if ($LASTEXITCODE -ne 0) { throw "The download could not be unpacked." }
    Remove-Item $file
    # Leaves out a second Claude Code of 300 MB, because agents run on your own.
    Push-Location $new
    try { npm.cmd ci --omit=dev --omit=optional --no-audit --no-fund --loglevel=error } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw "npm could not get what Teletraan I is built on." }
    if (Test-Path "$program.old") { Remove-Item "$program.old" -Recurse -Force }
    if (Test-Path $program) {
      try { Rename-Item $program "program.old" } catch { throw "Teletraan I is still open. Close it, and then try again." }
      Remove-Item "$program.old" -Recurse -Force
    }
    Rename-Item $new "program"
  }
  finally { if (Test-Path $new) { Remove-Item $new -Recurse -Force } }

  # npm's own folder is on the PATH already when Node's installer put it there.
  $place = Join-Path $env:APPDATA "npm"
  New-Item $place -ItemType Directory -Force | Out-Null
  Set-Content (Join-Path $place "teletraan.cmd") '@node "%USERPROFILE%\.teletraan\program\src\cli.ts" %*' -Encoding ascii
  if (($env:Path -split ";") -notcontains $place) {
    [Environment]::SetEnvironmentVariable("Path", "$([Environment]::GetEnvironmentVariable('Path', 'User'));$place", "User")
    $env:Path += ";$place"
  }

  try { Get-Content (Join-Path $program "windows-sandbox.ps1") -Raw | Invoke-Expression }
  catch { Write-Host "The sandbox for Claude Code could not be set up, so its agents will ask before every command. $_ To try that again, type: teletraan update" }

  Write-Host "Getting the app ready. The first time, it downloads Electron, about 120 MB ..."
  $opens = node (Join-Path $program "src\app\add-to-apps.ts") | Select-Object -Last 1
  if ($LASTEXITCODE -ne 0) { $opens = "The app is not ready yet. To try that again, type: teletraan update" }

  Write-Host "`nTeletraan I is installed. $opens"
  Write-Host "In a terminal, go to the project you want to work on, and type one of these:"
  Write-Host "  teletraan app    opens a window"
  Write-Host "  teletraan        stays in the terminal"
}
