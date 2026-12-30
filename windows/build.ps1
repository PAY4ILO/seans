param([string] $OutFile = 'Seans-Windows.exe', [string] $AppDir = (Join-Path $PSScriptRoot '..\dist-app'))
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The .NET Framework 4 compiler is required.' }
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
$sources = Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | Select-Object -ExpandProperty FullName
$app = (Resolve-Path -LiteralPath $AppDir).Path
if (-not (Test-Path -LiteralPath (Join-Path $app 'index.html'))) { throw 'Run npm run build:app first.' }
$version = '1.0.3650.58'
$package = "microsoft.web.webview2.$version.nupkg"
$cache = Join-Path $env:USERPROFILE ".nuget\packages\microsoft.web.webview2\$version\$package"
$sha256 = '911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
$temp = Join-Path ([IO.Path]::GetTempPath()) ("seans-" + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $temp
$sdk = Join-Path $temp 'sdk'
$zip = Join-Path $temp 'app.zip'
$core = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$icon = Join-Path $temp 'seans.ico'

# Generate a multi-resolution ICO from the app's public PNG without external tools.
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem
$image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\public\icon-512.png'))
try {
    if (-not (Test-Path -LiteralPath $cache)) {
        $cache = Join-Path $temp $package
        Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/$package" -OutFile $cache
    }
    if ((Get-FileHash -Path $cache -Algorithm SHA256).Hash -ne $sha256) { throw 'Invalid WebView2 SDK checksum.' }
    [IO.Compression.ZipFile]::ExtractToDirectory($cache, $sdk)
    [IO.Compression.ZipFile]::CreateFromDirectory($app, $zip)
    $license = Join-Path $sdk 'LICENSE.txt'
    $notice = Join-Path $sdk 'NOTICE.txt'
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $file = [IO.BinaryWriter]::new([IO.File]::Create($icon))
    try {
        $file.Write([uint16]0)
        $file.Write([uint16]1)
        $file.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        $frames = [Collections.Generic.List[byte[]]]::new()
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $buffer = [IO.MemoryStream]::new()
            try {
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.DrawImage($image, 0, 0, $size, $size)
                $bitmap.Save($buffer, [Drawing.Imaging.ImageFormat]::Png)
                $frames.Add($buffer.ToArray())
                $file.Write([byte]($size % 256))
                $file.Write([byte]($size % 256))
                $file.Write([uint16]0)
                $file.Write([uint16]1)
                $file.Write([uint16]32)
                $file.Write([uint32]$buffer.Length)
                $file.Write([uint32]$offset)
                $offset += $buffer.Length
            } finally {
                $graphics.Dispose()
                $bitmap.Dispose()
                $buffer.Dispose()
            }
        }
        foreach ($frame in $frames) { $file.Write($frame) }
    } finally { $file.Dispose() }
    & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 /optimize+ /debug- `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
        /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll `
        "/reference:$core" "/reference:$forms" `
        "/resource:$zip,app.zip" "/resource:$loader,WebView2Loader.dll" `
        "/resource:$core,Microsoft.Web.WebView2.Core.dll" "/resource:$forms,Microsoft.Web.WebView2.WinForms.dll" `
        "/resource:$license,WebView2-LICENSE.txt" "/resource:$notice,WebView2-NOTICE.txt" `
        "/win32manifest:$manifest" "/win32icon:$icon" "/out:$outputPath" $sources
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
    Write-Output $outputPath
} finally {
    $image.Dispose()
    $path = (Resolve-Path -LiteralPath $temp).Path
    if ((Split-Path -Leaf $path) -match '^seans-[a-f0-9]{32}$' -and
        [IO.Path]::GetDirectoryName($path) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        Remove-Item -LiteralPath $path -Recurse -Force
    }
}
