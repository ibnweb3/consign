# Builds dist\Consign-Setup.exe: a self-extracting installer (Windows IExpress) that holds the app, a Node runtime and the Fiber node program.
param([switch]$Reuse)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot; $app = Split-Path $here -Parent; $fiber = Split-Path $app -Parent
$build = Join-Path $here "build"; $stage = Join-Path $build "stage"; $pack = Join-Path $build "pack"; $dist = Join-Path $here "dist"
if (-not $Reuse) { Remove-Item $build -Recurse -Force -ErrorAction SilentlyContinue }
$null = New-Item -ItemType Directory -Force -Path $stage, $pack, $dist
if (-not $Reuse) {
foreach ($f in "server.mjs", "ledger.mjs", "fiber.mjs", "anchor.mjs", "telegram.mjs", "package.json", "package-lock.json", "vite.config.js") { Copy-Item (Join-Path $app $f) $stage }
robocopy (Join-Path $app "web") (Join-Path $stage "web") /E /XD .blk /NFL /NDL /NJH /NJS /NP | Out-Null
robocopy (Join-Path $app "node_modules") (Join-Path $stage "node_modules") /E /XD .vite .cache /NFL /NDL /NJH /NJS /NP | Out-Null
$null = New-Item -ItemType Directory -Force -Path (Join-Path $stage "node"), (Join-Path $stage "fnn")
Copy-Item (Get-Command node).Source (Join-Path $stage "node\node.exe")
Copy-Item (Join-Path $fiber "svc\fnn.exe") (Join-Path $stage "fnn\fnn.exe")
$cfg = Get-Content (Join-Path $fiber "svc\config.yml") -Raw
$cfg = $cfg -replace '(?m)^\s*biscuit_public_key:.*\r?\n', ''
$cfg = $cfg.Replace('"/ip4/127.0.0.1/tcp/8248"', '"/ip4/127.0.0.1/tcp/__P2P__"').Replace('"/ip4/127.0.0.1/tcp/8249/ws"', '"/ip4/127.0.0.1/tcp/__WS__/ws"').Replace('"127.0.0.1:8247"', '"127.0.0.1:__RPC__"')
foreach ($t in "__P2P__", "__WS__", "__RPC__") { if (-not $cfg.Contains($t)) { throw "config template is missing $t" } }
[IO.File]::WriteAllText((Join-Path $stage "fnn-config.template.yml"), $cfg)
Copy-Item (Join-Path $here "payload\*") $stage
Copy-Item (Join-Path $here "uninstall.cmd") $stage -ErrorAction SilentlyContinue
}
for ($try = 1; $try -le 3; $try++) { Remove-Item (Join-Path $pack "payload.zip") -ErrorAction SilentlyContinue; & "$env:SystemRoot\System32\tar.exe" -a -cf (Join-Path $pack "payload.zip") -C $stage .; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep -Seconds 3 }
if ($LASTEXITCODE -ne 0) { throw "tar failed" }
Copy-Item (Join-Path $here "install.cmd"), (Join-Path $here "install.ps1") $pack
$exe = Join-Path $dist "Consign-Setup.exe"
Remove-Item $exe -ErrorAction SilentlyContinue
$sed = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=0
UseLongFileName=1
InsertPrompt=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=Consign is installed. Open it from the Consign icon on your desktop.
TargetName=$exe
FriendlyName=Consign Setup
AppLaunched=cmd /c .\install.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
FILE0="install.cmd"
FILE1="install.ps1"
FILE2="payload.zip"
[SourceFiles]
SourceFiles0=$pack\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
"@
$sedPath = Join-Path $build "consign.sed"
[IO.File]::WriteAllText($sedPath, $sed, [Text.Encoding]::ASCII)
& iexpress.exe /N /Q $sedPath
$deadline = (Get-Date).AddMinutes(8)
while (-not (Test-Path $exe) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
Start-Sleep -Seconds 5
if (-not (Test-Path $exe)) { throw "IExpress did not produce the installer" }
"{0:N0} MB  {1}" -f ((Get-Item $exe).Length / 1MB), $exe
