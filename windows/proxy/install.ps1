param(
    [Parameter(Mandatory)][ValidatePattern('^S-1-[0-9-]+$')][string]$OwnerSid,
    [string]$Source,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedDigest
)
$ErrorActionPreference='Stop'
if (!$Source) { $Source=Join-Path $PSScriptRoot '../runtime/RoyTools-Core.exe' }
$sourcePath=[IO.Path]::GetFullPath($Source)
if ($sourcePath.StartsWith('\\')) {throw '服务核心须在本机磁盘'}
$programDir=[Environment]::GetFolderPath('ProgramFiles')
$dest=Join-Path $programDir 'RoyToolsTunnel'
$fixedPath=Join-Path $dest 'RoyTools-Core.exe'

function Assert-TrustedDirectory([string]$Directory) {
    $item=Get-Item -LiteralPath $Directory -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw '服务目录不安全'}
    $acl=Get-Acl -LiteralPath $Directory
    $trusted=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw '服务目录所有者不安全'}
    $write=[Security.AccessControl.FileSystemRights]'WriteData,AppendData,WriteExtendedAttributes,WriteAttributes,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if(($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and $rule.IdentityReference.Value -eq 'S-1-3-0'){continue}
        if($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and $rule.IdentityReference.Value -notin $trusted){throw '服务目录允许非管理员写入'}
    }
}
Assert-TrustedDirectory $programDir
if(![IO.Directory]::Exists($dest)){
    [IO.Directory]::CreateDirectory($dest) | Out-Null
    $secured=New-Object Security.AccessControl.DirectorySecurity
    $secured.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)')
    Set-Acl -LiteralPath $dest -AclObject $secured
}
Assert-TrustedDirectory $dest
$service=Get-CimInstance Win32_Service -Filter "Name='RoyToolsTunnel'"
if ($service -and !$service.PathName.StartsWith(('"'+$fixedPath+'" service '),[StringComparison]::OrdinalIgnoreCase)) {throw '已存在其他同名服务'}
# Keep the same file handle between verification and copying. The normal app
# supplies the digest captured before elevation; command-line setup may run directly as administrator.
$inputFile=[IO.File]::Open($sourcePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
$stage=Join-Path $dest ('core-'+[guid]::NewGuid().ToString('N')+'.tmp')
try {
    if ($ExpectedDigest) {
        $digest=[Security.Cryptography.SHA256]::Create()
        try { $hex=[BitConverter]::ToString($digest.ComputeHash($inputFile)).Replace('-','') } finally { $digest.Dispose() }
        if($hex -ine $ExpectedDigest){throw '授权后核心文件已改变'}
        $inputFile.Position=0
    }
    $out=[IO.File]::Open($stage,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $inputFile.CopyTo($out); $out.Flush($true) } finally { $out.Dispose() }
    $securedFile=New-Object Security.AccessControl.FileSecurity
    $securedFile.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)')
    Set-Acl -LiteralPath $stage -AclObject $securedFile
    if ($service) { Stop-Service RoyToolsTunnel }
    if([IO.File]::Exists($fixedPath)){[IO.File]::Delete($fixedPath)}
    [IO.File]::Move($stage,$fixedPath)
    $image='"'+$fixedPath+'" service '+$OwnerSid
    if($service){
        $result=Invoke-CimMethod -InputObject $service -MethodName Change -Arguments @{PathName=$image;StartMode='Automatic'}
        if($result.ReturnValue -ne 0){throw '无法修复服务设置'}
    } else {
        New-Service -Name RoyToolsTunnel -DisplayName 'RoyTools代理服务' -BinaryPathName $image -StartupType Automatic | Out-Null
    }
    Start-Service RoyToolsTunnel
} finally {
    $inputFile.Dispose()
    if([IO.File]::Exists($stage)){[IO.File]::Delete($stage)}
}
