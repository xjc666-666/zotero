$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestPath = Join-Path $scriptDir "manifest.json"
$manifest = Get-Content -Raw -Encoding UTF8 $manifestPath | ConvertFrom-Json
$version = $manifest.version

$outDir = Split-Path -Parent $scriptDir
$xpiPath = Join-Path $outDir "zotero-note-hover-preview-$version.xpi"

if (Test-Path $xpiPath) {
    Remove-Item -Force $xpiPath
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$filesToPack = @(
    "manifest.json",
    "bootstrap.js",
    "content\note-preview.js",
    "content\note-preview.css"
)

$zip = [System.IO.Compression.ZipFile]::Open($xpiPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($rel in $filesToPack) {
        $fullPath = Join-Path $scriptDir $rel
        if (-not (Test-Path $fullPath)) {
            throw "Missing file: $fullPath"
        }
        # Always use POSIX forward slashes inside .xpi archives
        $entryName = $rel -replace '\\', '/'
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip,
            $fullPath,
            $entryName,
            [System.IO.Compression.CompressionLevel]::Optimal
        ) | Out-Null
    }
} finally {
    $zip.Dispose()
}

Write-Host "Built XPI successfully: $xpiPath"
