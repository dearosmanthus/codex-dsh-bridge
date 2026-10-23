param([string]$OutputDirectory = (Join-Path $PSScriptRoot '..\dist'))
$ErrorActionPreference = 'Stop'
$releaseRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$releaseOutput = [IO.Path]::GetFullPath($OutputDirectory)
$releaseCheckText = & node (Join-Path $PSScriptRoot 'check-release.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Release checks failed. No archive was created.' }
$releaseCheck = ($releaseCheckText -join "`n") | ConvertFrom-Json
$releasePackage = Get-Content -LiteralPath (Join-Path $releaseRoot 'package.json') -Raw | ConvertFrom-Json
$releaseName = "$($releasePackage.name)-$($releasePackage.version)"
$releaseZip = Join-Path $releaseOutput "$releaseName.zip"
if (Test-Path -LiteralPath $releaseZip) { throw "Archive already exists; choose a new output directory: $releaseZip" }
[IO.Directory]::CreateDirectory($releaseOutput) | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$releaseArchive = [IO.Compression.ZipFile]::Open($releaseZip, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($releaseFile in $releaseCheck.files) {
        $releaseSource = [IO.Path]::GetFullPath((Join-Path $releaseRoot $releaseFile.path))
        if (-not $releaseSource.StartsWith($releaseRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Release input escaped the source directory' }
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($releaseArchive, $releaseSource, "$releaseName/$($releaseFile.path)", [IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
    $releaseManifestEntry = $releaseArchive.CreateEntry("$releaseName/RELEASE-MANIFEST.json")
    $releaseWriter = [IO.StreamWriter]::new($releaseManifestEntry.Open(), [Text.UTF8Encoding]::new($false))
    try { $releaseWriter.Write(($releaseCheck | ConvertTo-Json -Depth 8)) } finally { $releaseWriter.Dispose() }
} finally { $releaseArchive.Dispose() }
$releaseHash = (Get-FileHash -LiteralPath $releaseZip -Algorithm SHA256).Hash.ToLowerInvariant()
[PSCustomObject]@{ archive = $releaseZip; sha256 = $releaseHash; files = $releaseCheck.files.Count + 1 } | ConvertTo-Json
