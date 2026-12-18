# Starts the Fiber nodes and the Consign server, then opens the app in the browser.
# Double-click Start-Consign.bat to run this. Passwords below are testnet-only demo values.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot      # FiberTelegram folder that holds the node folders
$app  = $PSScriptRoot

$nodes = @(
  @{ dir = "svc";        pass = "tgate-svc-pass" },
  @{ dir = "distb";      pass = "consign-distb-pass" },
  @{ dir = "shopnode";   pass = "consign-shop-pass" },
  @{ dir = "fundernode"; pass = "consign-funder-pass" }
)

foreach ($n in $nodes) {
  $dir = Join-Path $root $n.dir
  $exe = Join-Path $dir "fnn.exe"
  if (-not (Test-Path $exe)) { Write-Host "Missing $exe. Skipping $($n.dir)."; continue }
  $already = Get-CimInstance Win32_Process -Filter "Name='fnn.exe'" | Where-Object { $_.ExecutablePath -eq $exe }
  if ($already) { Write-Host "$($n.dir) is already running."; continue }
  $env:FIBER_SECRET_KEY_PASSWORD = $n.pass
  Start-Process -FilePath $exe -ArgumentList "-c","config.yml","-d","." -WorkingDirectory $dir -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $dir "fnn.log") -RedirectStandardError (Join-Path $dir "fnn.err.log")
  Write-Host "Started $($n.dir)."
}
Remove-Item Env:FIBER_SECRET_KEY_PASSWORD -ErrorAction SilentlyContinue

Write-Host "Waiting 15 seconds for the Fiber nodes..."
Start-Sleep -Seconds 15

Set-Location $app
if (-not (Test-Path (Join-Path $app "node_modules"))) { Write-Host "First run: installing packages..."; npm install --no-audit --no-fund }
Start-Process "http://127.0.0.1:5173/index.html"
node server.mjs
