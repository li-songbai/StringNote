using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using ZXing;
using ZXing.Common;
using ZXing.QrCode;
using ZXing.QrCode.Internal;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Generates and decodes studio-grade "弦笺曲谱名片卡" share card images with an embedded
/// high-contrast v2 QR code (survives WeChat/QQ lossy JPEG compression and resizing without
/// needing "发送原图"), plus dual PNG tEXt metadata redundancy.
/// </summary>
public static class ScoreShareCardService
{
    public const int CardWidth = 1080;
    public const int CardHeight = 540;
    public const int MaxQrTokenLengthM = 2200;
    public const int MaxQrTokenLengthL = 2900;

    private static readonly Typeface UiTypeface = new(new FontFamily("Microsoft YaHei UI, Segoe UI"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);
    private static readonly Typeface UiSemiBold = new(new FontFamily("Microsoft YaHei UI, Segoe UI"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
    private static readonly Typeface UiBold = new(new FontFamily("Microsoft YaHei UI, Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface MonoSemiBold = new(new FontFamily("Consolas, Segoe UI"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);

    /// <summary>
    /// Renders a crisp 1080x540 studio share card PNG containing both a scannable v2 QR code
    /// and a fallback PNG tEXt chunk.
    /// </summary>
    public static bool TryRenderShareCard(
        SongModel song,
        out byte[] pngBytes,
        out BitmapSource? previewBitmap,
        out int payloadBytes,
        out string? error)
    {
        ArgumentNullException.ThrowIfNull(song);
        pngBytes = [];
        previewBitmap = null;
        payloadBytes = 0;
        error = null;

        var rawEnvelope = ScoreShareCodec.EncodeSongPayloadV2(song);
        payloadBytes = rawEnvelope.Length;
        var compactToken = ScoreShareCodec.EncodeSongToCompactToken(song);

        if (compactToken.Length > MaxQrTokenLengthL)
        {
            error = $"该曲谱压缩后为 {compactToken.Length} 字符，超出了单个二维码的最大容量上限（{MaxQrTokenLengthL} 字符）。\n\n建议改用「复制隐形口令分享」或「导出高清原图 PNG」发送给好友。";
            return false;
        }

        var ecLevel = compactToken.Length <= MaxQrTokenLengthM
            ? ErrorCorrectionLevel.M
            : ErrorCorrectionLevel.L;

        BitMatrix matrix;
        try
        {
            var hints = new Dictionary<EncodeHintType, object>
            {
                [EncodeHintType.CHARACTER_SET] = "ISO-8859-1",
                [EncodeHintType.ERROR_CORRECTION] = ecLevel,
                [EncodeHintType.MARGIN] = 4
            };
            matrix = new QRCodeWriter().encode(compactToken, BarcodeFormat.QR_CODE, 0, 0, hints);
        }
        catch (WriterException ex)
        {
            error = $"生成曲谱二维码失败：{ex.Message}";
            return false;
        }

        var qrBitmap = RenderCrushedSharpQrBitmap(matrix, targetPixels: 310);
        var cardBitmap = RenderCardBitmap(song, qrBitmap, payloadBytes, ecLevel);
        cardBitmap.Freeze();
        previewBitmap = cardBitmap;

        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(cardBitmap));
        using var ms = new MemoryStream();
        encoder.Save(ms);
        pngBytes = ScoreShareCodec.EmbedSongIntoPngBytes(ms.ToArray(), song);
        return true;
    }

    /// <summary>
    /// Attempts to decode a StringNote song from an image file (PNG/JPG/BMP/GIF/WebP).
    /// Checks PNG tEXt metadata first for instant lossless extraction, then falls back to
    /// QR code scanning so WeChat-compressed non-original images and screenshots work seamlessly.
    /// </summary>
    public static bool TryDecodeSongFromImageFile(string filePath, out SongModel? song, out string sourceLabel, out string? error)
    {
        song = null;
        sourceLabel = string.Empty;
        error = null;

        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            error = "图片文件不存在。";
            return false;
        }

        try
        {
            var bytes = File.ReadAllBytes(filePath);
            if (ScoreShareCodec.TryExtractSongFromPngBytes(bytes, out song) && song is not null)
            {
                sourceLabel = "弦笺原图 PNG";
                return true;
            }

            using var ms = new MemoryStream(bytes);
            var decoder = BitmapDecoder.Create(ms, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            if (decoder.Frames.Count == 0)
            {
                error = "无法解析该图片文件。";
                return false;
            }

            if (TryDecodeSongFromBitmapSource(decoder.Frames[0], out song, out error) && song is not null)
            {
                sourceLabel = "弦笺曲谱二维码";
                return true;
            }

            return false;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or NotSupportedException or FileFormatException)
        {
            error = $"读取图片失败：{ex.Message}";
            return false;
        }
    }

    /// <summary>
    /// Decodes a StringNote QR code from any WPF BitmapSource (e.g. Clipboard.GetImage(),
    /// dragged WeChat JPEG, or cropped screen capture).
    /// </summary>
    public static bool TryDecodeSongFromBitmapSource(BitmapSource source, out SongModel? song, out string? error)
    {
        song = null;
        error = null;
        if (source is null || source.PixelWidth < 32 || source.PixelHeight < 32)
        {
            error = "图片尺寸过小，未包含可识别的曲谱二维码。";
            return false;
        }

        var bgra = source.Format == PixelFormats.Bgra32
            ? source
            : new FormatConvertedBitmap(source, PixelFormats.Bgra32, null, 0);

        var width = bgra.PixelWidth;
        var height = bgra.PixelHeight;
        var stride = width * 4;
        var pixels = new byte[stride * height];
        bgra.CopyPixels(pixels, stride, 0);

        // Pass 1: Full image scan
        if (TryDecodeQrFromBgraPixels(pixels, width, height, out var qrText) &&
            ScoreShareCodec.TryDecodeSongFromText(qrText, out song, out _) &&
            song is not null)
        {
            return true;
        }

        // Pass 2: Right-half crop (helps when full share card is downscaled tightly by chat apps)
        if (width >= 300 && width > height)
        {
            var cropX = width / 2;
            var cropW = width - cropX;
            var cropped = ExtractSubRectBgra(pixels, width, cropX, 0, cropW, height);
            if (TryDecodeQrFromBgraPixels(cropped, cropW, height, out qrText) &&
                ScoreShareCodec.TryDecodeSongFromText(qrText, out song, out _) &&
                song is not null)
            {
                return true;
            }
        }

        error = "未在图片中识别到有效的弦笺曲谱二维码。";
        return false;
    }

    private static bool TryDecodeQrFromBgraPixels(byte[] bgraPixels, int width, int height, out string text)
    {
        text = string.Empty;
        try
        {
            var reader = new BarcodeReaderGeneric
            {
                AutoRotate = true,
                Options = new DecodingOptions
                {
                    TryHarder = true,
                    PossibleFormats = [BarcodeFormat.QR_CODE]
                }
            };

            var luminance = new RGBLuminanceSource(bgraPixels, width, height, RGBLuminanceSource.BitmapFormat.BGRA32);
            var result = reader.Decode(luminance);
            if (result is not null && !string.IsNullOrWhiteSpace(result.Text))
            {
                text = result.Text;
                return true;
            }
        }
        catch
        {
            // Ignore malformed decode attempt
        }
        return false;
    }

    private static byte[] ExtractSubRectBgra(byte[] src, int srcWidth, int x, int y, int w, int h)
    {
        var dst = new byte[w * h * 4];
        var srcStride = srcWidth * 4;
        var dstStride = w * 4;
        for (var row = 0; row < h; row++)
        {
            Buffer.BlockCopy(src, (y + row) * srcStride + x * 4, dst, row * dstStride, dstStride);
        }
        return dst;
    }

    private static WriteableBitmap RenderCrushedSharpQrBitmap(BitMatrix matrix, int targetPixels)
    {
        var modules = Math.Max(matrix.Width, matrix.Height);
        var scale = Math.Max(1, targetPixels / modules);
        var actualSize = modules * scale;
        var wb = new WriteableBitmap(actualSize, actualSize, 96, 96, PixelFormats.Bgra32, null);
        var stride = actualSize * 4;
        var pixels = new byte[stride * actualSize];

        // Fill pure white background first
        Array.Fill(pixels, (byte)255);

        for (var my = 0; my < matrix.Height; my++)
        {
            for (var mx = 0; mx < matrix.Width; mx++)
            {
                if (!matrix[mx, my]) continue;
                var startY = my * scale;
                var startX = mx * scale;
                for (var dy = 0; dy < scale; dy++)
                {
                    var rowOffset = (startY + dy) * stride + startX * 4;
                    for (var dx = 0; dx < scale; dx++)
                    {
                        var idx = rowOffset + dx * 4;
                        pixels[idx] = 0;       // B
                        pixels[idx + 1] = 0;   // G
                        pixels[idx + 2] = 0;   // R
                        pixels[idx + 3] = 255; // A
                    }
                }
            }
        }

        wb.WritePixels(new Int32Rect(0, 0, actualSize, actualSize), pixels, stride, 0);
        wb.Freeze();
        return wb;
    }

    private static RenderTargetBitmap RenderCardBitmap(SongModel song, BitmapSource qrBitmap, int payloadBytes, ErrorCorrectionLevel ecLevel)
    {
        var canvasBg = FreezeBrush(244, 244, 245);         // #F4F4F5 Studio Canvas
        var cardBg = Brushes.White;
        var warmPaperBg = FreezeBrush(253, 251, 246);      // #FDFBF6 Warm Paper
        var warmPaperBorder = FreezeBrush(232, 226, 211);  // #E8E2D3
        var borderBrush = FreezeBrush(228, 228, 231);      // #E4E4E7
        var strongBorder = FreezeBrush(212, 212, 216);     // #D4D4D8
        var pineBrush = FreezeBrush(35, 107, 70);          // #236B46 Brand Pine
        var pineHover = FreezeBrush(27, 84, 55);           // #1B5437
        var pineSoft = FreezeBrush(238, 246, 241);         // #EEF6F1
        var pineBorder = FreezeBrush(197, 224, 207);       // #C5E0CF
        var inkBrush = FreezeBrush(24, 24, 27);            // #18181B
        var bodyBrush = FreezeBrush(63, 63, 70);           // #3F3F46
        var mutedBrush = FreezeBrush(113, 113, 122);       // #71717A
        var faintBrush = FreezeBrush(161, 161, 170);       // #A1A1AA
        var pillBg = FreezeBrush(244, 244, 245);           // #F4F4F5
        var staffLineBrush = FreezeBrush(206, 200, 186);   // Warm acoustic TAB line
        var sageText = FreezeBrush(197, 224, 207);         // #C5E0CF on dark pine stub
        var sageMuted = FreezeBrush(154, 198, 173);        // Quiet micro caption on pine stub

        var stubGradient = new LinearGradientBrush(
            Color.FromRgb(35, 107, 70),
            Color.FromRgb(22, 68, 45),
            new Point(0, 0),
            new Point(0.3, 1));
        stubGradient.Freeze();

        var visual = new DrawingVisual();
        RenderOptions.SetBitmapScalingMode(visual, BitmapScalingMode.NearestNeighbor);

        using (var dc = visual.RenderOpen())
        {
            // 1. Outer Studio Canvas
            dc.DrawRectangle(canvasBg, null, new Rect(0, 0, CardWidth, CardHeight));

            // Soft layered ambient shadow behind main collector card
            var cardRect = new Rect(24, 22, CardWidth - 48, CardHeight - 44);
            var shadow1 = FreezeBrush(24, 24, 27, 10);
            var shadow2 = FreezeBrush(24, 24, 27, 16);
            dc.DrawRoundedRectangle(shadow1, null, new Rect(cardRect.X - 2, cardRect.Y + 4, cardRect.Width + 4, cardRect.Height + 4), 22, 22);
            dc.DrawRoundedRectangle(shadow2, null, new Rect(cardRect.X, cardRect.Y + 2, cardRect.Width, cardRect.Height + 2), 20, 20);

            // 2. Main Split Collector Card (Left White Sheet + Right Deep Pine Stub)
            const double splitX = 656.0;
            var cardClip = new RectangleGeometry(cardRect, 18, 18);
            cardClip.Freeze();

            dc.PushClip(cardClip);

            // Left crisp white sheet
            dc.DrawRectangle(cardBg, null, new Rect(cardRect.Left, cardRect.Top, splitX - cardRect.Left, cardRect.Height));

            // Right deep forest pine ticket stub
            dc.DrawRectangle(stubGradient, null, new Rect(splitX, cardRect.Top, cardRect.Right - splitX, cardRect.Height));

            // Subtle decorative 6-string acoustic lines across top-left corner of sheet
            var motifPen = new Pen(FreezeBrush(35, 107, 70, 14), 1.0);
            motifPen.Freeze();
            for (var s = 0; s < 6; s++)
            {
                var sy = cardRect.Top + 26 + s * 9.5;
                dc.DrawLine(motifPen, new Point(cardRect.Left + 340, sy), new Point(splitX - 18, sy));
            }

            // Subtle decorative arcs on dark pine stub
            var stubRingPen = new Pen(FreezeBrush(255, 255, 255, 14), 1.2);
            stubRingPen.Freeze();
            dc.DrawEllipse(null, stubRingPen, new Point(cardRect.Right - 22, cardRect.Top + 22), 78, 78);
            dc.DrawEllipse(null, stubRingPen, new Point(cardRect.Right - 22, cardRect.Top + 22), 112, 112);

            // Crisp dashed perforation divider between sheet and stub
            var dashPen = new Pen(FreezeBrush(212, 212, 216, 200), 1.2)
            {
                DashStyle = new DashStyle([4, 4], 0)
            };
            dashPen.Freeze();
            dc.DrawLine(dashPen, new Point(splitX, cardRect.Top + 16), new Point(splitX, cardRect.Bottom - 16));

            dc.Pop();

            // Outer hairline card border
            var cardBorderPen = new Pen(borderBrush, 1.2);
            cardBorderPen.Freeze();
            dc.DrawRoundedRectangle(null, cardBorderPen, cardRect, 18, 18);

            // Collector ticket stub semicircular notches at top & bottom of splitX
            dc.DrawEllipse(canvasBg, cardBorderPen, new Point(splitX, cardRect.Top), 10, 10);
            dc.DrawEllipse(canvasBg, cardBorderPen, new Point(splitX, cardRect.Bottom), 10, 10);
            // Cleanly mask outer half of notch border so outer canvas stays spotless
            dc.DrawRectangle(canvasBg, null, new Rect(splitX - 12, 0, 24, cardRect.Top));
            dc.DrawRectangle(canvasBg, null, new Rect(splitX - 12, cardRect.Bottom, 24, CardHeight - cardRect.Bottom));

            // ── Left Content Column (x = 58 .. 622) ─────────────────────────────────
            const double leftX = 58.0;
            const double leftMaxW = 564.0;
            var y = 48.0;

            // Brand Pick Emblem + Wordmark + Category Tag
            DrawPickEmblem(dc, leftX, y + 1, 24, pineBrush);
            var brandCn = MakeText("弦笺", 15, UiBold, inkBrush);
            dc.DrawText(brandCn, new Point(leftX + 31, y + 2));
            var brandEn = MakeText("StringNote", 12.5, MonoSemiBold, mutedBrush);
            dc.DrawText(brandEn, new Point(leftX + 31 + brandCn.Width + 6, y + 5));

            var catText = string.IsNullOrWhiteSpace(song.Category) ? LibraryData.CategoryVocal : song.Category.Trim();
            var catFt = MakeText(catText, 11.5, UiSemiBold, pineHover);
            var catW = catFt.Width + 18;
            var catX = leftX + leftMaxW - catW;
            dc.DrawRoundedRectangle(pineSoft, new Pen(pineBorder, 1), new Rect(catX, y + 1, catW, 24), 12, 12);
            dc.DrawText(catFt, new Point(catX + 9, y + 1 + (24 - catFt.Height) / 2));

            y += 42;

            // Song Title + Artist
            var title = string.IsNullOrWhiteSpace(song.Title) ? "未命名曲谱" : song.Title.Trim();
            var titleFt = MakeText(title, 34, UiBold, inkBrush, maxWidth: leftMaxW, maxLines: 1);
            dc.DrawText(titleFt, new Point(leftX, y));
            y += titleFt.Height + 4;

            var artist = string.IsNullOrWhiteSpace(song.Artist) ? "弦笺吉他曲谱" : song.Artist.Trim();
            var artistFt = MakeText(artist, 15.5, UiSemiBold, mutedBrush, maxWidth: leftMaxW, maxLines: 1);
            dc.DrawText(artistFt, new Point(leftX, y));
            y += artistFt.Height + 14;

            // Crisp Metadata Badges (Key / Capo / BPM / Structure)
            var metaChips = new List<(string Label, bool Highlight)>();
            var keyLabel = string.IsNullOrWhiteSpace(song.SelectedKey) ? "C" : song.SelectedKey.Trim();
            metaChips.Add(($"{keyLabel} 调", true));
            if (!string.IsNullOrWhiteSpace(song.Capo) && !string.Equals(song.Capo.Trim(), "不夹", StringComparison.Ordinal))
                metaChips.Add(($"Capo {song.Capo.Trim()}", false));
            if (song.Bpm > 0)
                metaChips.Add(($"{song.Bpm} BPM", false));

            var tabBars = song.TabSections?.Sum(s => s.Bars?.Count ?? 0) ?? 0;
            if (song.Lines?.Count > 0 && tabBars > 0)
                metaChips.Add(($"{song.Lines.Count} 句 · {tabBars} 小节 TAB", false));
            else if (song.Lines?.Count > 0)
                metaChips.Add(($"{song.Lines.Count} 句弹唱谱", false));
            else if (tabBars > 0)
                metaChips.Add(($"{tabBars} 小节六线谱", false));

            var chipX = leftX;
            foreach (var (chip, hl) in metaChips)
            {
                var cft = MakeText(chip, 12.5, hl ? MonoSemiBold : UiSemiBold, hl ? pineHover : bodyBrush);
                var cw = cft.Width + 18;
                if (chipX + cw > leftX + leftMaxW) break;
                dc.DrawRoundedRectangle(
                    hl ? pineSoft : pillBg,
                    new Pen(hl ? pineBorder : borderBrush, 1),
                    new Rect(chipX, y, cw, 26),
                    7,
                    7);
                dc.DrawText(cft, new Point(chipX + 9, y + (26 - cft.Height) / 2));
                chipX += cw + 7;
            }
            y += 38;

            // ── Warm Paper Musical Preview Card ─────────────────────────────────────
            var previewBottom = cardRect.Bottom - 48.0;
            var previewHeight = Math.Max(140, previewBottom - y);
            var previewRect = new Rect(leftX, y, leftMaxW, previewHeight);
            dc.DrawRoundedRectangle(warmPaperBg, new Pen(warmPaperBorder, 1.1), previewRect, 12, 12);

            var primaryTab = song.TabSections?.FirstOrDefault(s => s.Bars is { Count: > 0 });
            var hasLyrics = song.Lines is not null && song.Lines.Any(l => !string.IsNullOrWhiteSpace(l.Text));

            if (primaryTab is not null && (!hasLyrics || previewHeight >= 150 && (song.Lines?.Count ?? 0) <= 2))
            {
                DrawMiniTabPreviewInBox(dc, primaryTab, previewRect, pineBrush, pineSoft, pineBorder, inkBrush, bodyBrush, mutedBrush, staffLineBrush);
            }
            else
            {
                DrawLyricChordPreviewInBox(dc, song, previewRect, pineHover, pineSoft, pineBorder, bodyBrush, mutedBrush);
            }

            // Quiet Left Footer
            var hintFt = MakeText("微信免原图直发 · 复制图片回弦笺 Ctrl+V 或拖入窗口秒导入", 12, UiTypeface, mutedBrush, maxWidth: leftMaxW, maxLines: 1);
            dc.DrawText(hintFt, new Point(leftX, cardRect.Bottom - 33));

            // ── Right Forest Pine Ticket Stub (QR Pass) ─────────────────────────────
            var stubLeft = splitX;
            var stubW = cardRect.Right - stubLeft;

            // Crisp Pure-White QR Frame (generous quiet zone for 100% WeChat JPEG decode)
            const double qrCardW = 334.0;
            const double qrCardH = 334.0;
            var qrCardX = Math.Round(stubLeft + (stubW - qrCardW) / 2.0);
            var qrCardY = Math.Round(cardRect.Top + 42.0);
            var qrCardRect = new Rect(qrCardX, qrCardY, qrCardW, qrCardH);
            dc.DrawRoundedRectangle(FreezeBrush(0, 0, 0, 28), null, new Rect(qrCardX, qrCardY + 4, qrCardW, qrCardH), 16, 16);
            dc.DrawRoundedRectangle(Brushes.White, null, qrCardRect, 16, 16);

            // Render 1:1 integer-scaled pure black-on-white QR code centered inside frame
            var maxQrDraw = qrCardW - 24.0;
            var drawSize = Math.Min(maxQrDraw, qrBitmap.PixelWidth);
            var qrLeft = Math.Round(qrCardRect.Left + (qrCardRect.Width - drawSize) / 2.0);
            var qrTop = Math.Round(qrCardRect.Top + (qrCardRect.Height - drawSize) / 2.0);
            dc.DrawImage(qrBitmap, new Rect(qrLeft, qrTop, drawSize, drawSize));

            // Refined Stub Typography below QR
            var qrTitle = MakeText("弦笺曲谱码", 16, UiBold, Brushes.White);
            dc.DrawText(qrTitle, new Point(stubLeft + (stubW - qrTitle.Width) / 2.0, qrCardRect.Bottom + 22));

            var qrSub = MakeText("截图粘贴或拖入弦笺 · 秒还原可编辑曲谱", 12, UiTypeface, sageText);
            dc.DrawText(qrSub, new Point(stubLeft + (stubW - qrSub.Width) / 2.0, qrCardRect.Bottom + 48));

            var ecTag = ecLevel == ErrorCorrectionLevel.M ? "M" : "L";
            var qrMeta = MakeText($"v2 · {payloadBytes} B · EC-{ecTag}", 10.5, MonoSemiBold, sageMuted);
            dc.DrawText(qrMeta, new Point(stubLeft + (stubW - qrMeta.Width) / 2.0, cardRect.Bottom - 28));
        }

        var rtb = new RenderTargetBitmap(CardWidth, CardHeight, 96, 96, PixelFormats.Pbgra32);
        rtb.Render(visual);
        return rtb;
    }

    private static void DrawPickEmblem(DrawingContext dc, double x, double y, double size, Brush fill)
    {
        var geo = new StreamGeometry();
        using (var ctx = geo.Open())
        {
            // Rounded acoustic guitar pick silhouette
            ctx.BeginFigure(new Point(x + size * 0.5, y + size * 0.96), isFilled: true, isClosed: true);
            ctx.BezierTo(
                new Point(x + size * 0.08, y + size * 0.68),
                new Point(x + size * 0.04, y + size * 0.14),
                new Point(x + size * 0.5, y + size * 0.05),
                isStroked: false, isSmoothJoin: true);
            ctx.BezierTo(
                new Point(x + size * 0.96, y + size * 0.14),
                new Point(x + size * 0.92, y + size * 0.68),
                new Point(x + size * 0.5, y + size * 0.96),
                isStroked: false, isSmoothJoin: true);
        }
        geo.Freeze();
        dc.DrawGeometry(fill, null, geo);

        // Crisp white miniature note inside pick
        var stemPen = new Pen(Brushes.White, 1.7) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
        stemPen.Freeze();
        dc.DrawEllipse(Brushes.White, null, new Point(x + size * 0.43, y + size * 0.62), size * 0.12, size * 0.09);
        dc.DrawLine(stemPen, new Point(x + size * 0.52, y + size * 0.60), new Point(x + size * 0.52, y + size * 0.28));
        dc.DrawLine(stemPen, new Point(x + size * 0.52, y + size * 0.28), new Point(x + size * 0.70, y + size * 0.34));
    }

    private static void DrawMiniTabPreviewInBox(
        DrawingContext dc,
        TabSection section,
        Rect box,
        Brush pineBrush,
        Brush pineSoft,
        Brush pineBorder,
        Brush inkBrush,
        Brush bodyBrush,
        Brush mutedBrush,
        Brush staffLineBrush)
    {
        var padX = 16.0;
        var headerY = box.Top + 12.0;

        // Clean section title without redundant "(9小节)" duplication
        var secTitle = string.IsNullOrWhiteSpace(section.Title) ? "六线谱" : section.Title.Trim();
        var titleLabel = secTitle.Contains("小节", StringComparison.Ordinal)
            ? secTitle
            : $"{secTitle} · {section.Bars.Count} 小节";
        var secFt = MakeText(titleLabel, 12.5, UiBold, pineBrush);
        dc.DrawText(secFt, new Point(box.Left + padX, headerY));

        // Automatically detect real techniques present in the TAB section
        var techniques = DetectTabTechniques(section);
        var tx = box.Right - padX;
        for (var i = techniques.Count - 1; i >= 0; i--)
        {
            var tft = MakeText(techniques[i], 10.5, UiSemiBold, bodyBrush);
            var tw = tft.Width + 12;
            tx -= tw;
            if (tx < box.Left + padX + secFt.Width + 12) break;
            dc.DrawRoundedRectangle(Brushes.White, new Pen(pineBorder, 0.9), new Rect(tx, headerY - 1, tw, 20), 6, 6);
            dc.DrawText(tft, new Point(tx + 6, headerY - 1 + (20 - tft.Height) / 2));
            tx -= 5;
        }

        // Miniature 6-string TAB staff rendering the first 2 bars!
        var staffTop = headerY + 34.0;
        var staffBottom = box.Bottom - 20.0;
        var staffH = Math.Clamp(staffBottom - staffTop, 72.0, 108.0);
        staffTop = headerY + 28.0 + Math.Max(0, (box.Bottom - 16.0 - (headerY + 28.0) - staffH) / 2.0);
        var lineGap = staffH / 5.0;
        var staffLeft = box.Left + padX;
        var staffRight = box.Right - padX;

        var linePen = new Pen(staffLineBrush, 1.0);
        linePen.Freeze();
        var barPen = new Pen(mutedBrush, 1.2);
        barPen.Freeze();

        for (var s = 0; s < 6; s++)
        {
            var sy = staffTop + s * lineGap;
            dc.DrawLine(linePen, new Point(staffLeft, sy), new Point(staffRight, sy));
        }

        // Left & right barlines + TAB clef
        dc.DrawLine(barPen, new Point(staffLeft, staffTop), new Point(staffLeft, staffTop + staffH));
        dc.DrawLine(barPen, new Point(staffRight, staffTop), new Point(staffRight, staffTop + staffH));

        string[] clefChars = ["T", "A", "B"];
        for (var c = 0; c < 3; c++)
        {
            var cft = MakeText(clefChars[c], 11, MonoSemiBold, mutedBrush);
            dc.DrawText(cft, new Point(staffLeft + 7, staffTop + (c + 0.5) * (staffH / 3.0) - cft.Height / 2.0));
        }

        var barsToShow = Math.Min(2, section.Bars.Count);
        var contentLeft = staffLeft + 26.0;
        var contentW = staffRight - contentLeft;
        var barW = contentW / Math.Max(1, barsToShow);
        var warmBg = FreezeBrush(253, 251, 246);

        for (var b = 0; b < barsToShow; b++)
        {
            var bar = section.Bars[b];
            var bx = contentLeft + b * barW;
            if (b > 0)
                dc.DrawLine(barPen, new Point(bx, staffTop), new Point(bx, staffTop + staffH));

            var cols = Math.Max(1, bar.ColumnCount);
            var usableW = barW - 18.0;

            foreach (var note in bar.Notes)
            {
                if (string.IsNullOrWhiteSpace(note.Fret)) continue;
                var strIdx = Math.Clamp(note.StringIndex, 0, 5);
                var colFrac = (Math.Clamp(note.Column, 0, cols - 1) + 0.5) / cols;
                var nx = bx + 9.0 + colFrac * usableW;
                var ny = staffTop + strIdx * lineGap;

                var hasTech = note.Technique != TabNoteTechnique.None || note.LinkToNext != TabLinkKind.None;
                var nft = MakeText(note.Fret.Trim(), 11.5, MonoSemiBold, hasTech ? pineBrush : inkBrush);
                var bgRect = new Rect(nx - nft.Width / 2.0 - 2.5, ny - nft.Height / 2.0 + 0.5, nft.Width + 5.0, nft.Height - 1.0);
                dc.DrawRectangle(warmBg, null, bgRect);
                dc.DrawText(nft, new Point(nx - nft.Width / 2.0, ny - nft.Height / 2.0));

                // Tiny crisp bend / vibrato marker above staff for visual authenticity
                if (note.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease)
                {
                    var bft = MakeText("↑", 9.5, UiBold, pineBrush);
                    dc.DrawText(bft, new Point(nx - bft.Width / 2.0, staffTop - 13.5));
                }
                else if (note.Technique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato)
                {
                    var vft = MakeText("~~", 9.5, MonoSemiBold, pineBrush);
                    dc.DrawText(vft, new Point(nx - vft.Width / 2.0, staffTop - 13.5));
                }
            }
        }

        if (section.Bars.Count > barsToShow)
        {
            var moreFt = MakeText($"… 其余 {section.Bars.Count - barsToShow} 小节导入后完整查看与试听", 10.5, UiTypeface, mutedBrush);
            dc.DrawText(moreFt, new Point(box.Right - padX - moreFt.Width, box.Bottom - 18));
        }
    }

    private static void DrawLyricChordPreviewInBox(
        DrawingContext dc,
        SongModel song,
        Rect previewRect,
        Brush pineHover,
        Brush pineSoft,
        Brush pineBorder,
        Brush bodyBrush,
        Brush mutedBrush)
    {
        var py = previewRect.Top + 14;
        var leftX = previewRect.Left;
        var uniqueChords = ExtractPreviewChords(song, maxCount: 8);
        if (uniqueChords.Count > 0)
        {
            var cx = leftX + 16;
            var lbl = MakeText("常用和弦", 12, UiSemiBold, mutedBrush);
            dc.DrawText(lbl, new Point(cx, py + 4));
            cx += lbl.Width + 10;

            foreach (var ch in uniqueChords)
            {
                var chFt = MakeText(ch, 12.5, MonoSemiBold, pineHover);
                var chw = chFt.Width + 14;
                if (cx + chw > previewRect.Right - 14) break;
                dc.DrawRoundedRectangle(pineSoft, new Pen(pineBorder, 0.9), new Rect(cx, py, chw, 24), 6, 6);
                dc.DrawText(chFt, new Point(cx + 7, py + (24 - chFt.Height) / 2));
                cx += chw + 6;
            }
            py += 34;
        }

        var previewLines = ExtractPreviewTextLines(song, maxLines: 4);
        foreach (var pl in previewLines)
        {
            if (py + 22 > previewRect.Bottom - 10) break;
            var lft = MakeText(pl, 14, UiTypeface, bodyBrush, maxWidth: previewRect.Width - 32, maxLines: 1);
            dc.DrawText(lft, new Point(leftX + 16, py));
            py += lft.Height + 8;
        }
    }

    private static List<string> DetectTabTechniques(TabSection section)
    {
        var list = new List<string>(4);
        bool hasBend = false, hasSlide = false, hasVib = false, hasLegato = false, hasTuplet = false;
        foreach (var bar in section.Bars)
        {
            foreach (var n in bar.Notes)
            {
                if (n.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease) hasBend = true;
                if (n.Technique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato or TabNoteTechnique.BendFullVibrato) hasVib = true;
                if (n.Technique is TabNoteTechnique.SlideIn or TabNoteTechnique.SlideOut || n.LinkToNext == TabLinkKind.Slide || n.GraceLink == TabLinkKind.Slide) hasSlide = true;
                if (n.LinkToNext is TabLinkKind.HammerOn or TabLinkKind.PullOff || n.GraceLink is TabLinkKind.HammerOn or TabLinkKind.PullOff) hasLegato = true;
            }
            foreach (var m in bar.ColumnMetas)
            {
                if (m.TupletGroup >= 3) hasTuplet = true;
            }
        }
        if (hasBend) list.Add("推弦");
        if (hasSlide) list.Add("滑音");
        if (hasVib) list.Add("揉弦");
        if (hasLegato) list.Add("击勾弦");
        if (hasTuplet) list.Add("连音节奏");
        return list.Take(4).ToList();
    }

    private static List<string> ExtractPreviewChords(SongModel song, int maxCount)
    {
        var list = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        if (song.Lines is not null)
        {
            foreach (var l in song.Lines)
            {
                if (l.Chords is null) continue;
                foreach (var c in l.Chords)
                {
                    var name = c.Name?.Trim();
                    if (!string.IsNullOrEmpty(name) && seen.Add(name))
                    {
                        list.Add(name);
                        if (list.Count >= maxCount) return list;
                    }
                }
            }
        }

        if (song.TabSections is not null)
        {
            foreach (var s in song.TabSections)
            {
                if (s.Bars is null) continue;
                foreach (var b in s.Bars)
                {
                    if (b.ChordMarks is null) continue;
                    foreach (var m in b.ChordMarks)
                    {
                        var name = m.Text?.Trim();
                        if (!string.IsNullOrEmpty(name) && seen.Add(name))
                        {
                            list.Add(name);
                            if (list.Count >= maxCount) return list;
                        }
                    }
                }
            }
        }

        return list;
    }

    private static List<string> ExtractPreviewTextLines(SongModel song, int maxLines)
    {
        var result = new List<string>();
        if (song.Lines is not null)
        {
            foreach (var l in song.Lines)
            {
                var t = l.Text?.Trim();
                if (!string.IsNullOrEmpty(t))
                {
                    result.Add(t);
                    if (result.Count >= maxLines) return result;
                }
            }
        }

        if (result.Count == 0 && song.TabSections is { Count: > 0 })
        {
            var secSummary = string.Join(" · ", song.TabSections.Take(3).Select(s => $"{s.Title}({s.Bars.Count}小节)"));
            result.Add($"六线谱段落：{secSummary}");
            result.Add("含完整品位指法、节奏时值与推弦/滑音/三连音演奏技巧");
        }
        else if (result.Count == 0)
        {
            result.Add("弦笺可编辑吉他曲谱 · 导入后可自由移调、换把位与实录音色试听");
        }

        return result;
    }

    private static FormattedText MakeText(
        string text,
        double fontSize,
        Typeface typeface,
        Brush foreground,
        double maxWidth = 0,
        int maxLines = 1)
    {
        var ft = new FormattedText(
            text,
            CultureInfo.CurrentUICulture,
            FlowDirection.LeftToRight,
            typeface,
            fontSize,
            foreground,
            1.0);
        if (maxWidth > 0)
        {
            ft.MaxTextWidth = maxWidth;
            ft.MaxLineCount = maxLines;
            ft.Trimming = TextTrimming.CharacterEllipsis;
        }
        return ft;
    }

    private static SolidColorBrush FreezeBrush(byte r, byte g, byte b, byte a = 255)
    {
        var br = new SolidColorBrush(Color.FromArgb(a, r, g, b));
        br.Freeze();
        return br;
    }
}
