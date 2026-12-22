<#
.SYNOPSIS
  Uninstall account-usage-hud from a DSH profile.

.DESCRIPTION
  Removes only this plugin's junction and managed cordis.patch.yml block.
  Its folder on S: is kept for reinstall or inspection.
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

$patchPath = Join-Path $ProfileDir 'cordis.patch.yml'
if (Test-Path -LiteralPath $patchPath) {
  $patch = [IO.File]::ReadAllText($patchPath)
  $markerStart = "# >>> dsh-plugin:$pluginId"
  $markerEnd = "# <<< dsh-plugin:$pluginId"
  $markerPattern = '(?ms)^' + [regex]::Escape($markerStart) + '\r?\n.*?^' + [regex]::Escape($markerEnd) + '\r?\n?'
  if ($patch -match $markerPattern) {
    $updated = [regex]::Replace($patch, $markerPattern, '')
    if ($updated.Trim() -eq '') { $updated = "[]`n" } else { $updated = $updated.TrimEnd() + "`n" }
    [IO.File]::WriteAllText($patchPath, $updated, [Text.UTF8Encoding]::new($false))
    Write-Host "Removed account-usage-hud profile block from $patchPath"
  } else {
    Write-Warning "No managed account-usage-hud block found in $patchPath; a hand-written row may still exist."
  }
}

$target = Join-Path (Join-Path $ProfileDir 'node_modules') $package
if (Test-Path -LiteralPath $target) {
  $item = Get-Item -LiteralPath $target -Force
  $sourceFull = [IO.Path]::GetFullPath($source).TrimEnd('\')
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    $targetFull = [IO.Path]::GetFullPath([string]$item.Target).TrimEnd('\')
    if ($targetFull -eq $sourceFull) {
      [IO.Directory]::Delete($target)
      Write-Host "Removed junction $target"
    } else {
      throw "Junction points elsewhere, refusing to remove: $target -> $targetFull"
    }
  } else {
    throw "Refusing to delete a real directory: $target"
  }
}

Write-Host "Uninstalled. The account-usage-hud folder was left intact."
Write-Host "Refresh DeepSeek Harness, or restart it if the HUD is still visible."
