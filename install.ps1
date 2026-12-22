<#
.SYNOPSIS
  Install account-usage-hud into a DSH profile.

.DESCRIPTION
  Creates only the profile's package junction and this plugin's managed
  cordis.patch.yml block. All plugin code and dependencies stay in this folder
  on S:.
#>
param(
  [string]$ProfileDir = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop')
)

$ErrorActionPreference = 'Stop'
$source = $PSScriptRoot
$pluginId = 'account-usage-hud'
$manifestPath = Join-Path $source 'package.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { throw "Missing package.json: $manifestPath" }
$package = [string](Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json).name
if ([string]::IsNullOrWhiteSpace($package)) { throw "package.json has no name: $manifestPath" }
foreach ($required in 'lib\index.js', 'lib\client.js', 'lib\projection.js', 'node_modules\zod\package.json') {
  if (-not (Test-Path -LiteralPath (Join-Path $source $required))) {
    throw "Plugin payload is incomplete: missing $required under $source"
  }
}
if (-not (Test-Path -LiteralPath $ProfileDir)) { throw "DSH profile not found: $ProfileDir" }

$nodeModules = Join-Path $ProfileDir 'node_modules'
New-Item -ItemType Directory -Force -Path $nodeModules | Out-Null
$target = Join-Path $nodeModules $package
$sourceFull = [IO.Path]::GetFullPath($source).TrimEnd('\')
if (Test-Path -LiteralPath $target) {
  $item = Get-Item -LiteralPath $target -Force
  if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Refusing to replace a real directory: $target. Move it away manually, then rerun."
  }
  $targetFull = [IO.Path]::GetFullPath([string]$item.Target).TrimEnd('\')
  if ($targetFull -ne $sourceFull) {
    throw "Junction already points elsewhere: $target -> $targetFull"
  }
} else {
  New-Item -ItemType Junction -Path $target -Target $source | Out-Null
}
Write-Host "Junction: $target -> $source"

$patchPath = Join-Path $ProfileDir 'cordis.patch.yml'
$patch = if (Test-Path -LiteralPath $patchPath) { [IO.File]::ReadAllText($patchPath) } else { "[]`n" }
$markerStart = "# >>> dsh-plugin:$pluginId"
$markerEnd = "# <<< dsh-plugin:$pluginId"
$markerPattern = '(?ms)^' + [regex]::Escape($markerStart) + '\r?\n.*?^' + [regex]::Escape($markerEnd) + '\r?\n?'
$block = $markerStart + "`n- insert:`n    - id: $pluginId`n      name: `"$package`"`n      config: {}`n" + $markerEnd + "`n"

$trimmed = $patch.Trim()
if ($trimmed -eq '' -or $trimmed -eq '[]') {
  $patch = $block
} elseif ($patch -match $markerPattern) {
  $patch = [regex]::Replace($patch, $markerPattern, $block)
} else {
  $idRe = '(?m)^\s*-?\s*id:\s*[''"]?' + [regex]::Escape($pluginId) + '[''"]?\s*$'
  $nameRe = '(?m)^\s*name:\s*[''"]?' + [regex]::Escape($package) + '[''"]?\s*$'
  if ($patch -match $idRe) { throw "Profile already has a row with id '$pluginId' outside the managed block." }
  if ($patch -match $nameRe) { throw "Profile already has package '$package' outside the managed block." }
  $patch = $patch.TrimEnd() + "`n`n" + $block
}
[IO.File]::WriteAllText($patchPath, $patch, [Text.UTF8Encoding]::new($false))
Write-Host "Profile block: $markerStart ... $markerEnd in $patchPath"
Write-Host "Installed. Refresh the Harness page (Ctrl+R); if the new UI is still absent, restart DSH."
