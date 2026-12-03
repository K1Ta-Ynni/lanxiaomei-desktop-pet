param(
  [Parameter(Mandatory = $true)][string]$ArchivePath,
  [Parameter(Mandatory = $true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$destinationPath = [IO.Path]::GetFullPath($Destination)
New-Item -ItemType Directory -Path $destinationPath -Force | Out-Null
$archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
try {
  $expandedBytes = 0L
  foreach ($entry in $archive.Entries) {
    $relative = $entry.FullName.Replace('/', '\')
    $parts = $relative.Split('\')
    $entryPath = [IO.Path]::GetFullPath((Join-Path $destinationPath $relative))
    if ([IO.Path]::IsPathRooted($relative) -or $entry.FullName.Contains(':') -or
        $parts -contains '..' -or $entry.FullName.Length -gt 1024 -or
        -not $entryPath.StartsWith($destinationPath + '\', [StringComparison]::OrdinalIgnoreCase) -or
        (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
      throw 'ZIP 素材包包含无效路径。'
    }
    $expandedBytes += $entry.Length
    if ($expandedBytes -gt 4294967296) { throw 'ZIP 素材包解压后不能超过 4 GiB。' }
  }
} finally {
  $archive.Dispose()
}
[IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $destinationPath)
