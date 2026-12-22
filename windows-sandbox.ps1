# Gets a program by Microsoft that runs a command in a container of Windows 11. Claude Code has no sandbox of its own on
# Windows, so Teletraan I puts its commands into these containers. install.ps1 runs this.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  $version = "1.3.0"
  $hash = "13C2502967F70F913CDA5BEB345E94882C91E4D0E32BB8D73A8920EF365658698384B4C7649D4AEBB5EBED72A0A5F5A298A127F365090CF3C7A9C6B6596CD0D9"

  # Windows 10 and the first versions of Windows 11 have no such containers.
  if ([Environment]::OSVersion.Version.Build -lt 26100) { return }
  $place = Join-Path $HOME ".teletraan\containers\$version"
  if (Test-Path (Join-Path $place "wxc-exec.exe")) { return }

  Write-Host "Getting a sandbox for Claude Code, made by Microsoft, about 43 MB ..."
  $new = "$place.new"
  if (Test-Path $new) { Remove-Item $new -Recurse -Force }
  New-Item $new -ItemType Directory -Force | Out-Null
  try {
    # Only the program itself, and not all that it could be used with from Node.
    npm.cmd pack "@microsoft/mxc-sdk@$version" --pack-destination $new --loglevel=error | Out-Null
    $file = Get-ChildItem $new -Filter *.tgz | Select-Object -First 1 -ExpandProperty FullName
    if (-not $file) { throw "npm could not get it." }
    if ((Get-FileHash $file -Algorithm SHA512).Hash -ne $hash) { throw "The download is not what Microsoft published." }
    # Not from .NET: in a terminal, PSReadLine brings a class of the same name, which says nothing.
    $kind = @{ AMD64 = "x64"; ARM64 = "arm64" }[(Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment").PROCESSOR_ARCHITECTURE]
    if (-not $kind) { throw "Microsoft has none for this kind of processor." }
    tar.exe -xzf $file -C $new --strip-components 1 "package/LICENSE.md" "package/bin/$kind/wxc-exec.exe"
    if ($LASTEXITCODE -ne 0) { throw "The download could not be unpacked." }
    New-Item $place -ItemType Directory -Force | Out-Null
    Move-Item (Join-Path $new "LICENSE.md") $place -Force
    Move-Item (Join-Path $new "bin\$kind\wxc-exec.exe") $place -Force
  }
  finally { Remove-Item $new -Recurse -Force }
}
