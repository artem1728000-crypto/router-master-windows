param([Parameter(Mandatory=$true)][string]$PreviousZip)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$version = & node --input-type=module -e "import {version} from './cloud.mjs'; console.log(version)"
if ($LASTEXITCODE -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unknown version' }
$dest = Join-Path $PSScriptRoot "RouterMaster-Windows-x64-v$version.zip"
$files = @('Запуск.cmd','Запуск.ps1','README.md','router-master.mjs','tenda-dom.mjs','chrome.mjs',
    'scenario.mjs','studio.html','studio.js','studio.mjs','cloud.mjs','install.ps1')
$old = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $PreviousZip).Path)
try {
    $archive = [IO.Compression.ZipFile]::Open($dest,'Create',[Text.Encoding]::UTF8)
    try {
        foreach ($file in $files) {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,(Join-Path $PSScriptRoot $file),$file)
        }
        foreach ($file in @('node.exe','Node-LICENSE.txt')) {
            $source = $old.GetEntry($file).Open()
            $output = $archive.CreateEntry($file).Open()
            try { $source.CopyTo($output) } finally { $source.Dispose(); $output.Dispose() }
        }
    } finally { $archive.Dispose() }
    $archive = [IO.Compression.ZipFile]::OpenRead($dest)
    try {
        foreach ($entry in $archive.Entries) {
            $stream = $entry.Open()
            try { $hash = (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
            if ($entry.Name -in $files) {
                $expected = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $entry.Name)).Hash
            } else {
                $stream = $old.GetEntry($entry.Name).Open()
                try { $expected = (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
            }
            if ($expected -ne $hash) { throw "Mismatch: $($entry.Name)" }
        }
    } finally { $archive.Dispose() }
} finally { $old.Dispose() }
(Get-FileHash -LiteralPath $dest).Hash
