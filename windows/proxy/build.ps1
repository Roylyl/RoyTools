param([string]$Go = 'go',[switch]$Test)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$output = Join-Path $PSScriptRoot '../runtime'
New-Item -ItemType Directory -Force $output | Out-Null
# Stage the shared Go files and module versions together without changing the mobile project.
$stage = Join-Path ([IO.Path]::GetTempPath()) ('roytools-windows-core-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $stage | Out-Null
try {
    Copy-Item "$root/ios/Engine/profile.go","$root/ios/Engine/lan.go","$root/ios/Engine/go.sum" $stage
    Copy-Item "$PSScriptRoot/*.go" $stage
    $module = [IO.File]::ReadAllText("$root/ios/Engine/go.mod").Replace('roytools/ios/engine','roytools/windows/core').Replace('../../android/core/src/foss/golang/clash',('"'+("$root/android/core/src/foss/golang/clash" -replace '\\','/')+'"'))
    [IO.File]::WriteAllText("$stage/go.mod",$module)
    if ($Test) {
        & $Go -C $stage test -mod=readonly -tags with_gvisor .
        if ($LASTEXITCODE) {throw "Go测试失败($LASTEXITCODE)"}
    }
    & $Go -C $stage build -mod=readonly -tags with_gvisor -trimpath -ldflags '-s -w' -o "$output/RoyTools-Core.exe" .
    if ($LASTEXITCODE) {throw "Go构建失败($LASTEXITCODE)"}
} finally {
    if ((Resolve-Path $stage).Path.StartsWith(([IO.Path]::GetTempPath()).TrimEnd('\')+'\roytools-windows-core-',[StringComparison]::OrdinalIgnoreCase)) {Remove-Item -LiteralPath $stage -Recurse -Force}
}
