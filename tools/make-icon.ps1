Add-Type -AssemblyName System.Drawing

$out = Join-Path $PSScriptRoot '..\build'
New-Item -ItemType Directory -Force -Path $out | Out-Null

$size = 256
$bmp = [System.Drawing.Bitmap]::new($size, $size)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

# 圆角底：先画圆角路径（用 GraphicsPath 的托管构造）
$gp = [System.Drawing.Drawing2D.GraphicsPath]::new()
$r = 52
$gp.AddArc(0, 0, $r, $r, 180, 90)
$gp.AddArc($size - $r, 0, $r, $r, 270, 90)
$gp.AddArc($size - $r, $size - $r, $r, $r, 0, 90)
$gp.AddArc(0, $size - $r, $r, $r, 90, 90)
$gp.CloseFigure()

$p1 = [System.Drawing.Point]::new(0, 0)
$p2 = [System.Drawing.Point]::new($size, $size)
$c1 = [System.Drawing.Color]::FromArgb(255, 96, 156, 255)
$c2 = [System.Drawing.Color]::FromArgb(255, 38, 88, 216)
$brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($p1, $p2, $c1, $c2)
$g.FillPath($brush, $gp)

# 白色 D
$font = [System.Drawing.Font]::new('Segoe UI', 132, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = [System.Drawing.StringFormat]::new()
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$white = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::White)
$rect = [System.Drawing.RectangleF]::new(0, 0, $size, $size)
$g.DrawString('D', $font, $white, $rect, $fmt)

$pngPath = Join-Path $out 'icon.png'
$bmp.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()

# 封装 ICO（单张 256 PNG）：头部 22 字节 + PNG 数据
$png = [System.IO.File]::ReadAllBytes($pngPath)
$header = [byte[]]@(0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0)
$sizeBytes = [BitConverter]::GetBytes([UInt32]$png.Length)
$offsetBytes = [BitConverter]::GetBytes([UInt32]22)
$ico = [byte[]]::new(22 + $png.Length)
[Array]::Copy($header, 0, $ico, 0, 14)
[Array]::Copy($sizeBytes, 0, $ico, 14, 4)
[Array]::Copy($offsetBytes, 0, $ico, 18, 4)
[Array]::Copy($png, 0, $ico, 22, $png.Length)

$icoPath = Join-Path $out 'icon.ico'
[System.IO.File]::WriteAllBytes($icoPath, $ico)
Write-Output ("ICON_OK " + (Get-Item $icoPath).Length + " bytes")
