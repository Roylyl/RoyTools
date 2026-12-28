param([string]$Dotnet = 'dotnet')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$destination = Join-Path $root 'build/native/WinUI'
# Build one set of application marks for the window, taskbar and installer.
Add-Type -AssemblyName System.Drawing
$resourcePath = Join-Path $root 'build/installer-assets'
New-Item -ItemType Directory -Force -Path $resourcePath | Out-Null
function Write-RoyToolsIcon([string]$ImageFile, [string]$Target) {
    $source = [Drawing.Image]::FromFile($ImageFile)
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $writer = [IO.BinaryWriter]::new([IO.File]::Create($Target))
    try {
        $images = foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $stream = [IO.MemoryStream]::new()
            try {
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.DrawImage($source, 0, 0, $size, $size)
                $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
                @{ Size = $size; Bytes = $stream.ToArray() }
            } finally { $stream.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
        }
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$images.Count)
        $offset = 6 + 16 * $images.Count
        foreach ($image in $images) {
            $dimension = if ($image.Size -eq 256) { 0 } else { $image.Size }
            $writer.Write([byte]$dimension)
            $writer.Write([byte]$dimension)
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$image.Bytes.Length)
            $writer.Write([uint32]$offset)
            $offset += $image.Bytes.Length
        }
        foreach ($image in $images) { $writer.Write([byte[]]$image.Bytes) }
    } finally { $writer.Dispose(); $source.Dispose() }
}
Write-RoyToolsIcon (Join-Path $root '../RoyTools-icon.png') (Join-Path $resourcePath 'RoyTools.ico')
& $Dotnet publish (Join-Path $root 'native/WinUI/RoyTools.UI.csproj') -c Release -r win-x64 --self-contained true "-p:Version=$version" -o $destination --nologo
if ($LASTEXITCODE) { throw 'WinUI窗口编译失败，请检查.NET 8 SDK和NuGet连接。' }
if (!(Test-Path (Join-Path $destination 'RoyTools.UI.exe'))) { throw '未生成WinUI窗口程序。' }
Copy-Item -LiteralPath (Join-Path $resourcePath 'RoyTools.ico') -Destination (Join-Path $destination 'off.ico') -Force
foreach ($mode in 'system','tun') {
    Write-RoyToolsIcon (Join-Path $root "src/assets/tray-$mode.png") (Join-Path $destination "$mode.ico")
}
