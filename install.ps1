$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Join-Path $PSScriptRoot 'router-update.zip'
$stamp = [guid]::NewGuid().ToString('N')
$stage = Join-Path $PSScriptRoot ".stage-$stamp"
$backup = Join-Path $PSScriptRoot ".backup-$stamp"
$files = @('chrome.mjs','cloud.mjs','router-master.mjs','scenario.mjs','studio.html','studio.js','studio.mjs',
    'tenda-dom.mjs','node.exe','Node-LICENSE.txt','README.md','install.ps1','Запуск.ps1')
$null = [IO.Directory]::CreateDirectory($stage)
$null = [IO.Directory]::CreateDirectory($backup)
$changed = @()
try {
    $zip = [IO.Compression.ZipFile]::OpenRead($source)
    try {
        foreach ($name in $files) {
            $entry = $zip.GetEntry($name)
            if (!$entry -or !$entry.Length -or $entry.Length -gt 120MB) { throw "Invalid package entry: $name" }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $stage $name))
        }
    } finally { $zip.Dispose() }
    foreach ($name in $files) {
        $target = Join-Path $PSScriptRoot $name
        if (Test-Path -LiteralPath $target) {
            Copy-Item -LiteralPath $target -Destination $backup
        }
        $changed += $name
        Copy-Item -LiteralPath (Join-Path $stage $name) -Destination $target -Force
    }
    Remove-Item -LiteralPath $source
    Write-Host "Backup: $backup"
} catch {
    foreach ($name in $changed) {
        $old = Join-Path $backup $name
        $target = Join-Path $PSScriptRoot $name
        if (Test-Path -LiteralPath $old) {
            Copy-Item -LiteralPath $old -Destination $target -Force -ErrorAction Continue
        } elseif (Test-Path -LiteralPath $target) {
            Remove-Item -LiteralPath $target -ErrorAction Continue
        }
    }
    throw
} finally {
    if ((Split-Path -Parent $stage) -eq $PSScriptRoot -and (Split-Path -Leaf $stage) -eq ".stage-$stamp") {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
