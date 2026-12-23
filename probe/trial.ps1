param([string] $tool)
# Two drives with a real file system, and an ordinary person: without the rights of an admin, and without Developer Mode.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
@"
create vdisk file=C:\plain.vhdx maximum=6000 type=expandable
attach vdisk
create partition primary size=3000
assign letter=V
create partition primary
assign letter=W
"@ | Set-Content disks.txt
diskpart /s disks.txt | Select-String "rror"
foreach ($d in "V", "W") { Format-Volume -DriveLetter $d -FileSystem NTFS -Force | Out-Null; New-Item -ItemType Directory "${d}:\shop" | Out-Null; [IO.File]::WriteAllText("${d}:\shop\a.txt", "old`r`n"); [IO.File]::WriteAllText("${d}:\.env", "KEY=1") }
node -e "const fs=require('fs'); for (const [d,n] of [['V:/photos',4000],['W:/photos',25000]]) for (let i=0;i<n;i++) { const f=d+'/'+(i%100); if (i<100) fs.mkdirSync(f,{recursive:true}); fs.writeFileSync(f+'/'+i+'.txt', String(i).repeat(300)); }"
icacls V:\
$name = "Zo$([char]0xEB) O'Brien"
$key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
if (-not (Test-Path $key)) { New-Item $key | Out-Null }
Set-ItemProperty $key AllowDevelopmentWithoutDevLicense 0 -Type DWord
git clone -q . C:\early; Push-Location C:\early; git checkout -q 7346426; Pop-Location
git archive --format=tar.gz --prefix=teletraan-i/ --output=old.tar.gz 82d0bfc0b7170b15ab8f46bf20c43914539b2b88
Copy-Item $PWD C:\work -Recurse
$secret = ConvertTo-SecureString ([guid]::NewGuid().ToString() + "aA1!") -AsPlainText -Force
New-LocalUser $name -Password $secret | Out-Null; Add-LocalGroupMember Users $name
icacls C:\early /grant "${name}:(OI)(CI)F" /T /Q | Out-Null
$who = New-Object PSCredential(".\$name", $secret)
Set-ExecutionPolicy Restricted -Scope LocalMachine -Force -ErrorAction SilentlyContinue
git config --system --unset-all core.longpaths; git config --system --unset-all safe.directory
Start-Process powershell -Credential $who -LoadUserProfile -WorkingDirectory C:\work -Wait -RedirectStandardOutput C:\work\out.txt -RedirectStandardError C:\work\err.txt -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\work\probe\trial-person.ps1 $tool $env:GITHUB_SHA"
Get-Content C:\work\out.txt -Encoding UTF8; Get-Content C:\work\err.txt
Copy-Item C:\work\shots shots -Recurse
