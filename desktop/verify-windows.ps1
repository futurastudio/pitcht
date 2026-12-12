#requires -Version 7.4
# Run with pwsh on a trusted Windows worker. Publisher is the certificate's
# exact subject common name, as expected by electron-builder's publisherName.
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('\A(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z')]
    [string] $Version,
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string] $Publisher
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Verify the release on Windows.' }
if ([string]::IsNullOrWhiteSpace($Publisher)) { throw 'Supply the certificate common name.' }

# Use the newest installed x64 Windows SDK. Never resolve the tool from PATH.
$sdk = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin'
$signTool = Get-ChildItem -LiteralPath $sdk -Directory |
    Where-Object { $_.Name -cmatch '\A10\.0\.[0-9]+\.[0-9]+\z' } |
    Sort-Object { [version] $_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1
if (-not $signTool) { throw 'The x64 Windows SDK SignTool is required.' }

function Test-PitchtAmd64([string] $Path) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.ReadUInt16() -ne 0x5A4D) { throw 'Missing DOS header.' }
        $reader.BaseStream.Position = 0x3C
        $pe = $reader.ReadUInt32()
        if ($pe -lt 64 -or $pe -gt ($reader.BaseStream.Length - 26)) { throw 'Invalid PE header offset.' }
        $reader.BaseStream.Position = $pe
        if ($reader.ReadUInt32() -ne 0x4550) { throw 'Missing PE signature.' }
        $machine = $reader.ReadUInt16()
        $reader.BaseStream.Position = $pe + 24
        if ($machine -ne 0x8664 -or $reader.ReadUInt16() -ne 0x20B) {
            throw 'Pitcht.exe must be an AMD64 PE32+ executable.'
        }
    } finally {
        $reader.Dispose()
    }
}

function Test-PitchtSignature([string] $Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate) {
        throw "Missing or invalid timestamped embedded Authenticode signature on $Path"
    }

    # Read the actual CN attribute. Avoid display-name fallbacks and parsing escaped commas.
    $names = @(
        foreach ($rdn in $signature.SignerCertificate.SubjectName.EnumerateRelativeDistinguishedNames()) {
            if ($rdn.HasMultipleElements) { throw "Ambiguous certificate subject on $Path" }
            if ($rdn.GetSingleElementType().Value -eq '2.5.4.3') { $rdn.GetSingleElementValue() }
        }
    )
    if ($names.Count -ne 1 -or -not [string]::Equals($names[0], $Publisher, [StringComparison]::Ordinal)) {
        throw "Unexpected signing publisher on $Path"
    }

    # Verify all embedded signatures. Missing timestamps are warnings (exit 2), also fatal.
    & $signTool verify /pa /all /tw /v $Path
    if ($LASTEXITCODE -ne 0) { throw "SignTool returned $LASTEXITCODE for $Path" }
}

$release = Join-Path (Split-Path -Parent $PSScriptRoot) 'release'
$app = Join-Path $release 'win-unpacked\Pitcht.exe'
$setup = Join-Path $release "Pitcht-Setup-$Version-x64.exe"
Test-PitchtAmd64 $app  # The NSIS bootstrapper itself may be 32-bit.
foreach ($path in @($app, $setup)) {
    Test-PitchtSignature $path
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
    $numeric = [version]::new($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
    $forms = @($Version, "$Version.0")
    if ($info.ProductName -cne 'Pitcht' -or $numeric -ne [version] "$Version.0" -or
        $info.FileVersion -cnotin $forms -or $info.ProductVersion -cnotin $forms) {
        throw "Expected Pitcht $Version. Found $($info.ProductName) file $($info.FileVersion) ($numeric), product $($info.ProductVersion)."
    }
}
Get-FileHash -LiteralPath $app, $setup -Algorithm SHA256
