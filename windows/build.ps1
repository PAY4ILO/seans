param([string] $OutFile = 'Seans-Windows.exe')
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The .NET Framework 4 compiler is required.' }
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
$source = Join-Path $PSScriptRoot 'Seans.cs'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$icon = Join-Path ([IO.Path]::GetTempPath()) ("seans-" + [Guid]::NewGuid().ToString('N') + ".ico")

# Generate a multi-resolution ICO from the app's public PNG without external tools.
Add-Type -AssemblyName System.Drawing
$image = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\public\icon-512.png'))
try {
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
    & $compiler /nologo /target:winexe /platform:anycpu /codepage:65001 /optimize+ /debug- `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
        "/win32manifest:$manifest" "/win32icon:$icon" "/out:$outputPath" $source
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
    Write-Output $outputPath
} finally {
    $image.Dispose()
    if (Test-Path -LiteralPath $icon) { Remove-Item -LiteralPath $icon }
}
