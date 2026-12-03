param([string]$Go = 'go', [switch]$ReuseCore, [switch]$Desktop)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$resourcePath = Join-Path $project 'build/installer-assets'
$builder = Join-Path $project 'node_modules/electron-builder/cli.js'
if (!(Test-Path -LiteralPath $builder)) { throw '请先在windows目录运行npm ci。' }
if (!$ReuseCore) { & (Join-Path $project 'proxy/build.ps1') -Go $Go }
if (!(Test-Path -LiteralPath (Join-Path $project 'runtime/RoyTools-Core.exe'))) { throw '缺少RoyTools代理核心。' }
& (Join-Path $PSScriptRoot 'build-media.ps1')
& (Join-Path $PSScriptRoot 'fetch-geodata.ps1')

# Convert the existing application mark to the icon used by the app, setup and uninstaller.
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path $resourcePath | Out-Null
$source = [Drawing.Image]::FromFile((Join-Path $project '../RoyTools-icon.png'))
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$writer = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $resourcePath 'RoyTools.ico')))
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
Push-Location -LiteralPath $project
try {
    & node $builder --config installer.yml --x64 --win nsis --publish never
    if ($LASTEXITCODE) { throw "安装程序构建失败（$LASTEXITCODE）。" }
} finally { Pop-Location }
$version = (Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw | ConvertFrom-Json).version
$name = "RoyTools-$version-x64-Setup.exe"
$installer = Join-Path $project "build/installer/$name"
if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw '未找到构建生成的安装程序。' }
if ($Desktop) {
    $desktopDirectory = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
    if (!$desktopDirectory -or !(Test-Path -LiteralPath $desktopDirectory -PathType Container)) { throw '无法访问当前用户桌面。' }
    $destination = Join-Path $desktopDirectory $name
    Copy-Item -LiteralPath $installer -Destination $destination -Force
    Get-Item -LiteralPath $destination
} else { Get-Item -LiteralPath $installer }
