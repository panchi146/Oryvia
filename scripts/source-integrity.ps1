# Source-only integrity helpers, compatible with Windows PowerShell 5.1 / 7+.
# Dot-sourcing this file defines functions only; it never builds or reads signing credentials.
function Get-OryviaFileSha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $sha.Dispose() }
}

function Get-OryviaSourceHashes([string]$Root, [object[]]$Files) {
    $prefix = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $hashes = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    foreach ($file in $Files) {
        $full = [IO.Path]::GetFullPath($file.FullName)
        if (-not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "File outside source root: $full" }
        $name = $full.Substring($prefix.Length).Replace('\', '/')
        if ($name -match '^[/\\]|^[A-Za-z]:|(^|/)\.\.(/|$)' -or $name -match '(?i)(?:^|/)(?:\.env|credentials|secrets)(?:[./]|$)') { throw "Forbidden source path: $name" }
        if ($hashes.ContainsKey($name)) { throw "Duplicate source path: $name" }
        if ($file.Extension -in @('.rs','.ts','.tsx','.json','.ps1','.md','.yml','.yaml','.toml','.html','.css','.mjs')) {
            if ([IO.File]::ReadAllText($full) -match '-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----') { throw "Private key material rejected: $name" }
        }
        $hashes.Add($name, (Get-OryviaFileSha256 $full))
    }
    return ,$hashes
}

function ConvertFrom-OryviaSourceManifest([string]$Text) {
    $entries = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $lines = $Text -split '\r?\n'
    for ($i = 0; $i -lt $lines.Length; $i++) {
        $line = $lines[$i]
        if ($i -eq $lines.Length - 1 -and $line -eq '') { continue }
        if ($line -cnotmatch '^([0-9a-f]{64})  (.+)$') { throw "Malformed source manifest line $($i + 1)" }
        $hash = $Matches[1]; $name = $Matches[2]
        if ($name -eq 'SOURCE_MANIFEST.sha256' -or $name -match '\\|^/|^[A-Za-z]:|(^|/)\.\.?(/|$)' -or $entries.ContainsKey($name)) { throw "Invalid or duplicate manifest path: $name" }
        $entries.Add($name, $hash)
    }
    return ,$entries
}

function Assert-OryviaManifestEntries($Entries, $Expected) {
    $problems = [Collections.Generic.List[string]]::new()
    foreach ($name in $Expected.Keys) {
        if ($name -eq 'SOURCE_MANIFEST.sha256') { continue }
        if (-not $Entries.ContainsKey($name)) { $problems.Add("Missing manifest path: $name") }
        elseif ($Entries[$name] -cne $Expected[$name]) { $problems.Add("Manifest hash mismatch: $name") }
    }
    foreach ($name in $Entries.Keys) {
        if (-not $Expected.ContainsKey($name)) { $problems.Add("Unexpected manifest path: $name") }
    }
    if ($problems.Count) { throw ('Source manifest invalid: ' + ($problems -join '; ')) }
}

function Assert-OryviaSourceManifest([string]$Root, $Expected) {
    $manifest = Join-Path $Root 'SOURCE_MANIFEST.sha256'
    if (-not (Test-Path -LiteralPath $manifest -PathType Leaf) -or -not $Expected.ContainsKey('SOURCE_MANIFEST.sha256')) { throw 'Missing SOURCE_MANIFEST.sha256; regenerate with package-source-audit.ps1' }
    $entries = ConvertFrom-OryviaSourceManifest ([IO.File]::ReadAllText($manifest))
    Assert-OryviaManifestEntries $entries $Expected
}

function Write-OryviaSourceManifest([string]$Root, [object[]]$Files) {
    $hashes = Get-OryviaSourceHashes $Root $Files
    [string[]]$names = @($hashes.Keys | Where-Object { $_ -cne 'SOURCE_MANIFEST.sha256' })
    [Array]::Sort($names, [StringComparer]::Ordinal)
    [string[]]$lines = @($names | ForEach-Object { "$($hashes[$_])  $_" })
    [IO.File]::WriteAllLines((Join-Path $Root 'SOURCE_MANIFEST.sha256'), $lines, [Text.UTF8Encoding]::new($false))
}

function Test-OryviaSourceArchive([string]$Path, $Expected) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        if ($zip.Entries.Count -ne $Expected.Count) { throw 'ZIP entry count mismatch' }
        $actual = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
        $manifestText = $null
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            if ($actual.ContainsKey($name) -or -not $Expected.ContainsKey($name)) { throw "Duplicate or unexpected ZIP entry: $name" }
            $stream = $entry.Open(); $sha = [Security.Cryptography.SHA256]::Create()
            try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
            finally { $stream.Dispose(); $sha.Dispose() }
            if ($hash -cne $Expected[$name]) { throw "ZIP content mismatch: $name" }
            $actual.Add($name, $hash)
            if ($name -ceq 'SOURCE_MANIFEST.sha256') {
                $reader = [IO.StreamReader]::new($entry.Open())
                try { $manifestText = $reader.ReadToEnd() } finally { $reader.Dispose() }
            }
        }
        if ($null -eq $manifestText) { throw 'ZIP missing SOURCE_MANIFEST.sha256' }
        $entries = ConvertFrom-OryviaSourceManifest $manifestText
        Assert-OryviaManifestEntries $entries $actual
        return @{ entries = $actual.Count; manifestEntries = $entries.Count; missing = 0; unexpected = 0; hashMismatches = 0 }
    } finally { $zip.Dispose() }
}

function New-OryviaSourceArchive([string]$Root, [object[]]$Files, [string]$Path) {
    $expected = Get-OryviaSourceHashes $Root $Files
    # Fail closed before creating the ZIP: every path/hash must match the on-disk manifest.
    Assert-OryviaSourceManifest $Root $expected
    $prefix = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew)
    $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $Files) {
            $name = $file.FullName.Substring($prefix.Length).Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, $name)
        }
    } finally { $zip.Dispose(); $stream.Dispose() }
    $verification = Test-OryviaSourceArchive $Path $expected
    return @{ files = $expected; entries = $verification.entries; manifestEntries = $verification.manifestEntries; missing = 0; unexpected = 0; hashMismatches = 0 }
}
