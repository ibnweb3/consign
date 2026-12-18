# Runs inside the Setup program: unpacks Consign for this user, adds the desktop and Start menu icons, and starts it.
$ErrorActionPreference = "Stop"
$dest = if ($env:CONSIGN_INSTALL_DIR) { $env:CONSIGN_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\Consign" }
if (Test-Path (Join-Path $dest "stop-consign.ps1")) { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dest "stop-consign.ps1"); Start-Sleep -Seconds 2 }
$null = New-Item -ItemType Directory -Force -Path $dest
$zip = Join-Path $PSScriptRoot "payload.zip"
& "$env:SystemRoot\System32\tar.exe" -xf $zip -C $dest
if ($LASTEXITCODE -ne 0) { Write-Host "Could not unpack Consign."; exit 1 }
# icon from the app's own logo
$ico = Join-Path $dest "consign.ico"
try {
  Add-Type -AssemblyName System.Drawing
  $png = [Drawing.Bitmap]::FromFile((Join-Path $dest "web\assets\favicon-32.png"))
  $icon = [Drawing.Icon]::FromHandle($png.GetHicon()); $fs = [IO.File]::Create($ico); $icon.Save($fs); $fs.Close(); $png.Dispose()
} catch { $ico = $null }
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath("Desktop"), (Join-Path ([Environment]::GetFolderPath("Programs")) ""))) {
  foreach ($item in @(@("Consign", "run-consign.ps1"), @("Stop Consign", "stop-consign.ps1"))) {
    if ($item[0] -eq "Stop Consign" -and $folder -eq [Environment]::GetFolderPath("Desktop")) { continue }
    $lnk = $shell.CreateShortcut((Join-Path $folder "$($item[0]).lnk"))
    $lnk.TargetPath = "powershell.exe"
    $lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $dest $item[1])`""
    $lnk.WorkingDirectory = $dest
    if ($ico) { $lnk.IconLocation = $ico }
    $lnk.Save()
  }
}
Start-Process powershell.exe -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $dest 'run-consign.ps1')`""
