# SPDX-License-Identifier: GPL-3.0-or-later
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$build = Join-Path $project 'build/native'
$source = Join-Path $project 'native/MediaBridge.cs'
$speed = Join-Path $project 'native/NetworkSpeed.cs'
$output = Join-Path $build 'RoyTools.Media.exe'
$shareSource = Join-Path $project 'native/ShareBridge.cs'
$shareOutput = Join-Path $build 'RoyTools.Share.exe'
function NeedsBuild($inputFile, $binary) {
    !(Test-Path $binary) -or (Get-Item $inputFile).LastWriteTimeUtc -ge (Get-Item $binary).LastWriteTimeUtc
}
$buildMedia = (NeedsBuild $source $output) -or (NeedsBuild $speed $output)
$buildShare = NeedsBuild $shareSource $shareOutput
if (!$buildMedia -and !$buildShare) { return }
New-Item -Type Directory -Force $build | Out-Null
$reference = $env:ROYTOOLS_NET48_REFERENCES
if (!$reference) {
    $reference = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Reference Assemblies/Microsoft/Framework/.NETFramework/v4.8'
}
if (!(Test-Path "$reference/Facades/System.Runtime.dll")) {
    $reference = Join-Path $project 'build/references/build/.NETFramework/v4.8'
    if (!(Test-Path "$reference/Facades/System.Runtime.dll")) {
        $archive = Join-Path $build 'net48.zip'
        Invoke-WebRequest -UseBasicParsing 'https://api.nuget.org/v3-flatcontainer/microsoft.netframework.referenceassemblies.net48/1.0.3/microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg' -OutFile $archive
        Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $project 'build/references') -Force
    }
}
$metadata = Join-Path $env:WINDIR 'System32/WinMetadata'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$common = @('/nologo','/nowarn:1701','/platform:x64','/optimize+',"/reference:$metadata/Windows.Foundation.winmd","/reference:$metadata/Windows.Storage.winmd","/reference:$reference/Facades/System.Runtime.dll","/reference:$reference/Facades/System.Collections.dll","/reference:$reference/Facades/System.Runtime.InteropServices.WindowsRuntime.dll")
if ($buildMedia) {
    & $compiler @common /target:exe /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll "/reference:$metadata/Windows.Media.winmd" "/out:$output" $source $speed
    if ($LASTEXITCODE) { throw 'Windows媒体控件未能编译。' }
}
if ($buildShare) {
    & $compiler @common /target:winexe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$metadata/Windows.ApplicationModel.winmd" "/out:$shareOutput" $shareSource
    if ($LASTEXITCODE) { throw 'Windows系统分享组件未能编译。' }
}
