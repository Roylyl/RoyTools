$ErrorActionPreference = 'Stop'
$output = Join-Path (Split-Path $PSScriptRoot -Parent) 'build/GeoData'
$release = 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest'
$assets = [ordered]@{
    'geoip.metadb' = 'geoip.metadb'
    'geoip.dat' = 'geoip.dat'
    'geosite.dat' = 'geosite.dat'
    'ASN.mmdb' = 'GeoLite2-ASN.mmdb'
}

New-Item -ItemType Directory -Path $output -Force | Out-Null
$staging = Join-Path $output ('.geodata-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null
try {
    $curlArgs = @('--parallel', '--fail-early', '--fail', '--silent', '--show-error', '--location', '--proto', '=https',
        '--proto-redir', '=https', '--retry', '2', '--connect-timeout', '15', '--max-time', '180')
    $pending = @()
    foreach ($asset in $assets.GetEnumerator()) {
        $target = Join-Path $output $asset.Key
        $staged = Join-Path $staging $asset.Key
        if ($env:ROYTOOLS_GEODATA_DIR) {
            $source = Join-Path $env:ROYTOOLS_GEODATA_DIR $asset.Key
            if (!(Test-Path -LiteralPath $source -PathType Leaf)) {
                $source = Join-Path $env:ROYTOOLS_GEODATA_DIR $asset.Value
            }
            Copy-Item -LiteralPath $source -Destination $staged
        } elseif (!(Test-Path -LiteralPath $target -PathType Leaf) -or (Get-Item -LiteralPath $target).Length -lt 1MB) {
            $curlArgs += @('--output', $staged, "$release/$($asset.Value)")
        } else { continue }
        $pending += $asset.Key
    }
    if (!$env:ROYTOOLS_GEODATA_DIR -and $pending.Count) {
        & curl.exe @curlArgs
        if ($LASTEXITCODE) { throw "Mihomo地理数据库下载失败（$LASTEXITCODE）。" }
    }
    foreach ($name in $pending) {
        $file = Get-Item -LiteralPath (Join-Path $staging $name)
        if ($file.PSIsContainer -or $file.Length -lt 1MB) { throw "Mihomo地理数据库无效：$name" }
    }
    foreach ($name in $pending) {
        [IO.File]::Move((Join-Path $staging $name), (Join-Path $output $name), $true)
    }
} finally {
    foreach ($name in $assets.Keys) {
        [IO.File]::Delete((Join-Path $staging $name))
    }
    [IO.Directory]::Delete($staging)
}
Write-Output "Mihomo地理数据库已就绪：$output"
