param([string]$Go = 'go', [switch]$ReuseCore, [switch]$Desktop)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$builder = Join-Path $project 'node_modules/electron-builder/cli.js'
if (!(Test-Path -LiteralPath $builder)) { throw '请先在windows目录运行npm ci。' }
if (!$ReuseCore) { & (Join-Path $project 'proxy/build.ps1') -Go $Go }
if (!(Test-Path -LiteralPath (Join-Path $project 'runtime/RoyTools-Core.exe'))) { throw '缺少RoyTools代理核心。' }
& (Join-Path $PSScriptRoot 'build-media.ps1')
& (Join-Path $PSScriptRoot 'fetch-geodata.ps1')

& (Join-Path $PSScriptRoot 'build-winui.ps1')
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
