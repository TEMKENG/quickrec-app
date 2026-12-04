$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$configPath = Join-Path $root 'src-tauri\tauri.conf.json'
$config = Get-Content $configPath -Raw | ConvertFrom-Json
$version = $config.version

Push-Location $root
try {
  & npx tauri build --bundles nsis
  if ($LASTEXITCODE -ne 0) { throw "Tauri build failed with exit code $LASTEXITCODE." }
} finally {
  Pop-Location
}

$name = "$($config.productName)_${version}_x64-setup.exe"
$source = Join-Path $root "src-tauri\target\release\bundle\nsis\$name"
$destinationDirectory = Join-Path $root 'installer'
$destination = Join-Path $destinationDirectory $name
if (-not (Test-Path $source)) { throw "Expected installer was not produced: $source" }

New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
Copy-Item -LiteralPath $source -Destination $destination -Force
Write-Host "Installer ready: $destination"
