$ErrorActionPreference = 'Continue'
"PowerShell $($PSVersionTable.PSVersion)"
$top = Join-Path $env:RUNNER_TEMP "pipe-$($PSVersionTable.PSVersion.Major)"
New-Item -ItemType Directory $top | Out-Null
Set-Location $top
$utf8 = New-Object Text.UTF8Encoding $false
function Put($name, $text) { [IO.File]::WriteAllText((Join-Path (Get-Location) $name), $text, $utf8) }
git init -q -b main one 2>&1 | Out-Null
Set-Location one
git config user.name Test; git config user.email test@example.com; git config core.autocrlf false
Put 'page.txt' "first line`nGr$([char]0xFC)n`nlast`n"
git add -A; git commit -q -m start
$base = git rev-parse HEAD
git worktree add -q ../two 2>&1 | Out-Null
Put 'page.txt' "first line`nGr$([char]0xFC)n und sch$([char]0xF6)n`nlast`nZo$([char]0xEB)`n"
Put 'new.txt' "caf$([char]0xE9)`n"
Copy-Item (Get-Command git).Source ./small.bin -ErrorAction SilentlyContinue
git add -A; git commit -q -m next
$now = git rev-parse HEAD
Set-Location ../two
foreach ($way in 'pipe', 'file') {
  git checkout -q . ; git clean -fdq
  if ($way -eq 'pipe') { git diff --binary $base $now | git apply } else { git diff --binary --output=take.patch $base $now; git apply take.patch; Remove-Item take.patch }
  "== $way ended with $LASTEXITCODE"
  $same = foreach ($name in 'page.txt', 'new.txt', 'small.bin') { $a = if (Test-Path $name) { (Get-FileHash $name).Hash } else { 'missing' }; $b = (Get-FileHash "../one/$name").Hash; "$name $($a -eq $b)" }
  $same -join ', '
}
