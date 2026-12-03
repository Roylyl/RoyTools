# Run in a disposable Windows VM, with the marker server on a different reachable test subnet.
# windows/tests/proxy-marker.cjs supplies the other endpoint.
[CmdletBinding()]
param([Parameter(Mandatory)][uri]$Endpoint)
$ErrorActionPreference = 'Stop'
$machine = Get-CimInstance Win32_ComputerSystem
if (($machine.Model + ' ' + $machine.Manufacturer) -notmatch 'Virtual Machine|VMware|VirtualBox|KVM|QEMU|Bochs|Standard PC \(Q35|Standard PC \(i440FX|Parallels') {
    throw '仅可在隔离Windows虚拟机或Windows Sandbox内运行。'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '请在测试虚拟机的管理员PowerShell内运行。'
}
$ip = $null
if ($Endpoint.Scheme -ne 'http' -or -not [Net.IPAddress]::TryParse($Endpoint.Host, [ref]$ip) -or
    $ip.AddressFamily -ne 'InterNetwork' -or [Net.IPAddress]::IsLoopback($ip) -or $ip.Equals([Net.IPAddress]::Any)) {
    throw 'Endpoint需是隔离测试网段上可路由的非回环IPv4 HTTP地址。'
}
if (-not (Test-Path -LiteralPath "$PSScriptRoot/../runtime/RoyTools-Core.exe" -PathType Leaf)) {throw '请先构建RoyTools代理核心。'}
$fixture = Get-Content -LiteralPath "$PSScriptRoot/../fixtures/direct.yaml" -Raw -Encoding UTF8
if (Get-Service RoyToolsTunnel -ErrorAction SilentlyContinue) { throw '此验收需要干净的测试虚拟机，已存在RoyToolsTunnel服务。' }

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.IO;
using System.Threading.Tasks;
public static class RoyGuestHTTP {
    [DllImport("wininet.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr InternetOpen(string agent, uint type, string proxy, string bypass, uint flags);
    [DllImport("wininet.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr InternetOpenUrl(IntPtr session, string url, string headers, uint length, uint flags, IntPtr context);
    [DllImport("wininet.dll", SetLastError=true)]
    static extern bool InternetReadFile(IntPtr handle, byte[] buffer, uint size, out uint read);
    [DllImport("wininet.dll")] static extern bool InternetCloseHandle(IntPtr handle);
    public static Task<string> Get(string url, bool direct) {
        return Task.Run(() => {
            var s = InternetOpen("RoyTools-Guest-Test", direct ? 1u : 0u, null, null, 0);
            if (s == IntPtr.Zero) throw new Win32Exception();
            try {
                var r = InternetOpenUrl(s,url,null,0,0x84000000u,IntPtr.Zero);
                if (r == IntPtr.Zero) throw new Win32Exception();
                try {
                    using (var ms = new MemoryStream()) {
                        var b = new byte[1024]; uint n;
                        while (true) {
                            if (!InternetReadFile(r,b,(uint)b.Length,out n)) throw new Win32Exception();
                            if (n == 0) return Encoding.UTF8.GetString(ms.ToArray());
                            ms.Write(b,0,(int)n);
                            if (ms.Length > 2048) throw new IOException("Unexpected marker response");
                        }
                    }
                } finally { InternetCloseHandle(r); }
            } finally { InternetCloseHandle(s); }
        });
    }
}
"@
function Read-NetworkState {
    $key = 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings'
    $settings = Get-ItemProperty -LiteralPath $key
    $blob = (Get-ItemProperty -LiteralPath "$key/Connections").DefaultConnectionSettings
    $result = [ordered]@{
        proxy = @([int]$settings.ProxyEnable,[string]$settings.ProxyServer,[string]$settings.ProxyOverride,
            [string]$settings.AutoConfigURL,$(if ($blob.Length -ge 12) {[BitConverter]::ToUInt32($blob,8)} else {0}))
        dns = @(Get-DnsClientServerAddress | Sort-Object InterfaceIndex,AddressFamily | ForEach-Object {
            "$($_.InterfaceIndex)/$($_.AddressFamily)/$($_.ServerAddresses -join ',')"
        })
        routes = @(Get-NetRoute -PolicyStore ActiveStore | ForEach-Object {
            "$($_.DestinationPrefix)/$($_.InterfaceIndex)/$($_.NextHop)/$($_.RouteMetric)"
        } | Sort-Object -Unique)
    }
    return $result
}
function Assert-Restored($original) {
    # Adapter removal completes asynchronously. Only ignore transient lifetime counters.
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $now = Read-NetworkState
        $difference = @('proxy','dns','routes' | Where-Object {
            (ConvertTo-Json -InputObject $original[$_] -Compress) -ne (ConvertTo-Json -InputObject $now[$_] -Compress)
        })
        if ($difference.Count -eq 0) {return}
        Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $deadline)
    throw ("关闭后未恢复：" + ($difference -join '、'))
}
function Request-Marker([bool]$direct,[int]$hold) {
    $marker = [guid]::NewGuid().ToString('N')
    $url = [UriBuilder]$Endpoint
    $url.Query = "marker=$marker&hold=$hold"
    return @{ expected=$marker; task=[RoyGuestHTTP]::Get($url.Uri.AbsoluteUri,$direct) }
}
function Wait-Receipt($request) {
    if (-not $request.task.Wait(20000) -or $request.task.Result -ne $request.expected) {
        throw '没有收到与本次请求一致的隔离端点回执。'
    }
}
function Invoke-Core([string]$op,[hashtable]$payload = @{}) {
    $script:serial++
    $payload.id = $script:serial
    $payload.op = $op
    $writer.WriteLine((ConvertTo-Json $payload -Depth 20 -Compress))
    $read = $proc.StandardOutput.ReadLineAsync()
    if (-not $read.Wait(45000) -or -not $read.Result) {throw "核心操作超时或退出：$op"}
    $reply = $read.Result | ConvertFrom-Json
    if ($reply.id -ne $serial -or $reply.error) {throw "核心操作失败：$op $($reply.error)"}
    return $reply.value
}
$baseline = Read-NetworkState
Wait-Receipt (Request-Marker $true 0)
$installedHere = $false
$proc = $null
$writer = $null
$homeDir = Join-Path ([IO.Path]::GetTempPath()) ('roytools-proxy-guest-' + [guid]::NewGuid().ToString('N'))
$clean = $false
try {
    $installedHere = $true
    & "$PSScriptRoot/../proxy/install.ps1" -OwnerSid $identity.User.Value
    $pi = New-Object Diagnostics.ProcessStartInfo
    $pi.FileName = (Get-Item -LiteralPath (Join-Path $env:ProgramFiles 'RoyToolsTunnel/RoyTools-Core.exe')).FullName
    $pi.Arguments = 'core "' + $homeDir + '"'
    $pi.UseShellExecute = $false
    $pi.CreateNoWindow = $true
    $pi.RedirectStandardInput = $true
    $pi.RedirectStandardOutput = $true
    $pi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $proc = [Diagnostics.Process]::Start($pi)
    $writer = [IO.StreamWriter]::new($proc.StandardInput.BaseStream,[Text.UTF8Encoding]::new($false))
    $writer.AutoFlush = $true
    $serial = 0
    foreach ($mode in @('system','tun','tun')) {
        $profile = @{ mode='default'; profileID='fixture'; subscriptionYAML=$fixture; groupSelections=@{} }
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $connection = Invoke-Core $(if($mode -eq 'tun'){'start-tun'}else{'start'}) @{takeover=$mode;profile=$profile}
        $watch.Stop()
        $during = Read-NetworkState
        $route = @(Find-NetRoute -RemoteIPAddress $ip.IPAddressToString | Where-Object DestinationPrefix)[0]
        if ($mode -eq 'system') {
            if ($during.proxy[0] -ne 1 -or $during.proxy[1] -ne "127.0.0.1:$($connection.port)") {throw 'WinINet未指向RoyTools'}
        } else {
            if ((ConvertTo-Json $baseline.proxy -Compress) -ne (ConvertTo-Json $during.proxy -Compress)) {throw 'TUN修改了系统代理'}
            if ($route.InterfaceAlias -cne 'RoyTools') {throw '标记端点有效路由没有经过RoyTools虚拟网卡，请使用不同测试子网的端点。'}
        }
        $request = Request-Marker ($mode -eq 'tun') 8000
        $record = $null
        $deadline = [DateTime]::UtcNow.AddSeconds(12)
        do {
            $snapshot = Invoke-Core connections
            $record = @($snapshot.connections | Where-Object {
                $_.metadata.destinationIP -eq $ip.IPAddressToString -and [int]$_.metadata.destinationPort -eq $Endpoint.Port
            })[0]
            if ($record) {break}
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline -and -not $request.task.IsCompleted)
        Wait-Receipt $request
        if (-not $record -or 'DIRECT' -notin @($record.chains)) {throw "$mode 没有匹配目的地址与DIRECT出口的核心连接记录。"}
        Invoke-Core stop | Out-Null
        Assert-Restored $baseline
        Wait-Receipt (Request-Marker $true 0)
        Write-Output ("通过 $mode · 启动 " + $watch.ElapsedMilliseconds + "ms · 核心连接 " + $record.id + " · " + $route.InterfaceAlias + " · 回执 " + $request.expected + " · WinINet、DNS、路由恢复")
    }
    $clean = $true
} finally {
    if ($proc -and -not $proc.HasExited) {
        try {Invoke-Core stop | Out-Null} catch {Write-Warning $_}
        $writer.Dispose()
        if (-not $proc.WaitForExit(12000)) { $proc.Kill();$proc.WaitForExit() }
    }
    if ($installedHere -and (Get-Service RoyToolsTunnel -ErrorAction SilentlyContinue)) {
        Stop-Service RoyToolsTunnel
        & sc.exe delete RoyToolsTunnel | Out-Null
        if ($LASTEXITCODE -ne 0) {throw '测试服务删除失败'}
    }
    Assert-Restored $baseline
    if ($clean -and (Test-Path -LiteralPath $homeDir)) {
        $resolved = (Resolve-Path -LiteralPath $homeDir).Path
        if ($resolved -eq $homeDir -and [IO.Path]::GetFileName($resolved).StartsWith('roytools-proxy-guest-') -and
            [IO.Path]::GetDirectoryName($resolved) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}

