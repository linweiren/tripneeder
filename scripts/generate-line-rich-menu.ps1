Add-Type -AssemblyName System.Drawing

$outputPath = Join-Path $PSScriptRoot '..\public\line-rich-menu.png'
$outputPath = [System.IO.Path]::GetFullPath($outputPath)
$width = 2500
$height = 1686
$bitmap = [System.Drawing.Bitmap]::new($width, $height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$cream = [System.Drawing.Color]::FromArgb(248, 244, 235)
$paper = [System.Drawing.Color]::FromArgb(255, 254, 250)
$mint = [System.Drawing.Color]::FromArgb(229, 239, 229)
$ink = [System.Drawing.Color]::FromArgb(47, 77, 59)
$muted = [System.Drawing.Color]::FromArgb(143, 145, 136)
$edge = [System.Drawing.Color]::FromArgb(244, 239, 229)
$backgroundBrush = [System.Drawing.SolidBrush]::new($cream)
$paperBrush = [System.Drawing.SolidBrush]::new($paper)
$mintBrush = [System.Drawing.SolidBrush]::new($mint)
$graphics.FillRectangle($backgroundBrush, 0, 0, $width, $height)

$brandFont = [System.Drawing.Font]::new('Georgia', 132, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$titleFont = [System.Drawing.Font]::new('Microsoft JhengHei UI', 66, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$subFont = [System.Drawing.Font]::new('Microsoft JhengHei UI', 38, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$numberFont = [System.Drawing.Font]::new('Georgia', 48, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$inkBrush = [System.Drawing.SolidBrush]::new($ink)
$mutedBrush = [System.Drawing.SolidBrush]::new($muted)
$edgePen = [System.Drawing.Pen]::new($edge, 3)
$centerFormat = [System.Drawing.StringFormat]::new()
$centerFormat.Alignment = [System.Drawing.StringAlignment]::Center
$centerFormat.LineAlignment = [System.Drawing.StringAlignment]::Center

# The full brand banner is the return-to-home tap area; the six cards below are separate menu actions.
$header = [System.Drawing.Rectangle]::new(12, 12, 2476, 410)
$graphics.FillRectangle($paperBrush, $header)
$homeMascotPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\src\assets\mascot\mascot-main.png'))
$homeMascot = [System.Drawing.Image]::FromFile($homeMascotPath)
$graphics.DrawImage($homeMascot, [System.Drawing.Rectangle]::new(185, 27, 370, 370))
$graphics.DrawString('TripNeeder', $brandFont, $inkBrush, 650, 85)
$graphics.DrawString('和旅行貓一起出發・點擊返回網站首頁', $subFont, $mutedBrush, 670, 254)
$homeMascot.Dispose()

$items = @(
  @{ title='開始排行程'; subtitle='規劃下一趟旅程'; number='01' },
  @{ title='查詢點數'; subtitle='查看目前點數'; number='02' },
  @{ title='最近行程'; subtitle='瀏覽最近的旅程'; number='03' },
  @{ title='我的收藏'; subtitle='找回喜愛的行程'; number='04' },
  @{ title='我的地點'; subtitle='管理想去的地方'; number='05' },
  @{ title='旅人分享'; subtitle='探索旅人故事'; number='06' }
)
$columnWidth = 813
$rowHeight = 610
$top = 436
$gapX = 18
$gapY = 18

for ($index = 0; $index -lt $items.Count; $index++) {
  $row = [Math]::Floor($index / 3)
  $column = $index % 3
  $x = 12 + $column * ($columnWidth + $gapX)
  $y = $top + $row * ($rowHeight + $gapY)
  $cardWidth = if ($column -eq 2) { 2500 - 12 - $x } else { $columnWidth }
  $card = [System.Drawing.Rectangle]::new($x, $y, $cardWidth, $rowHeight)
  $graphics.FillRectangle($paperBrush, $card)
  $graphics.DrawRectangle($edgePen, $card)

  $badgeSize = 142
  $badgeX = $x + [int](($cardWidth - $badgeSize) / 2)
  $badgeY = $y + 62
  $graphics.FillEllipse($mintBrush, $badgeX, $badgeY, $badgeSize, $badgeSize)
  $graphics.DrawString($items[$index].number, $numberFont, $inkBrush, [System.Drawing.RectangleF]::new($badgeX, $badgeY, $badgeSize, $badgeSize), $centerFormat)
  $graphics.DrawString($items[$index].title, $titleFont, $inkBrush, [System.Drawing.RectangleF]::new($x + 18, $y + 270, $cardWidth - 36, 108), $centerFormat)
  $graphics.DrawString($items[$index].subtitle, $subFont, $mutedBrush, [System.Drawing.RectangleF]::new($x + 18, $y + 398, $cardWidth - 36, 78), $centerFormat)
}

$bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
$edgePen.Dispose(); $backgroundBrush.Dispose(); $paperBrush.Dispose(); $mintBrush.Dispose()
$inkBrush.Dispose(); $mutedBrush.Dispose(); $centerFormat.Dispose()
$titleFont.Dispose(); $subFont.Dispose(); $numberFont.Dispose(); $brandFont.Dispose()
$graphics.Dispose(); $bitmap.Dispose()
Write-Output "Generated public/line-rich-menu.png (2500x1686)"
