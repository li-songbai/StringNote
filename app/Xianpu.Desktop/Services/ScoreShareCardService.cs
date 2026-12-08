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

        var qrBitmap = RenderCrushedSharpQrBitmap(matrix, targetPixels: 368);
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
        var canvasBg = FreezeBrush(244, 244, 245);      // #F4F4F5
        var cardBg = Brushes.White;
        var borderBrush = FreezeBrush(228, 228, 231);   // #E4E4E7
        var softBg = FreezeBrush(250, 250, 250);        // #FAFAFA
        var pineBrush = FreezeBrush(35, 107, 70);       // #236B46
        var pineHover = FreezeBrush(27, 84, 55);        // #1B5437
        var pineSoft = FreezeBrush(238, 246, 241);      // #EEF6F1
        var pineBorder = FreezeBrush(197, 224, 207);    // #C5E0CF
        var inkBrush = FreezeBrush(24, 24, 27);         // #18181B
        var bodyBrush = FreezeBrush(63, 63, 70);        // #3F3F46
        var mutedBrush = FreezeBrush(113, 113, 122);    // #71717A
        var pillBg = FreezeBrush(244, 244, 245);        // #F4F4F5

        var visual = new DrawingVisual();
        RenderOptions.SetBitmapScalingMode(visual, BitmapScalingMode.NearestNeighbor);

        using (var dc = visual.RenderOpen())
        {
            // Outer studio canvas
            dc.DrawRectangle(canvasBg, null, new Rect(0, 0, CardWidth, CardHeight));

            // Main rounded white card
            var cardRect = new Rect(24, 24, CardWidth - 48, CardHeight - 48);
            dc.DrawRoundedRectangle(cardBg, new Pen(borderBrush, 1.2), cardRect, 18, 18);

            // Top pine green accent hairline clipped inside top
            dc.PushClip(new RectangleGeometry(cardRect, 18, 18));
            dc.DrawRectangle(pineBrush, null, new Rect(cardRect.Left, cardRect.Top, cardRect.Width, 5));
            dc.Pop();

            // ── Left Content Column ──
            const double leftX = 62;
            const double leftMaxW = 540;
            var y = 60.0;

            // Brand badge + Category badge
            var brandFt = MakeText("弦笺 · StringNote", 13.5, UiBold, pineBrush);
            var brandW = brandFt.Width + 24;
            dc.DrawRoundedRectangle(pineSoft, new Pen(pineBorder, 1), new Rect(leftX, y, brandW, 28), 14, 14);
            dc.DrawText(brandFt, new Point(leftX + 12, y + (28 - brandFt.Height) / 2));

            var catText = string.IsNullOrWhiteSpace(song.Category) ? LibraryData.CategoryVocal : song.Category.Trim();
            var catFt = MakeText(catText, 12.5, UiSemiBold, bodyBrush);
            var catX = leftX + brandW + 10;
            dc.DrawRoundedRectangle(pillBg, new Pen(borderBrush, 1), new Rect(catX, y + 1, catFt.Width + 20, 26), 13, 13);
            dc.DrawText(catFt, new Point(catX + 10, y + 1 + (26 - catFt.Height) / 2));

            y += 46;

            // Song Title
            var title = string.IsNullOrWhiteSpace(song.Title) ? "未命名曲谱" : song.Title.Trim();
            var titleFt = MakeText(title, 33, UiBold, inkBrush, maxWidth: leftMaxW, maxLines: 2);
            dc.DrawText(titleFt, new Point(leftX, y));
            y += titleFt.Height + 6;

            // Artist
            var artist = string.IsNullOrWhiteSpace(song.Artist) ? "弦笺吉他曲谱分享" : song.Artist.Trim();
            var artistFt = MakeText(artist, 16.5, UiSemiBold, mutedBrush, maxWidth: leftMaxW, maxLines: 1);
            dc.DrawText(artistFt, new Point(leftX, y));
            y += artistFt.Height + 16;

            // Meta Chips (Key, Capo, BPM, Stats)
            var metaChips = new List<string>();
            var keyLabel = string.IsNullOrWhiteSpace(song.SelectedKey) ? "C" : song.SelectedKey.Trim();
            metaChips.Add($"{keyLabel} 调");
            if (!string.IsNullOrWhiteSpace(song.Capo))
                metaChips.Add($"Capo {song.Capo.Trim()}");
            if (song.Bpm > 0)
                metaChips.Add($"{song.Bpm} BPM");

            var tabBars = song.TabSections?.Sum(s => s.Bars?.Count ?? 0) ?? 0;
            if (song.Lines?.Count > 0 && tabBars > 0)
                metaChips.Add($"{song.Lines.Count} 句 · {tabBars} 小节 TAB");
            else if (song.Lines?.Count > 0)
                metaChips.Add($"{song.Lines.Count} 句弹唱谱");
            else if (tabBars > 0)
                metaChips.Add($"{tabBars} 小节六线谱");

            var chipX = leftX;
            foreach (var chip in metaChips)
            {
                var cft = MakeText(chip, 13, UiSemiBold, bodyBrush);
                var cw = cft.Width + 20;
                if (chipX + cw > leftX + leftMaxW) break;
                dc.DrawRoundedRectangle(pillBg, new Pen(borderBrush, 1), new Rect(chipX, y, cw, 28), 8, 8);
                dc.DrawText(cft, new Point(chipX + 10, y + (28 - cft.Height) / 2));
                chipX += cw + 8;
            }
            y += 42;

            // Musical Preview Box (Chords + Lyric/TAB snippet)
            var previewBottom = CardHeight - 76.0;
            var previewHeight = Math.Max(92, previewBottom - y);
            var previewRect = new Rect(leftX, y, leftMaxW, previewHeight);
            dc.DrawRoundedRectangle(softBg, new Pen(borderBrush, 1), previewRect, 12, 12);

            var py = y + 14;
            var uniqueChords = ExtractPreviewChords(song, maxCount: 8);
            if (uniqueChords.Count > 0)
            {
                var cx = leftX + 16;
                var lbl = MakeText("常用和弦", 12, UiSemiBold, mutedBrush);
                dc.DrawText(lbl, new Point(cx, py + 4));
                cx += lbl.Width + 10;

                foreach (var ch in uniqueChords)
                {
                    var chFt = MakeText(ch, 13, MonoSemiBold, pineHover);
                    var chw = chFt.Width + 14;
                    if (cx + chw > previewRect.Right - 14) break;
                    dc.DrawRoundedRectangle(pineSoft, new Pen(pineBorder, 0.8), new Rect(cx, py, chw, 24), 6, 6);
                    dc.DrawText(chFt, new Point(cx + 7, py + (24 - chFt.Height) / 2));
                    cx += chw + 6;
                }
                py += 34;
            }

            // Lyric or TAB preview lines (up to 5 lines to fill preview box gracefully)
            var previewLines = ExtractPreviewTextLines(song, maxLines: 5);
            foreach (var pl in previewLines)
            {
                if (py + 22 > previewRect.Bottom - 10) break;
                var lft = MakeText(pl, 14, UiTypeface, bodyBrush, maxWidth: leftMaxW - 32, maxLines: 1);
                dc.DrawText(lft, new Point(leftX + 16, py));
                py += lft.Height + 7;
            }

            // Bottom hint
            var hintFt = MakeText("微信直接发普通图（免勾原图）· 复制图片回弦笺 Ctrl+V 或拖入窗口秒导入", 12.5, UiTypeface, mutedBrush, maxWidth: leftMaxW + 20, maxLines: 1);
            dc.DrawText(hintFt, new Point(leftX, CardHeight - 58));

            // ── Vertical Subtle Divider ──
            dc.DrawLine(new Pen(borderBrush, 1), new Point(628, 56), new Point(628, CardHeight - 56));

            // ── Right QR Panel ──
            var qrFrameRect = new Rect(654, 54, 374, 432);
            dc.DrawRoundedRectangle(Brushes.White, new Pen(borderBrush, 1.2), qrFrameRect, 14, 14);

            // Center crisp 1:1 integer-scaled QR image inside upper square (never downscale!)
            var drawSize = (double)qrBitmap.PixelWidth;
            var qrLeft = Math.Round(qrFrameRect.Left + (qrFrameRect.Width - drawSize) / 2.0);
            var qrTop = Math.Round(qrFrameRect.Top + 6 + (370 - drawSize) / 2.0);
            dc.DrawImage(qrBitmap, new Rect(qrLeft, qrTop, drawSize, drawSize));

            // QR Caption
            var ecTag = ecLevel == ErrorCorrectionLevel.M ? "容错M" : "容错L";
            var qrCap = MakeText($"弦笺曲谱码 · v2 ({payloadBytes} B · {ecTag})", 13, UiSemiBold, inkBrush);
            dc.DrawText(qrCap, new Point(qrFrameRect.Left + (qrFrameRect.Width - qrCap.Width) / 2.0, qrFrameRect.Bottom - 52));

            var qrSub = MakeText("支持拖入图片 / 截图粘贴自动识别导入", 11.5, UiTypeface, mutedBrush);
            dc.DrawText(qrSub, new Point(qrFrameRect.Left + (qrFrameRect.Width - qrSub.Width) / 2.0, qrFrameRect.Bottom - 30));
        }

        var rtb = new RenderTargetBitmap(CardWidth, CardHeight, 96, 96, PixelFormats.Pbgra32);
        rtb.Render(visual);
        return rtb;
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

    private static SolidColorBrush FreezeBrush(byte r, byte g, byte b)
    {
        var br = new SolidColorBrush(Color.FromRgb(r, g, b));
        br.Freeze();
        return br;
    }
}
