param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\build-output'),
    [string]$BaselineManifest
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
. (Join-Path $PSScriptRoot 'source-integrity.ps1')
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\', '/')
$rootPrefix = $root + [IO.Path]::DirectorySeparatorChar

$outDir = [IO.Path]::GetFullPath($OutputDirectory).TrimEnd('\', '/')
$outPrefix = $outDir + [IO.Path]::DirectorySeparatorChar

if ($outDir.Equals($root, [System.StringComparison]::OrdinalIgnoreCase) -or
    $root.StartsWith($outPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Output directory cannot be the project root or an ancestor directory of the project root: $OutputDirectory"
}

$excludedDirectories = @('.git', 'node_modules', 'target', 'dist', 'dist-ssr', 'gen', 'release', 'release-preview', 'release-review', 'release-candidate', 'build-output', 'scratch', 'payload', '.idea', 'logs', '.cache', 'cache', '__pycache__', '.vite', 'coverage', '.tauri', '.aws', 'credentials', 'secrets')
$docsChatDir = [System.IO.Path]::GetFullPath((Join-Path $root 'docs/chat')).TrimEnd('\', '/')
$docsChatPrefix = $docsChatDir + [System.IO.Path]::DirectorySeparatorChar
function Get-SourceFiles([string]$Directory) {
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        $itemFull = [IO.Path]::GetFullPath($item.FullName).TrimEnd('\', '/')
        if ($itemFull.Equals($outDir, [System.StringComparison]::OrdinalIgnoreCase) -or
            $itemFull.StartsWith($outPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            continue
        }
        if ($itemFull.Equals($docsChatDir, [System.StringComparison]::OrdinalIgnoreCase) -or
            $itemFull.StartsWith($docsChatPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            continue
        }
        if ($item.PSIsContainer) {
            if ($item.Name -notin $excludedDirectories) { Get-SourceFiles $item.FullName }
            continue
        }
        # Local Codex handoff report; it is not corresponding source.
        if ($item.Name -match '^Oryvia_v.*_(Codex_.*|Phase.*)_Report.*\.md$|^FINAL_GITHUB_.*\.(md|txt|tsv)$') { continue }
        if ($item.Name -match '(?i)\.(zip|exe|msi|dll|pdb|sig|key|pem|pfx|p12|jks|lib|obj|o|a|so|dylib|bin|log|local|pyc|tsbuildinfo|tmp|bak)$|\.key\.pub$|^\.env|credentials|secrets') { continue }
        $item
    }
}
function Relative-Name($File) { $File.FullName.Substring($root.Length + 1).Replace('\', '/') }
$files = @(Get-SourceFiles $root | Sort-Object FullName)
if ($BaselineManifest) {
    $before = Get-Content -LiteralPath $BaselineManifest -Raw | ConvertFrom-Json
    $protected = @()
    $changed = @()
    foreach ($file in $files) {
        $name = Relative-Name $file
        $hash = Get-OryviaFileSha256 $file.FullName
        $old = $before.PSObject.Properties[$name]
        if (-not $old -or $old.Value -cne $hash) { $changed += $name }
        if ($name -match '^(src/|src-tauri/|public/|branding/|installer/assets/|installer-app/src/|installer-app/public/|installer-app/src-tauri/icons/)' -or
            $name -in @('LICENSE', 'NOTICE', 'installer-app/src-tauri/tauri.conf.json', 'installer/build/cleanup.ps1', 'installer/build/ownership.ps1', 'install_safety.rs')) {
            if (-not $old -or $old.Value -cne $hash) { throw "Protected source changed: $name" }
            $protected += @{ path = $name; sha256 = $hash }
        }
    }
    @{ baseline = [IO.Path]::GetFileName($BaselineManifest); changedBeforeGeneratedInventory = $changed; protectedIdentical = $protected } |
        ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $root 'migration/custom-uninstall-retry-review.json') -Encoding UTF8
}
$files = @(Get-SourceFiles $root | Sort-Object FullName)
Write-OryviaSourceManifest -Root $root -Files $files
# Re-enumerate so a newly created manifest is itself included in the archive.
$files = @(Get-SourceFiles $root | Sort-Object FullName)
$name = 'Oryvia-Custom-Uninstall-Retry-Fix-Audit'
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$out = Join-Path $outDir ($name + '.zip')
if (Test-Path -LiteralPath $out) { $out = Join-Path $outDir ($name + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffff') + '.zip') }
$verification = New-OryviaSourceArchive -Root $root -Files $files -Path $out
$expected = $verification.files
$zipHash = Get-OryviaFileSha256 $out
[IO.File]::WriteAllText($out + '.sha256', "$zipHash  $([IO.Path]::GetFileName($out))`n")
$report = @{
    package = [IO.Path]::GetFileName($out); sha256 = $zipHash; entries = $expected.Count
    entryHashesVerified = $expected.Count; manifestEntriesVerified = $verification.manifestEntries
    manifestPolicy = 'Exact source path/hash set except SOURCE_MANIFEST.sha256 itself; ordinal path order.'
    missing = 0; unexpected = 0; hashMismatches = 0
    excludedDirectories = $excludedDirectories; result = 'PASS'; files = $expected
    runtimeLimit = 'Source/fixture validation only; installed-app, Explorer, UAC and alternate-admin E2E pending.'
}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath ($out + '.verification.json') -Encoding UTF8
Write-Output "PASS: $out"
Write-Output "SHA256: $zipHash"
Write-Output "Verified $($expected.Count) ZIP entries and $($verification.manifestEntries) manifest entries."
