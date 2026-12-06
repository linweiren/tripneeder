Add-Type -AssemblyName System.Drawing

$outputPath = Join-Path $PSScriptRoot '..\public\line-rich-menu.png'
$outputPath = [System.IO.Path]::GetFullPath($outputPath)
$width = 2500
$height = 1686
$bitmap = [System.Drawing.Bitmap]::new($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$graphics.Clear([System.Drawing.Color]::FromArgb(245, 246, 236))

$colors = @(
  [System.Drawing.Color]::FromArgb(229, 239, 224),
  [System.Drawing.Color]::FromArgb(235, 241, 228),
  [System.Drawing.Color]::FromArgb(242, 239, 220),
  [System.Drawing.Color]::FromArgb(232, 240, 237),
  [System.Drawing.Color]::FromArgb(237, 239, 225),
  [System.Drawing.Color]::FromArgb(245, 236, 218)
)
$ink = [System.Drawing.Color]::FromArgb(47, 75, 58)
$muted = [System.Drawing.Color]::FromArgb(103, 122, 104)
$accent = [System.Drawing.Color]::FromArgb(112, 145, 102)
$backgroundBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(245, 246, 236))
$graphics.FillRectangle($backgroundBrush, 0, 0, $width, $height)

$titleFont = [System.Drawing.Font]::new('Microsoft JhengHei UI', 94, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$subFont = [System.Drawing.Font]::new('Microsoft JhengHei UI', 39, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$homeFont = [System.Drawing.Font]::new('Microsoft JhengHei UI', 42, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$numberFont = [System.Drawing.Font]::new('Segoe UI', 36, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$brandFont = [System.Drawing.Font]::new('Segoe UI', 29, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$inkBrush = [System.Drawing.SolidBrush]::new($ink)
$mutedBrush = [System.Drawing.SolidBrush]::new($muted)
$accentBrush = [System.Drawing.SolidBrush]::new($accent)
$whiteBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::White)
$linePen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(88, 112, 139, 96), 5)
$ellipsePen = [System.Drawing.Pen]::new($accent, 8)

# Small brand heading is decorative; the six equal tiles below are the tappable areas.
$graphics.DrawString('TRIPNEEDER', $brandFont, $accentBrush, 104, 40)
$graphics.DrawString('把喜歡的地方，排進下一趟旅程', $subFont, $mutedBrush, 104, 88)
$homeMascotPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\src\assets\mascot\mascot-main.png'))
$homeMascot = [System.Drawing.Image]::FromFile($homeMascotPath)
$graphics.DrawString('回到首頁', $homeFont, $inkBrush, 1860, 89)
$graphics.DrawImage($homeMascot, [System.Drawing.Rectangle]::new(2150, 20, 190, 190))
$homeMascot.Dispose()
$graphics.DrawLine($linePen, 104, 218, 2396, 218)

$items = @(
  @{ title='行程規劃'; subtitle='開始安排下一趟旅程'; number='01' },
  @{ title='我的地點'; subtitle='管理收藏的私房景點'; number='02' },
  @{ title='我的收藏'; subtitle='查看喜歡的行程'; number='03' },
  @{ title='最近生成'; subtitle='接續上次的旅行規劃'; number='04' },
  @{ title='旅人分享'; subtitle='看看大家的旅行靈感'; number='05' },
  @{ title='點數管理'; subtitle='查看餘額與點數紀錄'; number='06' }
)
$columnWidth = 2500 / 3
$rowHeight = 728
$top = 230
$gap = 22

for ($index = 0; $index -lt $items.Count; $index++) {
  $row = [Math]::Floor($index / 3)
  $column = $index % 3
  $x = [int]($column * $columnWidth + $gap / 2)
  $y = [int]($top + $row * $rowHeight + $gap / 2)
  $cardWidth = [int]($columnWidth - $gap)
  $cardHeight = [int]($rowHeight - $gap)
  $cardRect = [System.Drawing.Rectangle]::new($x, $y, $cardWidth, $cardHeight)
  $cardPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $radius = 44
  $cardPath.AddArc($x, $y, $radius, $radius, 180, 90)
  $cardPath.AddArc($x + $cardWidth - $radius, $y, $radius, $radius, 270, 90)
  $cardPath.AddArc($x + $cardWidth - $radius, $y + $cardHeight - $radius, $radius, $radius, 0, 90)
  $cardPath.AddArc($x, $y + $cardHeight - $radius, $radius, $radius, 90, 90)
  $cardPath.CloseFigure()
  $cardBrush = [System.Drawing.SolidBrush]::new($colors[$index])
  $graphics.FillPath($cardBrush, $cardPath)

  $circleX = $x + 50
  $circleY = $y + 48
  $graphics.FillEllipse($accentBrush, $circleX, $circleY, 88, 88)
  $graphics.DrawString($items[$index].number, $numberFont, $whiteBrush, $circleX + 8, $circleY + 18)
  $graphics.DrawString($items[$index].title, $titleFont, $inkBrush, $x + 54, $y + 250)
  $graphics.DrawString($items[$index].subtitle, $subFont, $mutedBrush, $x + 58, $y + 400)
  $graphics.DrawLine($linePen, $x + 58, $y + 500, $x + 260, $y + 500)
  $graphics.DrawEllipse($ellipsePen, $x + $cardWidth - 150, $y + $cardHeight - 150, 54, 54)

  $cardBrush.Dispose()
  $cardPath.Dispose()
}

$bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
$linePen.Dispose(); $ellipsePen.Dispose(); $backgroundBrush.Dispose()
$inkBrush.Dispose(); $mutedBrush.Dispose(); $accentBrush.Dispose(); $whiteBrush.Dispose()
$titleFont.Dispose(); $subFont.Dispose(); $homeFont.Dispose(); $numberFont.Dispose(); $brandFont.Dispose()
$graphics.Dispose(); $bitmap.Dispose()
Write-Output "Generated public/line-rich-menu.png (2500x1686)"
