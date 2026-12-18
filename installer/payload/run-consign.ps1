# Starts Consign: the two Fiber nodes, then the app, then opens the browser. Safe to run again: anything already running is left alone.
param([int]$PortBase = $(if ($env:CONSIGN_PORT_BASE) { [int]$env:CONSIGN_PORT_BASE } else { 9247 }), [int]$AppPort = $(if ($env:CONSIGN_APP_PORT) { [int]$env:CONSIGN_APP_PORT } else { 5173 }))
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$data = if ($env:CONSIGN_HOME) { $env:CONSIGN_HOME } else { Join-Path $env:LOCALAPPDATA "Consign" }
$null = New-Item -ItemType Directory -Force -Path $data
$ports = @{
  dist = @{ rpc = $PortBase; p2p = $PortBase + 1; ws = $PortBase + 2 }
  till = @{ rpc = $PortBase + 10; p2p = $PortBase + 11; ws = $PortBase + 12 }
}
function Test-Port([int]$p) {
  try { $c = New-Object Net.Sockets.TcpClient; $r = $c.BeginConnect("127.0.0.1", $p, $null, $null); $ok = $r.AsyncWaitHandle.WaitOne(400) -and $c.Connected; $c.Close(); return $ok } catch { return $false }
}
function Initialize-Node([string]$name) {
  $dir = Join-Path $data $name
  $null = New-Item -ItemType Directory -Force -Path (Join-Path $dir "ckb")
  $keyFile = Join-Path $dir "ckb\key"
  $passFile = Join-Path $data "$name.pass"
  if (-not (Test-Path $passFile)) {
    $bytes = New-Object byte[] 18; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [IO.File]::WriteAllText($passFile, [Convert]::ToBase64String($bytes))
  }
  if (-not (Test-Path $keyFile)) {   # first run: make this node's own wallet key (fnn encrypts it with the password on start)
    $bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [IO.File]::WriteAllText($keyFile, (($bytes | ForEach-Object { $_.ToString("x2") }) -join ""))
  }
  $p = $ports[$name]
  $cfg = (Get-Content (Join-Path $root "fnn-config.template.yml") -Raw).Replace("__RPC__", $p.rpc).Replace("__P2P__", $p.p2p).Replace("__WS__", $p.ws)
  [IO.File]::WriteAllText((Join-Path $dir "config.yml"), $cfg)
  return $dir
}
foreach ($name in @("dist", "till")) {
  $dir = Initialize-Node $name
  if (Test-Port $ports[$name].rpc) { continue }
  $env:FIBER_SECRET_KEY_PASSWORD = (Get-Content (Join-Path $data "$name.pass") -Raw).Trim()
  Start-Process -FilePath (Join-Path $root "fnn\fnn.exe") -ArgumentList "-c", "config.yml", "-d", "." -WorkingDirectory $dir -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $dir "fnn.log") -RedirectStandardError (Join-Path $dir "fnn.err.log")
}
Remove-Item Env:FIBER_SECRET_KEY_PASSWORD -ErrorAction SilentlyContinue

if (-not (Test-Port $AppPort)) {
  $env:CONSIGN_MODE = "install"; $env:CONSIGN_DATA = Join-Path $data "app-data"; $env:PORT = "$AppPort"; $env:HOST = "0.0.0.0"
  $env:FIBER_RPC = "http://127.0.0.1:$($ports.dist.rpc)"; $env:DEMO_SHOP_RPC = "http://127.0.0.1:$($ports.till.rpc)"; $env:DIST_P2P_PORT = "$($ports.dist.p2p)"
  Start-Process -FilePath (Join-Path $root "node\node.exe") -ArgumentList "server.mjs" -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $data "server.log") -RedirectStandardError (Join-Path $data "server.err.log")
}
$state = $null
for ($i = 0; $i -lt 90 -and -not $state; $i++) {
  Start-Sleep -Seconds 1
  try { $state = Invoke-RestMethod "http://127.0.0.1:$AppPort/api/setup" -TimeoutSec 5 } catch { }
}
if (-not $state) { Write-Host "Consign did not start. See $data\server.err.log"; exit 1 }
$page = if ($state.has_account -and $state.channel.ready) { "index.html" } elseif ($state.has_account) { "index.html" } else { "setup.html" }
Start-Process "http://127.0.0.1:$AppPort/$page"
