$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new(2500, 1686)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$graphics.Clear([System.Drawing.ColorTranslator]::FromHtml('#f8f5ed'))
$green = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#355743'))
$muted = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#728274'))
$card = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#fffefa'))
$accent = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#e6efe3'))
$titleFont = [System.Drawing.Font]::new('Microsoft JhengHei', 60, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$subtitleFont = [System.Drawing.Font]::new('Microsoft JhengHei', 34, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$numberFont = [System.Drawing.Font]::new('Georgia', 54, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$brandFont = [System.Drawing.Font]::new('Georgia', 122, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$bannerFont = [System.Drawing.Font]::new('Microsoft JhengHei', 52, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$mascot = [System.Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\src\assets\mascot\mascot-main.png'))
$graphics.FillRectangle($card, 14, 14, 2472, 422)
$graphics.DrawImage($mascot, 220, 24, 390, 390)
$graphics.DrawString('TripNeeder', $brandFont, $green, 670, 90)
$graphics.DrawString('和旅行貓一起出發  ·  點擊前往網站', $bannerFont, $muted, 680, 255)
$center = [System.Drawing.StringFormat]::new()
$center.Alignment = [System.Drawing.StringAlignment]::Center
$center.LineAlignment = [System.Drawing.StringAlignment]::Center
$labels = @(@('01', '開始排行程', '規劃下一趟旅程'), @('02', '查詢點數', '查看目前點數'), @('03', '最近行程', '瀏覽最近的旅程'), @('04', '我的收藏', '找回喜愛的行程'), @('05', '我的地點', '管理想去的地方'), @('06', '旅人分享', '探索旅人故事'))
for ($i = 0; $i -lt 6; $i++) {
  $left = [math]::Floor(($i % 3) * 2500 / 3)
  $right = [math]::Floor((($i % 3) + 1) * 2500 / 3)
  $x = 14 + $left
  $width = $right - $left - 28
  $y = 464 + [math]::Floor($i / 3) * 618
  $graphics.FillRectangle($card, $x, $y, $width, 590)
  $circleX = $x + ($width - 138) / 2
  $graphics.FillEllipse($accent, $circleX, $y + 65, 138, 138)
  $graphics.DrawString($labels[$i][0], $numberFont, $green, [System.Drawing.RectangleF]::new($circleX, $y + 65, 138, 138), $center)
  $graphics.DrawString($labels[$i][1], $titleFont, $green, [System.Drawing.RectangleF]::new($x + 20, $y + 245, $width - 40, 100), $center)
  $graphics.DrawString($labels[$i][2], $subtitleFont, $muted, [System.Drawing.RectangleF]::new($x + 20, $y + 365, $width - 40, 80), $center)
}
$outputPath = Join-Path $PSScriptRoot '..\docs\line-rich-menu.png'
$bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose(); $bitmap.Dispose(); $green.Dispose(); $muted.Dispose(); $card.Dispose(); $accent.Dispose()
$titleFont.Dispose(); $subtitleFont.Dispose(); $numberFont.Dispose(); $brandFont.Dispose(); $bannerFont.Dispose(); $mascot.Dispose(); $center.Dispose()
Write-Output "Created $outputPath"
