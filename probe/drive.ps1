# A whole drive as the folder to work in.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
@"
create vdisk file=C:\plain.vhdx maximum=4096 type=expandable
attach vdisk
create partition primary
assign letter=V
"@ | Set-Content disks.txt
diskpart /s disks.txt | Select-String "DiskPart (success|has)|rror"
Format-Volume -DriveLetter V -FileSystem NTFS -Force | Out-Null
New-Item -ItemType Directory V:\shop | Out-Null; Set-Content V:\shop\a.txt "in the shop"; Set-Content V:\top.txt "at the top"
Get-ChildItem V:\ -Force | ForEach-Object Name
foreach ($tool in "claude", "codex") { $env:TOOL = $tool; "---- $tool"; node --no-deprecation probe\drive.ts }
