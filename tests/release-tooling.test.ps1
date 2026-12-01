param([ValidateSet('Packaging', 'DryRun', 'Manifest')][string]$Mode)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$temp = Join-Path ([IO.Path]::GetTempPath()) ('oryvia-release-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null

function Assert-True($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
function Write-Fixture([string]$Relative, [string]$Text) {
    $file = Join-Path $temp $Relative
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    [IO.File]::WriteAllText($file, $Text, [Text.UTF8Encoding]::new($false))
}
function Snapshot-Fixture {
    $entries = Get-ChildItem -LiteralPath $temp -Recurse -Force | Sort-Object FullName | ForEach-Object {
        $name = $_.FullName.Substring($temp.Length)
        if ($_.PSIsContainer) { "D:$name" } else { @("F:$name", [Convert]::ToBase64String([IO.File]::ReadAllBytes($_.FullName))) -join ':' }
    }
    $entries -join "`n"
}
try {
    if ($Mode -eq 'Packaging') {
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $required = @('src/app.tsx', 'src-tauri/src/main.rs', 'installer-app/src/main.tsx', 'installer-app/src-tauri/src/payload.rs', 'tests/test.mjs', 'docs/guide.md', 'scripts/tool.ps1', 'LICENSE', 'NOTICE', 'installer/build/installer.nsh', 'public/updater.pub', '.gitattributes')
        $excluded = @('scratch/publish.ps1', 'installer-app/scratch/old.ps1', 'docs/chat/private.md', 'Oryvia_v1.0.2_Codex_Fix_Report.md', '.git/config', 'node_modules/pkg/index.js', 'src-tauri/target/debug/app.exe', 'dist/index.html', 'dist-ssr/index.js', 'src-tauri/gen/schema.json', 'release/build.txt', 'release-preview/old.txt', 'release-review/old.txt', 'release-candidate/old.txt', 'build-output/old.txt', 'payload/file.txt', 'logs/debug.txt', '.idea/config.xml', '.env', '.env.local', 'updater.key', 'test.sig', 'setup.exe', 'cache/data.txt', '.cache/data.txt', '__pycache__/data.pyc', '.vite/data.json', 'coverage/data.json', 'native.dll', 'native.obj', 'temp.tsbuildinfo', 'installer-app/src-tauri/payload.zip', '.tauri/config.json', '.aws/config', 'credentials/account.json', 'secrets/access.txt', 'private.jks', 'FINAL_GITHUB_READY_REPORT.md', 'FINAL_GITHUB_READY_STAGE_PATHS.txt', 'Oryvia_v1.0.3_Phase4_Report.md')
        foreach ($name in ($required + $excluded)) { Write-Fixture $name 'fixture-only' }
        $root = $temp
        $rootPath = $temp
        $outDir = Join-Path $temp 'fixture-output'
        $outFullPath = $outDir
        $outPrefix = $outDir + [IO.Path]::DirectorySeparatorChar
        $docsChatDir = Join-Path $temp 'docs/chat'
        $docsChatFullPath = $docsChatDir
        $docsChatPrefix = $docsChatDir + [IO.Path]::DirectorySeparatorChar
        $rootPrefix = $temp + [IO.Path]::DirectorySeparatorChar
        foreach ($script in @('release.ps1', 'package-source-audit.ps1')) {
            $tokens = $null; $errors = $null
            $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $project "scripts/$script"), [ref]$tokens, [ref]$errors)
            Assert-True ($errors.Count -eq 0) "$script must parse"
            # Execute only the actual production exclusion assignment and enumerator,
            # never the release build/signing body or the audit's manifest writes.
            $assignment = $ast.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -match '^\$excluded(Dirs|Directories)$' }, $true)
            $function = $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-SourceFiles' }, $true)
            Assert-True ($assignment.Count -eq 1 -and $function.Count -eq 1) 'Unique production enumerator required'
            Invoke-Expression $assignment[0].Extent.Text
            Invoke-Expression $function[0].Extent.Text
            $files = @(Get-SourceFiles $temp)
            $names = @($files | ForEach-Object { $_.FullName.Substring($rootPrefix.Length).Replace('\', '/') })
            foreach ($name in $required) { Assert-True ($names -contains $name) "$script missing $name" }
            foreach ($name in $excluded) { Assert-True ($names -notcontains $name) "$script included $name" }
            $zipPath = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.zip')
            $stream = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
            $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
            try {
                foreach ($file in $files) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, $file.FullName.Substring($rootPrefix.Length).Replace('\', '/')) }
            } finally { $zip.Dispose(); $stream.Dispose() }
            $zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
            try {
                Assert-True ($zip.Entries.Count -eq $required.Count) "$script archive count"
                foreach ($entry in $zip.Entries) {
                    Assert-True ($required -contains $entry.FullName) "$script unexpected ZIP entry"
                    $reader = [IO.StreamReader]::new($entry.Open())
                    try { Assert-True ($reader.ReadToEnd() -eq 'fixture-only') 'ZIP bytes must match' } finally { $reader.Dispose() }
                }
            } finally { $zip.Dispose(); [IO.File]::Delete($zipPath) }
        }
        Write-Output "PASS: both production enumerators; $($required.Count) retained and $($excluded.Count) excluded paths each; ZIP entries verified"
    } elseif ($Mode -eq 'DryRun') {
        foreach ($name in @('package.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'installer-app/package.json', 'installer-app/src-tauri/tauri.conf.json', 'installer-app/src-tauri/Cargo.toml', 'scripts/release.ps1')) {
            Write-Fixture $name ([IO.File]::ReadAllText((Join-Path $project $name)))
        }
        Write-Fixture 'installer-app/src-tauri/payload.zip' 'existing fixture payload - preserve'
        $script = Join-Path $temp 'scripts/release.ps1'
        # Fail closed if the copied script crosses into any side-effectful path.
        function Read-Host { throw 'Unexpected password prompt' }
        function bun { throw 'Unexpected Bun invocation' }
        function cargo { throw 'Unexpected Cargo invocation' }
        function node { throw 'Unexpected Node invocation' }
        function git { throw 'Unexpected Git invocation' }
        function Invoke-WebRequest { throw 'Unexpected network call' }
        function Invoke-RestMethod { throw 'Unexpected network call' }
        function New-Item { throw 'Unexpected artifact directory' }
        function Remove-Item { throw 'Unexpected deletion' }
        function Compress-Archive { throw 'Unexpected archive build' }
        $before = Snapshot-Fixture
        $location = (Get-Location).Path
        # Test only synthetic signing variables, never read real credentials.
        foreach ($state in @('absent', 'synthetic')) {
            foreach ($name in @('TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD')) {
                $value = if ($state -eq 'synthetic') { 'fixture-sentinel' } else { $null }
                [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            }
            $environmentBefore = @(@('TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD') | ForEach-Object { [Environment]::GetEnvironmentVariable($_, 'Process') }) -join "`n"
            & $script -DryRun -PrivateKeyPath (Join-Path $temp 'nonexistent.key') -OutputDirectory 'dry-run-output'
            $plan = (& $script -DryRun -PrivateKeyPath (Join-Path $temp 'nonexistent.key') 6>&1 | Out-String -Width 4096)
            Assert-True ($plan -match 'release-candidate[\\/]1\.0\.2-') 'Default plan must target one production candidate'
            $environmentAfter = @(@('TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD') | ForEach-Object { [Environment]::GetEnvironmentVariable($_, 'Process') }) -join "`n"
            Assert-True ($environmentBefore -ceq $environmentAfter) 'DryRun changed environment'
            Assert-True ((Snapshot-Fixture) -ceq $before) 'DryRun wrote files or directories'
            Assert-True ((Get-Location).Path -eq $location) 'DryRun changed caller location'
        }
        $invalidCases = @(
            @{ Repository = 'kua8/Nectar' },
            @{ Version = 'invalid' },
            @{ Version = '9.9.9' },
            @{ OutputDirectory = $temp },
            @{ OutputDirectory = (Split-Path $temp -Parent) },
            @{ OutputDirectory = (Join-Path $temp 'scripts') }
        )
        foreach ($parameters in $invalidCases) {
            $rejected = $false
            try { & $script -DryRun @parameters } catch { $rejected = $true }
            Assert-True $rejected 'Invalid preflight must fail'
        }
        $configPath = Join-Path $temp 'src-tauri/tauri.conf.json'
        $config = [IO.File]::ReadAllText($configPath)
        try {
            $invalidConfig = $config | ConvertFrom-Json
            $invalidConfig.plugins.updater.pubkey = ''
            [IO.File]::WriteAllText($configPath, ($invalidConfig | ConvertTo-Json -Depth 30))
            $rejected = $false
            try { & $script -DryRun } catch { $rejected = $true }
            Assert-True $rejected 'Missing updater public key must fail preflight'
        } finally { [IO.File]::WriteAllText($configPath, $config, [Text.UTF8Encoding]::new($false)) }
        Assert-True ((Snapshot-Fixture) -ceq $before) 'Invalid preflight wrote artifacts'
        Write-Output 'PASS: 4 dry runs + 7 invalid preflights; no prompt/build/network/files/payload/environment/location changes'
    } else {
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        . (Join-Path $project 'scripts/source-integrity.ps1')
        Write-Fixture 'src/app.ts' 'original source'
        $rootPath = $temp
        $manifestPath = Join-Path $temp 'SOURCE_MANIFEST.sha256'
        $sourcePath = Join-Path $temp 'src/app.ts'
        # Read the actual command wired into the release source-packaging branch.
        $tokens = $null; $errors = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $project 'scripts/release.ps1'), [ref]$tokens, [ref]$errors)
        $command = $ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'New-OryviaSourceArchive' }, $true)
        Assert-True ($command.Count -eq 1) 'Release must use the verified source archive helper'
        function Invoke-FixtureRelease {
            $sourceFiles = @(Get-ChildItem -LiteralPath (Join-Path $temp 'src') -File -Recurse)
            if (Test-Path -LiteralPath $manifestPath) { $sourceFiles += Get-Item -LiteralPath $manifestPath }
            $sourceZipPath = Join-Path $temp ([guid]::NewGuid().ToString('N') + '.zip')
            $script:lastAttempt = $sourceZipPath
            Invoke-Expression $command[0].Extent.Text
        }
        function Assert-Rejected([string]$Pattern) {
            $caught = ''
            try { Invoke-FixtureRelease | Out-Null } catch { $caught = $_.Exception.Message }
            Assert-True ($caught -match $Pattern) "Expected $Pattern; got $caught"
            Assert-True (-not (Test-Path -LiteralPath $script:lastAttempt)) 'Invalid manifest must fail before ZIP creation'
        }
        Assert-Rejected 'Missing SOURCE_MANIFEST'
        Write-OryviaSourceManifest $temp @(Get-Item -LiteralPath $sourcePath)
        $validText = [IO.File]::ReadAllText($manifestPath)
        [IO.File]::WriteAllText($sourcePath, 'source changed since manifest')
        Assert-Rejected 'hash mismatch' # stale source after manifest generation
        [IO.File]::WriteAllText($sourcePath, 'original source')
        [IO.File]::WriteAllText($manifestPath, '')
        Assert-Rejected 'Missing manifest path'
        [IO.File]::WriteAllText($manifestPath, $validText + ('0' * 64) + "  unexpected.ts`n")
        Assert-Rejected 'Unexpected manifest path'
        [IO.File]::WriteAllText($manifestPath, ('0' * 64) + "  src/app.ts`n")
        Assert-Rejected 'hash mismatch' # explicit wrong digest
        [IO.File]::WriteAllText($manifestPath, $validText + $validText)
        Assert-Rejected 'duplicate manifest path'
        [IO.File]::WriteAllText($manifestPath, "invalid line`n")
        Assert-Rejected 'Malformed'
        [IO.File]::WriteAllText($manifestPath, $validText + ('0' * 64) + "  SOURCE_MANIFEST.sha256`n")
        Assert-Rejected 'Invalid or duplicate'
        [IO.File]::WriteAllText($manifestPath, $validText, [Text.UTF8Encoding]::new($false))
        $result = Invoke-FixtureRelease
        Assert-True ($result.entries -eq 2 -and $result.manifestEntries -eq 1) 'Valid release source ZIP must include manifest but not self-hash'
        $expected = $result.files
        $validZip = $script:lastAttempt
        # Verify the post-write checks reject tampering as well as bad input.
        $zip = [IO.Compression.ZipFile]::Open($validZip, [IO.Compression.ZipArchiveMode]::Update)
        try {
            $entry = $zip.GetEntry('src/app.ts'); $entry.Delete()
            $entry = $zip.CreateEntry('src/app.ts'); $writer = [IO.StreamWriter]::new($entry.Open())
            try { $writer.Write('tampered ZIP bytes') } finally { $writer.Dispose() }
        } finally { $zip.Dispose() }
        $caught = ''
        try { Test-OryviaSourceArchive $validZip $expected | Out-Null } catch { $caught = $_.Exception.Message }
        Assert-True ($caught -match 'ZIP content mismatch') 'ZIP tampering must fail'
        # Run the real source-only audit script on copied tooling and fake source,
        # including the case where no manifest exists before it runs.
        foreach ($file in @('package-source-audit.ps1', 'source-integrity.ps1')) { Write-Fixture "audit/scripts/$file" ([IO.File]::ReadAllText((Join-Path $project "scripts/$file"))) }
        Write-Fixture 'audit/src/app.ts' 'audit fixture source'
        Write-Fixture 'audit/scratch/never-run.ps1' "throw 'must remain excluded'"
        $auditOut = Join-Path $temp 'audit-output'
        & (Join-Path $temp 'audit/scripts/package-source-audit.ps1') -OutputDirectory $auditOut | Out-Null
        $auditZip = Get-ChildItem -LiteralPath $auditOut -Filter '*.zip' -File | Select-Object -First 1
        Assert-True ($null -ne $auditZip) 'Audit must produce source ZIP'
        $auditInfo = [IO.File]::ReadAllText($auditZip.FullName + '.verification.json') | ConvertFrom-Json
        Assert-True ($auditInfo.entries -eq 4 -and $auditInfo.manifestEntriesVerified -eq 3 -and $auditInfo.hashMismatches -eq 0) 'Audit manifest must include its new file and every retained source file'
        Write-Output 'PASS: 8 invalid manifests fail before ZIP creation; valid release ZIP; tamper rejection; complete audit manifest generation'
    }
} finally {
    # Delete only exact files and empty directories created inside this unique fixture.
    foreach ($file in Get-ChildItem -LiteralPath $temp -File -Force -Recurse) { [IO.File]::Delete($file.FullName) }
    foreach ($dir in Get-ChildItem -LiteralPath $temp -Directory -Force -Recurse | Sort-Object { $_.FullName.Length } -Descending) { [IO.Directory]::Delete($dir.FullName) }
    [IO.Directory]::Delete($temp)
}
