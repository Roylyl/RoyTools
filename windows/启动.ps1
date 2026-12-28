$ErrorActionPreference = 'Stop'
$electron = Join-Path $PSScriptRoot 'node_modules/electron/dist/electron.exe'
if (!(Test-Path -LiteralPath $electron)) { throw '请先在windows目录运行npm.cmd ci安装Electron。' }
& (Join-Path $PSScriptRoot 'scripts/build-media.ps1')
& (Join-Path $PSScriptRoot 'scripts/build-winui.ps1')
# Use the project path as one quoted argument, including when the checkout contains spaces.
Start-Process -FilePath $electron -ArgumentList ('"' + $PSScriptRoot + '"') -WorkingDirectory $PSScriptRoot
