# Projects on another drive: an ordinary one, and a Dev Drive, which Windows 11 offers to developers.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
@"
create vdisk file=C:\plain.vhdx maximum=4096 type=expandable
attach vdisk
create partition primary
assign letter=V
create vdisk file=C:\dev.vhdx maximum=61440 type=expandable
attach vdisk
create partition primary
assign letter=W
"@ | Set-Content disks.txt
diskpart /s disks.txt | Select-String "DiskPart (success|has)|rror"
Format-Volume -DriveLetter V -FileSystem NTFS -Force | Select-Object DriveLetter, FileSystem, Size | Format-List
Format-Volume -DriveLetter W -DevDrive -Force | Select-Object DriveLetter, FileSystem, Size | Format-List
fsutil devdrv query W:
foreach ($drive in "V", "W") { New-Item -ItemType Directory "${drive}:\code" | Out-Null }
foreach ($place in "", "V:\code", "W:\code") {
  foreach ($tool in "claude", "codex") {
    $env:TOOL = $tool; $env:REPO = $place; "---- $tool, the project is in '$place'"; node --no-deprecation probe\stores.ts project
  }
}
"filters now:"; fltmc instances | Select-String "V:|W:|Filter"
