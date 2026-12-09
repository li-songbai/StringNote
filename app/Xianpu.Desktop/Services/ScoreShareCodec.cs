using System.Buffers.Binary;
using System.Collections.ObjectModel;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Zero-backend score sharing codec for StringNote (弦笺):
/// 1. High-compression binary v2 payload (columnar lyrics/TAB + chord dictionary + bar deduplication
///    + adaptive GB18030/UTF-8 + Brotli SmallestSize + CRC32).
/// 2. "隐形弦笺口令" stealth share message: packs v2 bytes 1:1 into invisible Unicode Variation
///    Selectors (VS1–VS256: U+FE00..U+FE0F &amp; U+E0100..U+E01EF) inside a clean 2-line WeChat/QQ
///    message with zero visible gibberish.
/// 3. Compact visible v2 token (XIANPU://v2/...) for QR share cards &amp; plain-text fallback,
///    plus 100% backward compatibility with legacy v1 tokens (XIANPU://v1/...).
/// 4. Invisible PNG tEXt metadata chunk ("StringNoteScore") embedded into exported HD score PNGs
///    and share card PNGs.
/// </summary>
public static class ScoreShareCodec
{
    public const string TokenPrefix = "XIANPU://v1/";
    public const string TokenPrefixV2 = "XIANPU://v2/";
    private const string StealthFingerprintPrefix = "XIANPU://stealth/";
    private const string PngChunkKeyword = "StringNoteScore";
    private const int MaxCompressedBytes = 256 * 1024;
    private const int MaxDecompressedBytes = 2 * 1024 * 1024;

    private const byte Magic0 = (byte)'X';
    private const byte Magic1 = (byte)'P';
    private const byte Version2 = 0x02;
    private const byte VersionWithExtendedTab = 0x03;
    private const byte VersionWithTabExpression = 0x04;
    private const byte VersionWithTabTimingAndTuning = 0x05;
    private const byte FlagGb18030 = 0x80;

    private static readonly byte[] PngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    private static readonly JsonSerializerOptions CompactJsonOptions = new()
    {
        WriteIndented = false,
        PropertyNameCaseInsensitive = true,
        IgnoreReadOnlyProperties = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault,
        Converters = { new JsonStringEnumConverter() }
    };

    private static readonly uint[] Crc32Table = BuildCrc32Table();

    private static readonly Lazy<Encoding?> Gb18030Encoding = new(() =>
    {
        try
        {
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            return Encoding.GetEncoding("GB18030");
        }
        catch
        {
            return null;
        }
    });

    // ─── Public Share Formatters & Encoders ──────────────────────────────────────────

    /// <summary>
    /// Encodes a song into a legacy v1 visible token (XIANPU://v1/...) for backward compatibility.
    /// </summary>
    public static string EncodeSongToToken(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var clean = CreateCleanSongSnapshot(song);
        var jsonBytes = JsonSerializer.SerializeToUtf8Bytes(clean, CompactJsonOptions);
        var compressed = BrotliCompress(jsonBytes);
        return TokenPrefix + ToBase64Url(compressed);
    }

    /// <summary>
    /// Encodes a song into a compact v2 visible token (XIANPU://v2/...) using columnar binary packing,
    /// adaptive GB18030/UTF-8 text encoding, Brotli SmallestSize compression, and CRC32 verification.
    /// Typically 42%–70% shorter than v1 and ideal for QR share cards &amp; plain-text fallback.
    /// </summary>
    public static string EncodeSongToCompactToken(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var envelope = EncodeSongPayloadV2(song);
        return TokenPrefixV2 + ToBase64Url(envelope);
    }

    /// <summary>
    /// Formats a clean 2-line WeChat/QQ share message carrying the entire v2 compressed song invisibly
    /// inside Unicode Variation Selectors (VS1–VS256) attached to the guitar glyph.
    /// </summary>
    public static string FormatStealthShareMessage(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var header = BuildShareHeader(song);
        var envelope = EncodeSongPayloadV2(song);
        var hidden = EncodeBytesToVariationSelectors(envelope);
        return $"{header}「🎸{hidden}」\r\n复制整条消息，打开「弦笺 StringNote」即可一键导入";
    }

    /// <summary>
    /// Formats a plain-text visible v2 share message (XIANPU://v2/...) as a compact fallback for
    /// platforms that strip invisible Unicode variation selectors.
    /// </summary>
    public static string FormatVisibleShareMessage(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var header = BuildShareHeader(song);
        var token = EncodeSongToCompactToken(song);
        return $"{header}\r\n复制整段打开「弦笺 StringNote」即可一键导入：\r\n{token}";
    }

    /// <summary>
    /// Formats the legacy v1 visible share message (preserved for compatibility with existing callers/tests).
    /// </summary>
    public static string FormatShareMessage(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var header = BuildShareHeader(song);
        var token = EncodeSongToToken(song);
        return $"{header}\r\n复制整段打开「弦笺 StringNote」即可一键导入：\r\n{token}";
    }

    private static string BuildShareHeader(SongModel song)
    {
        var title = string.IsNullOrWhiteSpace(song.Title) ? "未命名曲谱" : song.Title.Trim();
        var artist = string.IsNullOrWhiteSpace(song.Artist) ? "" : $"{song.Artist.Trim()} ";
        var metaParts = new List<string>();
        if (!string.IsNullOrWhiteSpace(song.SelectedKey))
            metaParts.Add($"{song.SelectedKey}调");
        if (!string.IsNullOrWhiteSpace(song.Capo))
            metaParts.Add($"Capo {song.Capo}");
        if (!string.IsNullOrWhiteSpace(song.Category))
            metaParts.Add(song.Category.Trim());
        var meta = metaParts.Count > 0 ? $"（{string.Join(" · ", metaParts)}）" : "";
        return $"【弦笺曲谱】{artist}《{title}》{meta}";
    }

    // ─── Unified Extraction & Decoding (Stealth VS → v2 → v1) ───────────────────────

    public static bool TryExtractToken(string? text, out string token)
    {
        token = string.Empty;
        if (string.IsNullOrWhiteSpace(text))
            return false;

        // 1. Stealth Unicode Variation Selector payload (highest priority)
        if (TryExtractStealthEnvelope(text, out var stealthEnvelope))
        {
            token = StealthFingerprintPrefix + ToBase64Url(stealthEnvelope);
            return true;
        }

        // 2. Compact visible v2 token (XIANPU://v2/...)
        if (TryExtractPrefixedBase64Token(text, TokenPrefixV2, out token))
            return true;

        // 3. Legacy visible v1 token (XIANPU://v1/...)
        if (TryExtractPrefixedBase64Token(text, TokenPrefix, out token))
            return true;

        return false;
    }

    public static bool TryDecodeSongFromText(string? text, out SongModel? song, out string? error)
    {
        song = null;
        error = null;
        if (string.IsNullOrWhiteSpace(text))
        {
            error = "未检测到有效的弦笺口令（支持隐形口令、XIANPU://v2/... 或 XIANPU://v1/...）。";
            return false;
        }

        // 1. Stealth Unicode Variation Selector payload
        if (TryExtractStealthEnvelope(text, out var stealthEnvelope))
            return TryDecodeSongPayloadV2(stealthEnvelope, out song, out error);

        // 2. Compact visible v2 token
        if (TryExtractPrefixedBase64Token(text, TokenPrefixV2, out var v2Token))
        {
            try
            {
                var envelope = FromBase64Url(v2Token[TokenPrefixV2.Length..]);
                return TryDecodeSongPayloadV2(envelope, out song, out error);
            }
            catch (FormatException)
            {
                error = "弦笺 v2 口令格式损坏，请确认已完整复制整段口令。";
                return false;
            }
        }

        // 3. Legacy visible v1 token
        if (TryExtractPrefixedBase64Token(text, TokenPrefix, out var v1Token))
            return TryDecodeV1Token(v1Token, out song, out error);

        // Check if text contained partial variation selectors (likely stripped/truncated by platform)
        if (ContainsAnyVariationSelectorRun(text, minLength: 4))
        {
            error = "检测到隐形口令但数据不完整（可能未复制整条消息，或被当前平台截断）。请让好友使用「曲谱名片卡」或「纯文本备用口令」。";
            return false;
        }

        error = "未检测到有效的弦笺口令（支持隐形口令、XIANPU://v2/... 或 XIANPU://v1/...）。";
        return false;
    }

    private static bool TryExtractPrefixedBase64Token(string text, string prefix, out string token)
    {
        token = string.Empty;
        var start = text.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
        if (start < 0)
            return false;

        var payloadStart = start + prefix.Length;
        var sb = new StringBuilder(Math.Min(4096, text.Length - payloadStart));
        var consecutiveNewlines = 0;
        for (var i = payloadStart; i < text.Length; i++)
        {
            var ch = text[i];
            if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_')
            {
                sb.Append(ch);
                consecutiveNewlines = 0;
            }
            else if (ch == '\r' || ch == '\n')
            {
                consecutiveNewlines++;
                if (consecutiveNewlines > 2)
                    break;
            }
            else if (ch == ' ' || ch == '\t')
            {
                if (sb.Length > 0)
                    break;
            }
            else
            {
                break;
            }
        }

        if (sb.Length < 12)
            return false;

        token = prefix + sb;
        return true;
    }

    private static bool TryDecodeV1Token(string token, out SongModel? song, out string? error)
    {
        song = null;
        error = null;
        try
        {
            var payload = token[TokenPrefix.Length..];
            var compressed = FromBase64Url(payload);
            if (compressed.Length == 0 || compressed.Length > MaxCompressedBytes)
            {
                error = "口令数据长度异常，可能复制不完整。";
                return false;
            }

            if (!TryBrotliDecompress(compressed, out var rawBytes, out error))
                return false;

            var parsed = JsonSerializer.Deserialize<SongModel>(rawBytes, CompactJsonOptions);
            if (parsed is null)
            {
                error = "口令解析结果为空。";
                return false;
            }

            FinalizeDecodedSong(parsed);
            song = parsed;
            return true;
        }
        catch (Exception ex) when (ex is FormatException or InvalidDataException or JsonException or IOException)
        {
            error = "弦笺口令解析失败，请确认已完整复制整段口令。";
            return false;
        }
    }

    // ─── Unicode Variation Selector (VS1–VS256) Stealth Layer ────────────────────────

    /// <summary>
    /// Maps each byte 1:1 to an invisible Unicode Variation Selector:
    /// 0..15 → U+FE00..U+FE0F, 16..255 → U+E0100..U+E01EF.
    /// </summary>
    public static string EncodeBytesToVariationSelectors(ReadOnlySpan<byte> bytes)
    {
        var sb = new StringBuilder(bytes.Length * 2);
        foreach (var b in bytes)
        {
            if (b < 16)
                sb.Append((char)(0xFE00 + b));
            else
                sb.Append(char.ConvertFromUtf32(0xE0100 + (b - 16)));
        }
        return sb.ToString();
    }

    private static bool TryExtractStealthEnvelope(string text, out byte[] envelope)
    {
        envelope = [];
        var run = new List<byte>();

        for (var i = 0; i < text.Length; i++)
        {
            int codePoint;
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                codePoint = char.ConvertToUtf32(text[i], text[i + 1]);
                i++;
            }
            else
            {
                codePoint = text[i];
            }

            if (codePoint >= 0xFE00 && codePoint <= 0xFE0F)
            {
                run.Add((byte)(codePoint - 0xFE00));
            }
            else if (codePoint >= 0xE0100 && codePoint <= 0xE01EF)
            {
                run.Add((byte)(codePoint - 0xE0100 + 16));
            }
            else
            {
                if (TryValidateStealthRun(run, out envelope))
                    return true;
                run.Clear();
            }
        }

        return TryValidateStealthRun(run, out envelope);
    }

    private static bool TryValidateStealthRun(List<byte> run, out byte[] envelope)
    {
        envelope = [];
        if (run.Count < 10)
            return false;

        // Allow up to 2 leading carrier selectors (e.g. an emoji's own U+FE0F) before our "XP" magic
        var maxOffset = Math.Min(2, run.Count - 10);
        for (var offset = 0; offset <= maxOffset; offset++)
        {
            if (run[offset] != Magic0 || run[offset + 1] != Magic1)
                continue;

            var candidate = offset == 0 ? run.ToArray() : run.GetRange(offset, run.Count - offset).ToArray();
            if (VerifyV2EnvelopeCrc(candidate))
            {
                envelope = candidate;
                return true;
            }
        }

        return false;
    }

    private static bool ContainsAnyVariationSelectorRun(string text, int minLength)
    {
        var count = 0;
        for (var i = 0; i < text.Length; i++)
        {
            int cp;
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                cp = char.ConvertToUtf32(text[i], text[i + 1]);
                i++;
            }
            else
            {
                cp = text[i];
            }

            if ((cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0xE0100 && cp <= 0xE01EF))
            {
                if (++count >= minLength) return true;
            }
            else
            {
                count = 0;
            }
        }
        return false;
    }

    // ─── Binary v2 Columnar Codec (Adaptive GB18030/UTF-8 + Brotli + CRC32) ──────────

    public static byte[] EncodeSongPayloadV2(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var clean = CreateCleanSongSnapshot(song);

        var hasTabTimingAndTuning = clean.TabSections.Any(section =>
            TabPainter.IsValidOpenStringMidi(section.OpenStringMidi) || section.Bars.Any(bar => bar.PickupTicks is > 0));
        var utf8Raw = SerializeBinaryV2(clean, Encoding.UTF8, hasTabTimingAndTuning);
        var utf8Compressed = BrotliCompress(utf8Raw);

        var bestCompressed = utf8Compressed;
        var useGb18030 = false;

        // Try GB18030 for CJK-heavy songs (~10–15% smaller on Chinese lyrics, lossless for full Unicode)
        var gb = Gb18030Encoding.Value;
        if (gb is not null && HasNonAsciiText(clean))
        {
            var gbRaw = SerializeBinaryV2(clean, gb, hasTabTimingAndTuning);
            var gbCompressed = BrotliCompress(gbRaw);
            if (gbCompressed.Length < bestCompressed.Length)
            {
                bestCompressed = gbCompressed;
                useGb18030 = true;
            }
        }

        var envelope = new byte[3 + bestCompressed.Length + 4];
        envelope[0] = Magic0;
        envelope[1] = Magic1;
        var version = hasTabTimingAndTuning ? VersionWithTabTimingAndTuning
            : clean.TabSections.Any(section => (section.Bars ?? []).Any(HasTabExpression))
            ? VersionWithTabExpression : clean.TabSections.Any(section => section.ColumnsPerBar > 48 ||
            (section.Bars ?? []).Any(bar => bar.TimeSignature is not null || bar.ColumnCount > 48 ||
                (bar.ColumnMetas ?? []).Any(meta => meta.Duration == TabDuration.SixtyFourth)))
            ? VersionWithExtendedTab : Version2;
        envelope[2] = (byte)(version | (useGb18030 ? FlagGb18030 : 0));
        Buffer.BlockCopy(bestCompressed, 0, envelope, 3, bestCompressed.Length);

        var crc = ComputeCrc32(envelope.AsSpan(0, 3 + bestCompressed.Length));
        BinaryPrimitives.WriteUInt32BigEndian(envelope.AsSpan(3 + bestCompressed.Length, 4), crc);
        return envelope;
    }

    public static bool TryDecodeSongPayloadV2(byte[] envelope, out SongModel? song, out string? error)
    {
        song = null;
        error = null;

        if (envelope is null || envelope.Length < 10 || envelope.Length > MaxCompressedBytes)
        {
            error = "弦笺 v2 口令数据长度异常，可能复制不完整。";
            return false;
        }

        if (envelope[0] != Magic0 || envelope[1] != Magic1)
        {
            error = "弦笺口令头部标识无效。";
            return false;
        }

        var version = (byte)(envelope[2] & 0x7F);
        if (version is not (Version2 or VersionWithExtendedTab or VersionWithTabExpression or VersionWithTabTimingAndTuning))
        {
            error = $"不支持的弦笺口令版本（v{version}），请升级到最新版弦笺。";
            return false;
        }

        if (!VerifyV2EnvelopeCrc(envelope))
        {
            error = "弦笺口令校验失败，内容可能被截断或损坏。";
            return false;
        }

        var useGb18030 = (envelope[2] & FlagGb18030) != 0;
        var textEncoding = useGb18030 ? Gb18030Encoding.Value : Encoding.UTF8;
        if (textEncoding is null)
        {
            error = "当前系统缺少 GB18030 编码支持，无法解析此口令。";
            return false;
        }

        var compressedLen = envelope.Length - 7;
        var compressed = new byte[compressedLen];
        Buffer.BlockCopy(envelope, 3, compressed, 0, compressedLen);

        if (!TryBrotliDecompress(compressed, out var rawBytes, out error))
            return false;

        try
        {
            var parsed = DeserializeBinaryV2(rawBytes, textEncoding, version);
            FinalizeDecodedSong(parsed);
            song = parsed;
            return true;
        }
        catch (Exception ex) when (ex is EndOfStreamException or InvalidDataException or FormatException or ArgumentOutOfRangeException)
        {
            error = "弦笺 v2 口令结构解析失败，请确认口令完整无损。";
            return false;
        }
    }

    private static bool VerifyV2EnvelopeCrc(byte[] envelope)
    {
        if (envelope.Length < 10 || envelope[0] != Magic0 || envelope[1] != Magic1)
            return false;
        var dataLen = envelope.Length - 4;
        var expected = BinaryPrimitives.ReadUInt32BigEndian(envelope.AsSpan(dataLen, 4));
        var actual = ComputeCrc32(envelope.AsSpan(0, dataLen));
        return expected == actual;
    }

    private static byte[] SerializeBinaryV2(SongModel song, Encoding textEnc, bool hasTabTimingAndTuning)
    {
        using var ms = new MemoryStream(1024);
        using var w = new BinaryWriter(ms, Encoding.UTF8, leaveOpen: true);

        // Header flags
        var hasOrigKey = !string.IsNullOrEmpty(song.OriginalKey) && !string.Equals(song.OriginalKey, song.SelectedKey, StringComparison.Ordinal);
        var hasCapo = !string.IsNullOrEmpty(song.Capo);
        var hasBpm = song.Bpm > 0;
        var displayCode = EncodeDisplayMode(song.ChordDisplayMode); // 0=name, 1=diagram, 2=first_diagram, 3=custom
        var colMode = Math.Clamp(song.ColumnMode, 0, 2);

        byte headerFlags = 0;
        if (hasOrigKey) headerFlags |= 0x01;
        if (hasCapo) headerFlags |= 0x02;
        if (hasBpm) headerFlags |= 0x04;
        if (song.ShowChordGuide) headerFlags |= 0x08;
        if (!song.ShowTabSections) headerFlags |= 0x10; // default is true
        headerFlags |= (byte)((colMode & 0x03) << 5);
        if (displayCode != 0) headerFlags |= 0x80;

        w.Write(headerFlags);
        if (displayCode != 0)
        {
            w.Write(displayCode);
            if (displayCode == 3)
                WriteStr(w, song.ChordDisplayMode, textEnc);
        }

        WriteStr(w, song.Title, textEnc);
        WriteStr(w, song.Artist, textEnc);
        WriteStr(w, song.SelectedKey, textEnc);
        if (hasOrigKey) WriteStr(w, song.OriginalKey, textEnc);
        if (hasCapo) WriteStr(w, song.Capo, textEnc);
        if (hasBpm) WriteVarUInt(w, (uint)song.Bpm);

        var catIdx = EncodeCategoryIndex(song.Category);
        w.Write(catIdx);
        if (catIdx == 255)
            WriteStr(w, song.Category, textEnc);

        // ── Columnar Lyrics Section ──
        var lines = song.Lines;
        WriteVarUInt(w, (uint)lines.Count);
        if (lines.Count > 0)
        {
            var hasEmbeddedNewline = lines.Any(l => (l.Text ?? "").Contains('\n'));
            w.Write((byte)(hasEmbeddedNewline ? 1 : 0));
            if (!hasEmbeddedNewline)
            {
                var joined = string.Join('\n', lines.Select(l => l.Text ?? string.Empty));
                WriteStr(w, joined, textEnc);
            }
            else
            {
                foreach (var l in lines)
                    WriteStr(w, l.Text ?? string.Empty, textEnc);
            }

            // Sparse PartTitle entries
            var partEntries = new List<(int Idx, string Title)>();
            var repeatEntries = new List<(int Idx, int Repeat)>();
            var refLineIndices = new List<int>();
            var altLyricEntries = new List<(int Idx, List<string> Alts)>();

            for (var i = 0; i < lines.Count; i++)
            {
                var l = lines[i];
                if (!string.IsNullOrEmpty(l.PartTitle))
                    partEntries.Add((i, l.PartTitle));
                if (l.RepeatCount != 1)
                    repeatEntries.Add((i, l.RepeatCount));
                if (l.IsReferenceLine)
                    refLineIndices.Add(i);
                if (l.AltLyrics is { Count: > 0 })
                    altLyricEntries.Add((i, l.AltLyrics));
            }

            WriteVarUInt(w, (uint)partEntries.Count);
            var prevIdx = 0;
            foreach (var (idx, pt) in partEntries)
            {
                WriteVarUInt(w, (uint)(idx - prevIdx));
                prevIdx = idx;
                WriteStr(w, pt, textEnc);
            }

            WriteVarUInt(w, (uint)repeatEntries.Count);
            prevIdx = 0;
            foreach (var (idx, rep) in repeatEntries)
            {
                WriteVarUInt(w, (uint)(idx - prevIdx));
                prevIdx = idx;
                WriteVarInt(w, rep);
            }

            WriteVarUInt(w, (uint)refLineIndices.Count);
            prevIdx = 0;
            foreach (var idx in refLineIndices)
            {
                WriteVarUInt(w, (uint)(idx - prevIdx));
                prevIdx = idx;
            }

            WriteVarUInt(w, (uint)altLyricEntries.Count);
            prevIdx = 0;
            foreach (var (idx, alts) in altLyricEntries)
            {
                WriteVarUInt(w, (uint)(idx - prevIdx));
                prevIdx = idx;
                WriteVarUInt(w, (uint)alts.Count);
                foreach (var alt in alts)
                    WriteStr(w, alt ?? string.Empty, textEnc);
            }

            // Chord dictionary: unique (Name, ShapeId) pairs stored once
            var chordDict = new List<(string Name, string ShapeId)>();
            var chordMap = new Dictionary<(string Name, string ShapeId), int>();
            foreach (var l in lines)
            {
                if (l.Chords is null) continue;
                foreach (var c in l.Chords)
                {
                    var key = (c.Name ?? string.Empty, c.ShapeId ?? string.Empty);
                    if (!chordMap.ContainsKey(key))
                    {
                        chordMap[key] = chordDict.Count;
                        chordDict.Add(key);
                    }
                }
            }

            WriteVarUInt(w, (uint)chordDict.Count);
            foreach (var (name, shapeId) in chordDict)
            {
                if (string.IsNullOrEmpty(shapeId))
                    WriteStr(w, name, textEnc);
                else
                    WriteStr(w, name + "\t" + shapeId, textEnc);
            }

            // Columnar chord counts + chord indices + delta positions/beforeChar
            foreach (var l in lines)
                WriteVarUInt(w, (uint)(l.Chords?.Count ?? 0));

            foreach (var l in lines)
            {
                if (l.Chords is null) continue;
                foreach (var c in l.Chords)
                {
                    var idx = chordMap[(c.Name ?? string.Empty, c.ShapeId ?? string.Empty)];
                    WriteVarUInt(w, (uint)idx);
                }
            }

            foreach (var l in lines)
            {
                if (l.Chords is null) continue;
                var prevPos = 0;
                foreach (var c in l.Chords)
                {
                    var delta = c.Position - prevPos;
                    prevPos = c.Position;
                    var zz = ZigZagEncode(delta);
                    WriteVarUInt(w, (zz << 1) | (c.BeforeChar ? 1u : 0u));
                }
            }
        }

        // ── Columnar TAB Sections (with per-section identical-bar deduplication) ──
        var secs = song.TabSections;
        WriteVarUInt(w, (uint)secs.Count);
        foreach (var sec in secs)
        {
            byte secFlags = (byte)((int)sec.Kind & 0x03);
            if (!string.Equals(sec.TimeSignature, "4/4", StringComparison.Ordinal)) secFlags |= 0x04;
            if (sec.ColumnsPerBar != 8) secFlags |= 0x08;
            if (!sec.ShowRhythmStems) secFlags |= 0x10;
            if (sec.InsertAfterLineIndex != -1) secFlags |= 0x20;
            var bars = sec.Bars ?? [];
            var hasBarMeters = bars.Any(bar => bar.TimeSignature is not null);
            if (hasBarMeters) secFlags |= 0x40;
            var hasExpression = bars.Any(HasTabExpression);
            if (hasExpression) secFlags |= 0x80;

            w.Write(secFlags);
            WriteStr(w, sec.Title ?? string.Empty, textEnc);
            if ((secFlags & 0x20) != 0) WriteVarInt(w, sec.InsertAfterLineIndex);
            if ((secFlags & 0x04) != 0) WriteStr(w, sec.TimeSignature ?? "4/4", textEnc);
            if ((secFlags & 0x08) != 0) WriteVarUInt(w, (uint)Math.Max(1, sec.ColumnsPerBar));

            WriteVarUInt(w, (uint)bars.Count);

            var seenBars = new Dictionary<string, int>(StringComparer.Ordinal);
            for (var bi = 0; bi < bars.Count; bi++)
            {
                var barBytes = SerializeTabBarV2(bars[bi], sec.ColumnsPerBar, textEnc, hasBarMeters, hasExpression);
                var sig = Convert.ToBase64String(barBytes);
                if (seenBars.TryGetValue(sig, out var prevBarIndex))
                {
                    w.Write((byte)0x80); // Back-reference to identical earlier bar
                    WriteVarUInt(w, (uint)prevBarIndex);
                }
                else
                {
                    seenBars[sig] = bi;
                    w.Write(barBytes);
                }
            }
        }

        // Append timing separately so bar deduplication retains its existing format.
        if (hasTabTimingAndTuning)
        {
            foreach (var section in song.TabSections)
            {
                var tuning = TabPainter.IsValidOpenStringMidi(section.OpenStringMidi) ? section.OpenStringMidi : null;
                var hasPickup = section.Bars.Any(bar => bar.PickupTicks is > 0);
                w.Write((byte)((tuning is null ? 0 : 1) | (hasPickup ? 2 : 0)));
                if (tuning is not null)
                    foreach (var note in tuning)
                        w.Write((byte)note);
                if (hasPickup)
                    foreach (var bar in section.Bars)
                        WriteVarUInt(w, (uint)Math.Max(0, bar.PickupTicks ?? 0));
            }
        }

        w.Flush();
        return ms.ToArray();
    }

    private static bool HasTabExpression(TabBar bar) =>
        !string.IsNullOrWhiteSpace(bar.Marker) || (bar.Notes ?? []).Any(note => note.BendCurve is { Length: > 0 });

    private static byte[] SerializeTabBarV2(TabBar bar, int sectionCols, Encoding textEnc, bool hasBarMeters, bool hasExpression)
    {
        using var ms = new MemoryStream(128);
        using var w = new BinaryWriter(ms, Encoding.UTF8, leaveOpen: true);

        byte bFlags = 0; // bit 7 is always 0 for inline bar (0x80 means repeat reference)
        if (bar.ColumnCount != sectionCols) bFlags |= 0x01;
        if (bar.RepeatStart) bFlags |= 0x02;
        if (bar.RepeatEnd) bFlags |= 0x04;
        if (bar.RepeatCount != 2) bFlags |= 0x08;
        if (bar.AlternateEnding != 0) bFlags |= 0x10;
        if (bar.ChordMarks is { Count: > 0 }) bFlags |= 0x20;
        if (bar.ColumnMetas is { Count: > 0 }) bFlags |= 0x40;

        w.Write(bFlags);
        if ((bFlags & 0x01) != 0) WriteVarUInt(w, (uint)Math.Max(1, bar.ColumnCount));
        if ((bFlags & 0x08) != 0) WriteVarInt(w, bar.RepeatCount);
        if ((bFlags & 0x10) != 0) WriteVarInt(w, bar.AlternateEnding);
        if (hasBarMeters) WriteStr(w, bar.TimeSignature ?? "", textEnc);

        // Columnar Notes
        var notes = bar.Notes ?? [];
        WriteVarUInt(w, (uint)notes.Count);
        if (notes.Count > 0)
        {
            // Stream 1: column deltas (ZigZag preserves exact note ordering)
            var prevCol = 0;
            foreach (var n in notes)
            {
                WriteVarInt(w, n.Column - prevCol);
                prevCol = n.Column;
            }

            // Stream 2: string indices
            foreach (var n in notes)
                w.Write((byte)Math.Clamp(n.StringIndex, 0, 15));

            // Stream 3: fret codes (0..24 numeric, 25='X', 26='x', 27=custom string)
            var customFrets = new List<string>();
            foreach (var n in notes)
            {
                var f = n.Fret ?? string.Empty;
                if (int.TryParse(f, out var num) && num >= 0 && num <= 24 && num.ToString() == f)
                    w.Write((byte)num);
                else if (f == "X")
                    w.Write((byte)25);
                else if (f == "x")
                    w.Write((byte)26);
                else
                {
                    w.Write((byte)27);
                    customFrets.Add(f);
                }
            }
            foreach (var cf in customFrets)
                WriteStr(w, cf, textEnc);

            // Stream 4: sparse note extras (link, technique, grace)
            var hasAnyExtras = notes.Any(n =>
                n.LinkToNext != TabLinkKind.None ||
                n.Technique != TabNoteTechnique.None ||
                !string.IsNullOrEmpty(n.GraceFret) ||
                n.GraceLink != TabLinkKind.None);

            w.Write((byte)(hasAnyExtras ? 1 : 0));
            if (hasAnyExtras)
            {
                var techList = new List<byte>();
                var graceList = new List<(byte Link, string Fret)>();
                foreach (var n in notes)
                {
                    byte mask = (byte)((int)n.LinkToNext & 0x07);
                    if (n.Technique != TabNoteTechnique.None)
                    {
                        mask |= 0x08;
                        techList.Add((byte)n.Technique);
                    }
                    if (!string.IsNullOrEmpty(n.GraceFret) || n.GraceLink != TabLinkKind.None)
                    {
                        mask |= 0x10;
                        graceList.Add(((byte)n.GraceLink, n.GraceFret ?? string.Empty));
                    }
                    w.Write(mask);
                }
                foreach (var t in techList)
                    w.Write(t);
                foreach (var (gLink, gFret) in graceList)
                {
                    w.Write(gLink);
                    WriteStr(w, gFret, textEnc);
                }
            }
        }

        // ChordMarks
        if ((bFlags & 0x20) != 0)
        {
            var marks = bar.ChordMarks!;
            WriteVarUInt(w, (uint)marks.Count);
            var prevCol = 0;
            foreach (var m in marks)
            {
                WriteVarInt(w, m.Column - prevCol);
                prevCol = m.Column;
                WriteStr(w, m.Text ?? string.Empty, textEnc);
            }
        }

        // Columnar ColumnMetas
        if ((bFlags & 0x40) != 0)
        {
            var metas = bar.ColumnMetas!;
            WriteVarUInt(w, (uint)metas.Count);

            var prevCol = 0;
            foreach (var m in metas)
            {
                WriteVarInt(w, m.Column - prevCol);
                prevCol = m.Column;
            }

            var durations = new List<byte>();
            var strums = new List<byte>();
            var tuplets = new List<int>();
            foreach (var m in metas)
            {
                byte mf = 0;
                if (m.Dotted) mf |= 0x01;
                if (m.IsRest) mf |= 0x02;
                if (m.PalmMute) mf |= 0x04;
                if (m.LetRing) mf |= 0x08;
                if (m.Accent) mf |= 0x10;
                if (m.Duration != TabDuration.Auto)
                {
                    mf |= 0x20;
                    durations.Add((byte)m.Duration);
                }
                if (m.Strum != TabStrumKind.None)
                {
                    mf |= 0x40;
                    strums.Add((byte)m.Strum);
                }
                if (m.TupletGroup != 0)
                {
                    mf |= 0x80;
                    tuplets.Add(m.TupletGroup);
                }
                w.Write(mf);
            }

            foreach (var d in durations) w.Write(d);
            foreach (var s in strums) w.Write(s);
            foreach (var t in tuplets) WriteVarInt(w, t);
        }

        if (hasExpression)
        {
            WriteStr(w, bar.Marker ?? "", textEnc);
            var bends = notes.Select((note, index) => (note.BendCurve, index))
                .Where(entry => entry.BendCurve is { Length: > 0 }).ToArray();
            WriteVarUInt(w, (uint)bends.Length);
            foreach (var (curve, index) in bends)
            {
                WriteVarUInt(w, (uint)index);
                var points = curve!.Take(64).ToArray();
                WriteVarUInt(w, (uint)points.Length);
                foreach (var point in points)
                {
                    w.Write(point.Position);
                    w.Write(point.Semitones);
                }
            }
        }

        w.Flush();
        return ms.ToArray();
    }

    private static SongModel DeserializeBinaryV2(byte[] rawBytes, Encoding textEnc, byte version)
    {
        using var ms = new MemoryStream(rawBytes, writable: false);
        using var r = new BinaryReader(ms, Encoding.UTF8, leaveOpen: true);

        var headerFlags = r.ReadByte();
        var chordDisplayMode = "name";
        if ((headerFlags & 0x80) != 0)
        {
            var displayCode = r.ReadByte();
            chordDisplayMode = displayCode switch
            {
                0 => "name",
                1 => "diagram",
                2 => "first-diagram",
                3 => ReadStr(r, textEnc),
                _ => "name"
            };
        }

        var title = ReadStr(r, textEnc);
        var artist = ReadStr(r, textEnc);
        var selectedKey = ReadStr(r, textEnc);
        var originalKey = (headerFlags & 0x01) != 0 ? ReadStr(r, textEnc) : selectedKey;
        var capo = (headerFlags & 0x02) != 0 ? ReadStr(r, textEnc) : string.Empty;
        var bpm = (headerFlags & 0x04) != 0 ? (int)ReadVarUInt(r) : 0;

        var catIdx = r.ReadByte();
        var category = catIdx switch
        {
            0 => LibraryData.CategoryVocal,
            1 => LibraryData.CategoryFingerstyle,
            2 => LibraryData.CategoryElectricSolo,
            255 => ReadStr(r, textEnc),
            _ => LibraryData.CategoryVocal
        };

        var song = new SongModel
        {
            Title = title,
            Artist = artist,
            OriginalKey = originalKey,
            SelectedKey = selectedKey,
            Capo = capo,
            Bpm = bpm,
            Category = category,
            ChordDisplayMode = chordDisplayMode,
            ColumnMode = (headerFlags >> 5) & 0x03,
            ShowChordGuide = (headerFlags & 0x08) != 0,
            ShowTabSections = (headerFlags & 0x10) == 0,
            Lines = [],
            TabSections = []
        };

        // ── Lyrics ──
        var lineCount = (int)ReadVarUInt(r);
        if (lineCount < 0 || lineCount > 50_000)
            throw new InvalidDataException("Invalid lyric line count.");

        if (lineCount > 0)
        {
            var hasEmbeddedNewline = r.ReadByte() != 0;
            var texts = new string[lineCount];
            if (!hasEmbeddedNewline)
            {
                var joined = ReadStr(r, textEnc);
                var split = joined.Split('\n');
                if (split.Length != lineCount)
                    throw new InvalidDataException("Lyric line count mismatch.");
                texts = split;
            }
            else
            {
                for (var i = 0; i < lineCount; i++)
                    texts[i] = ReadStr(r, textEnc);
            }

            var lineList = new List<LyricLine>(lineCount);
            for (var i = 0; i < lineCount; i++)
                lineList.Add(new LyricLine { Text = texts[i] });

            var partCount = (int)ReadVarUInt(r);
            var idx = 0;
            for (var i = 0; i < partCount; i++)
            {
                idx += (int)ReadVarUInt(r);
                lineList[idx].PartTitle = ReadStr(r, textEnc);
            }

            var repCount = (int)ReadVarUInt(r);
            idx = 0;
            for (var i = 0; i < repCount; i++)
            {
                idx += (int)ReadVarUInt(r);
                lineList[idx].RepeatCount = ReadVarInt(r);
            }

            var refCount = (int)ReadVarUInt(r);
            idx = 0;
            for (var i = 0; i < refCount; i++)
            {
                idx += (int)ReadVarUInt(r);
                lineList[idx].IsReferenceLine = true;
            }

            var altLineCount = (int)ReadVarUInt(r);
            idx = 0;
            for (var i = 0; i < altLineCount; i++)
            {
                idx += (int)ReadVarUInt(r);
                var ac = (int)ReadVarUInt(r);
                var alts = new List<string>(ac);
                for (var j = 0; j < ac; j++)
                    alts.Add(ReadStr(r, textEnc));
                lineList[idx].AltLyrics = alts;
            }

            // Chord dictionary
            var dictCount = (int)ReadVarUInt(r);
            var chordDict = new (string Name, string ShapeId)[dictCount];
            for (var i = 0; i < dictCount; i++)
            {
                var entry = ReadStr(r, textEnc);
                var tabPos = entry.IndexOf('\t');
                chordDict[i] = tabPos < 0 ? (entry, string.Empty) : (entry[..tabPos], entry[(tabPos + 1)..]);
            }

            var chordCounts = new int[lineCount];
            for (var i = 0; i < lineCount; i++)
                chordCounts[i] = (int)ReadVarUInt(r);

            var chordIndices = new int[lineCount][];
            for (var i = 0; i < lineCount; i++)
            {
                var cc = chordCounts[i];
                chordIndices[i] = new int[cc];
                for (var j = 0; j < cc; j++)
                    chordIndices[i][j] = (int)ReadVarUInt(r);
            }

            for (var i = 0; i < lineCount; i++)
            {
                var cc = chordCounts[i];
                if (cc == 0) continue;
                var chords = new List<ChordPlacement>(cc);
                var prevPos = 0;
                for (var j = 0; j < cc; j++)
                {
                    var packed = ReadVarUInt(r);
                    var beforeChar = (packed & 1u) != 0;
                    var delta = ZigZagDecode(packed >> 1);
                    prevPos += delta;
                    var (cName, cShapeId) = chordDict[chordIndices[i][j]];
                    chords.Add(new ChordPlacement
                    {
                        Position = prevPos,
                        BeforeChar = beforeChar,
                        Name = cName,
                        ShapeId = cShapeId
                    });
                }
                lineList[i].Chords = chords;
            }

            song.Lines = new ObservableCollection<LyricLine>(lineList);
        }

        // ── TAB Sections ──
        var secCount = (int)ReadVarUInt(r);
        if (secCount < 0 || secCount > 500)
            throw new InvalidDataException("Invalid TAB section count.");

        for (var si = 0; si < secCount; si++)
        {
            var secFlags = r.ReadByte();
            var kind = (TabSectionKind)(secFlags & 0x03);
            var secTitle = ReadStr(r, textEnc);
            var insertAfter = (secFlags & 0x20) != 0 ? ReadVarInt(r) : -1;
            var timeSig = (secFlags & 0x04) != 0 ? ReadStr(r, textEnc) : "4/4";
            var colsPerBar = (secFlags & 0x08) != 0 ? (int)ReadVarUInt(r) : 8;
            var showStems = (secFlags & 0x10) == 0;

            var barCount = (int)ReadVarUInt(r);
            if (barCount < 0 || barCount > 5_000)
                throw new InvalidDataException("Invalid TAB bar count.");

            var bars = new List<TabBar>(barCount);
            for (var bi = 0; bi < barCount; bi++)
            {
                var bFlags = r.ReadByte();
                if ((bFlags & 0x80) != 0)
                {
                    var refIdx = (int)ReadVarUInt(r);
                    if (refIdx < 0 || refIdx >= bars.Count)
                        throw new InvalidDataException("Invalid TAB bar back-reference.");
                    bars.Add(bars[refIdx].Clone());
                    continue;
                }

                var bar = new TabBar
                {
                    ColumnCount = (bFlags & 0x01) != 0 ? (int)ReadVarUInt(r) : colsPerBar,
                    RepeatStart = (bFlags & 0x02) != 0,
                    RepeatEnd = (bFlags & 0x04) != 0,
                    RepeatCount = (bFlags & 0x08) != 0 ? ReadVarInt(r) : 2,
                    AlternateEnding = (bFlags & 0x10) != 0 ? ReadVarInt(r) : 0
                };
                if ((secFlags & 0x40) != 0)
                {
                    var meter = ReadStr(r, textEnc);
                    bar.TimeSignature = meter.Length > 0 ? meter : null;
                }

                var noteCount = (int)ReadVarUInt(r);
                if (noteCount < 0 || noteCount > 5_000)
                    throw new InvalidDataException("Invalid TAB note count.");

                if (noteCount > 0)
                {
                    var cols = new int[noteCount];
                    var prevCol = 0;
                    for (var i = 0; i < noteCount; i++)
                    {
                        prevCol += ReadVarInt(r);
                        cols[i] = prevCol;
                    }

                    var strings = new int[noteCount];
                    for (var i = 0; i < noteCount; i++)
                        strings[i] = r.ReadByte();

                    var fretCodes = new byte[noteCount];
                    for (var i = 0; i < noteCount; i++)
                        fretCodes[i] = r.ReadByte();

                    var frets = new string[noteCount];
                    for (var i = 0; i < noteCount; i++)
                    {
                        var fc = fretCodes[i];
                        frets[i] = fc switch
                        {
                            <= 24 => fc.ToString(),
                            25 => "X",
                            26 => "x",
                            27 => ReadStr(r, textEnc),
                            _ => fc.ToString()
                        };
                    }

                    var hasExtras = r.ReadByte() != 0;
                    var extraMasks = hasExtras ? r.ReadBytes(noteCount) : null;
                    if (hasExtras && extraMasks!.Length != noteCount)
                        throw new EndOfStreamException();

                    var noteList = new List<TabNote>(noteCount);
                    for (var i = 0; i < noteCount; i++)
                    {
                        noteList.Add(new TabNote
                        {
                            Column = cols[i],
                            StringIndex = strings[i],
                            Fret = frets[i],
                            LinkToNext = hasExtras ? (TabLinkKind)(extraMasks![i] & 0x07) : TabLinkKind.None
                        });
                    }

                    if (hasExtras)
                    {
                        for (var i = 0; i < noteCount; i++)
                        {
                            if ((extraMasks![i] & 0x08) != 0)
                                noteList[i].Technique = (TabNoteTechnique)r.ReadByte();
                        }
                        for (var i = 0; i < noteCount; i++)
                        {
                            if ((extraMasks![i] & 0x10) != 0)
                            {
                                noteList[i].GraceLink = (TabLinkKind)r.ReadByte();
                                noteList[i].GraceFret = ReadStr(r, textEnc);
                            }
                        }
                    }

                    bar.Notes = noteList;
                }

                if ((bFlags & 0x20) != 0)
                {
                    var markCount = (int)ReadVarUInt(r);
                    var prevCol = 0;
                    var marks = new List<TabChordMark>(markCount);
                    for (var i = 0; i < markCount; i++)
                    {
                        prevCol += ReadVarInt(r);
                        marks.Add(new TabChordMark { Column = prevCol, Text = ReadStr(r, textEnc) });
                    }
                    bar.ChordMarks = marks;
                }

                if ((bFlags & 0x40) != 0)
                {
                    var metaCount = (int)ReadVarUInt(r);
                    var mCols = new int[metaCount];
                    var prevCol = 0;
                    for (var i = 0; i < metaCount; i++)
                    {
                        prevCol += ReadVarInt(r);
                        mCols[i] = prevCol;
                    }

                    var mFlags = r.ReadBytes(metaCount);
                    if (mFlags.Length != metaCount)
                        throw new EndOfStreamException();

                    var metas = new List<TabColumnMeta>(metaCount);
                    for (var i = 0; i < metaCount; i++)
                    {
                        var mf = mFlags[i];
                        metas.Add(new TabColumnMeta
                        {
                            Column = mCols[i],
                            Dotted = (mf & 0x01) != 0,
                            IsRest = (mf & 0x02) != 0,
                            PalmMute = (mf & 0x04) != 0,
                            LetRing = (mf & 0x08) != 0,
                            Accent = (mf & 0x10) != 0
                        });
                    }
                    for (var i = 0; i < metaCount; i++)
                    {
                        if ((mFlags[i] & 0x20) != 0)
                            metas[i].Duration = (TabDuration)r.ReadByte();
                    }
                    for (var i = 0; i < metaCount; i++)
                    {
                        if ((mFlags[i] & 0x40) != 0)
                            metas[i].Strum = (TabStrumKind)r.ReadByte();
                    }
                    for (var i = 0; i < metaCount; i++)
                    {
                        if ((mFlags[i] & 0x80) != 0)
                            metas[i].TupletGroup = ReadVarInt(r);
                    }
                    bar.ColumnMetas = metas;
                }

                if (version >= VersionWithTabExpression && (secFlags & 0x80) != 0)
                {
                    var marker = ReadStr(r, textEnc);
                    bar.Marker = marker.Length > 0 ? marker : null;
                    var bendCount = ReadVarUInt(r);
                    if (bendCount > bar.Notes.Count)
                        throw new InvalidDataException("Invalid TAB bend count.");
                    for (var bend = 0; bend < bendCount; bend++)
                    {
                        var index = ReadVarUInt(r);
                        var count = ReadVarUInt(r);
                        if (index >= bar.Notes.Count || count is 0 or > 64)
                            throw new InvalidDataException("Invalid TAB bend points.");
                        var points = new TabBendPoint[(int)count];
                        for (var point = 0; point < points.Length; point++)
                            points[point] = new(r.ReadDouble(), r.ReadDouble());
                        bar.Notes[(int)index].BendCurve = points;
                    }
                }

                bars.Add(bar);
            }

            song.TabSections.Add(new TabSection
            {
                Id = Guid.NewGuid().ToString("N"),
                Kind = kind,
                Title = secTitle,
                InsertAfterLineIndex = insertAfter,
                TimeSignature = timeSig,
                ColumnsPerBar = colsPerBar,
                ShowRhythmStems = showStems,
                Bars = bars
            });
        }

        if (version >= VersionWithTabTimingAndTuning)
        {
            foreach (var section in song.TabSections)
            {
                var flags = r.ReadByte();
                if (flags > 3)
                    throw new InvalidDataException("TAB timing and tuning flags are invalid.");
                if ((flags & 1) != 0)
                    section.OpenStringMidi = Enumerable.Range(0, 6).Select(_ => (int)r.ReadByte()).ToArray();
                if ((flags & 2) != 0)
                {
                    foreach (var bar in section.Bars)
                    {
                        var ticks = ReadVarUInt(r);
                        bar.PickupTicks = ticks is > 0 and <= int.MaxValue ? (int)ticks : null;
                    }
                }
            }
        }

        return song;
    }

    // ─── PNG tEXt Metadata Chunk Embed & Extract ─────────────────────────────────────

    /// <summary>
    /// Injects an ancillary PNG tEXt chunk ("StringNoteScore") containing the compact v2 share token
    /// right before the IEND chunk, adding only ~0.4–1.5 KB with zero visual impact.
    /// </summary>
    public static byte[] EmbedSongIntoPngBytes(byte[] pngBytes, SongModel song)
    {
        if (pngBytes is null || pngBytes.Length < 24 || !HasPngSignature(pngBytes) || song is null)
            return pngBytes ?? [];

        var token = EncodeSongToCompactToken(song);
        var keyBytes = Encoding.ASCII.GetBytes(PngChunkKeyword);
        var valBytes = Encoding.ASCII.GetBytes(token);
        var chunkData = new byte[keyBytes.Length + 1 + valBytes.Length];
        Buffer.BlockCopy(keyBytes, 0, chunkData, 0, keyBytes.Length);
        chunkData[keyBytes.Length] = 0; // Latin-1 NUL separator per PNG tEXt spec
        Buffer.BlockCopy(valBytes, 0, chunkData, keyBytes.Length + 1, valBytes.Length);

        var iendPos = FindChunkPosition(pngBytes, "IEND");
        if (iendPos < 8)
            return pngBytes;

        var typeBytes = Encoding.ASCII.GetBytes("tEXt");
        var crc = ComputeCrc32(typeBytes, chunkData);

        using var ms = new MemoryStream(pngBytes.Length + 12 + chunkData.Length);
        ms.Write(pngBytes, 0, iendPos);

        Span<byte> header = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(header, chunkData.Length);
        ms.Write(header);
        ms.Write(typeBytes, 0, 4);
        ms.Write(chunkData, 0, chunkData.Length);

        Span<byte> crcBuf = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(crcBuf, crc);
        ms.Write(crcBuf);

        ms.Write(pngBytes, iendPos, pngBytes.Length - iendPos);
        return ms.ToArray();
    }

    public static bool TryExtractSongFromPngFile(string filePath, out SongModel? song)
    {
        song = null;
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
            return false;
        try
        {
            var bytes = File.ReadAllBytes(filePath);
            return TryExtractSongFromPngBytes(bytes, out song);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    public static bool TryExtractSongFromPngBytes(byte[] pngBytes, out SongModel? song)
    {
        song = null;
        if (pngBytes is null || pngBytes.Length < 24 || !HasPngSignature(pngBytes))
            return false;

        var keyPrefix = Encoding.ASCII.GetBytes(PngChunkKeyword + "\0");
        var pos = 8;
        while (pos + 12 <= pngBytes.Length)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(pngBytes.AsSpan(pos, 4));
            if (length < 0 || pos + 12L + length > pngBytes.Length)
                break;

            var isTextChunk = pngBytes[pos + 4] == (byte)'t'
                && pngBytes[pos + 5] == (byte)'E'
                && pngBytes[pos + 6] == (byte)'X'
                && pngBytes[pos + 7] == (byte)'t';

            if (isTextChunk && length > keyPrefix.Length)
            {
                var dataStart = pos + 8;
                var matchesKey = true;
                for (var k = 0; k < keyPrefix.Length; k++)
                {
                    if (pngBytes[dataStart + k] != keyPrefix[k])
                    {
                        matchesKey = false;
                        break;
                    }
                }

                if (matchesKey)
                {
                    var payload = Encoding.ASCII.GetString(pngBytes, dataStart + keyPrefix.Length, length - keyPrefix.Length);
                    if (TryDecodeSongFromText(payload, out song, out _))
                        return true;
                }
            }

            if (pngBytes[pos + 4] == (byte)'I' && pngBytes[pos + 5] == (byte)'E' &&
                pngBytes[pos + 6] == (byte)'N' && pngBytes[pos + 7] == (byte)'D')
                break;

            pos += 12 + length;
        }

        return false;
    }

    // ─── Low-Level Helpers ───────────────────────────────────────────────────────────

    private static SongModel CreateCleanSongSnapshot(SongModel song) => new()
    {
        Id = string.Empty,
        Title = song.Title ?? string.Empty,
        Artist = song.Artist ?? string.Empty,
        OriginalKey = song.OriginalKey ?? string.Empty,
        SelectedKey = song.SelectedKey ?? string.Empty,
        Capo = song.Capo ?? string.Empty,
        Bpm = song.Bpm,
        Category = song.Category ?? string.Empty,
        Favorite = false,
        ChordDisplayMode = song.ChordDisplayMode ?? "name",
        ColumnMode = song.ColumnMode,
        ShowChordGuide = song.ShowChordGuide,
        ShowTabSections = song.ShowTabSections,
        UpdatedAt = default,
        Lines = song.Lines ?? [],
        TabSections = song.TabSections ?? []
    };

    private static void FinalizeDecodedSong(SongModel parsed)
    {
        parsed.Id = Guid.NewGuid().ToString("N");
        parsed.UpdatedAt = DateTime.Now;
        LibraryStore.NormalizeSong(parsed);
    }

    private static bool HasNonAsciiText(SongModel song)
    {
        if (ContainsNonAscii(song.Title) || ContainsNonAscii(song.Artist) || ContainsNonAscii(song.Capo))
            return true;
        foreach (var l in song.Lines)
        {
            if (ContainsNonAscii(l.Text) || ContainsNonAscii(l.PartTitle))
                return true;
            if (l.AltLyrics is not null && l.AltLyrics.Any(ContainsNonAscii))
                return true;
        }
        foreach (var s in song.TabSections)
        {
            if (ContainsNonAscii(s.Title))
                return true;
        }
        return false;
    }

    private static bool ContainsNonAscii(string? s)
    {
        if (string.IsNullOrEmpty(s)) return false;
        foreach (var ch in s)
        {
            if (ch > 0x7F) return true;
        }
        return false;
    }

    private static byte EncodeDisplayMode(string? mode) => (mode ?? "name").Trim().ToLowerInvariant() switch
    {
        "" or "name" => 0,
        "diagram" => 1,
        "first-diagram" => 2,
        _ => 3
    };

    private static byte EncodeCategoryIndex(string? cat)
    {
        var trimmed = (cat ?? string.Empty).Trim();
        if (string.Equals(trimmed, LibraryData.CategoryVocal, StringComparison.OrdinalIgnoreCase)) return 0;
        if (string.Equals(trimmed, LibraryData.CategoryFingerstyle, StringComparison.OrdinalIgnoreCase)) return 1;
        if (string.Equals(trimmed, LibraryData.CategoryElectricSolo, StringComparison.OrdinalIgnoreCase)) return 2;
        return 255;
    }

    private static byte[] BrotliCompress(byte[] raw)
    {
        using var outMs = new MemoryStream();
        using (var brotli = new BrotliStream(outMs, CompressionLevel.SmallestSize, leaveOpen: true))
        {
            brotli.Write(raw, 0, raw.Length);
        }
        return outMs.ToArray();
    }

    private static bool TryBrotliDecompress(byte[] compressed, out byte[] raw, out string? error)
    {
        raw = [];
        error = null;
        try
        {
            using var inMs = new MemoryStream(compressed);
            using var brotli = new BrotliStream(inMs, CompressionMode.Decompress);
            using var outMs = new MemoryStream();
            var buf = new byte[8192];
            var total = 0;
            int read;
            while ((read = brotli.Read(buf, 0, buf.Length)) > 0)
            {
                total += read;
                if (total > MaxDecompressedBytes)
                {
                    error = "口令内容超出安全大小上限。";
                    return false;
                }
                outMs.Write(buf, 0, read);
            }
            raw = outMs.ToArray();
            return true;
        }
        catch (Exception ex) when (ex is InvalidDataException or IOException)
        {
            error = "弦笺口令解压失败，请确认内容完整无损。";
            return false;
        }
    }

    private static void WriteVarUInt(BinaryWriter w, uint value)
    {
        while (value >= 0x80)
        {
            w.Write((byte)((value & 0x7F) | 0x80));
            value >>= 7;
        }
        w.Write((byte)value);
    }

    private static uint ReadVarUInt(BinaryReader r)
    {
        uint result = 0;
        var shift = 0;
        while (true)
        {
            if (shift >= 35)
                throw new InvalidDataException("VarUInt overflow.");
            var b = r.ReadByte();
            result |= (uint)(b & 0x7F) << shift;
            if ((b & 0x80) == 0)
                return result;
            shift += 7;
        }
    }

    private static uint ZigZagEncode(int value) => (uint)((value << 1) ^ (value >> 31));
    private static int ZigZagDecode(uint value) => (int)(value >> 1) ^ -(int)(value & 1u);

    private static void WriteVarInt(BinaryWriter w, int value) => WriteVarUInt(w, ZigZagEncode(value));
    private static int ReadVarInt(BinaryReader r) => ZigZagDecode(ReadVarUInt(r));

    private static void WriteStr(BinaryWriter w, string? value, Encoding enc)
    {
        if (string.IsNullOrEmpty(value))
        {
            w.Write((byte)0);
            return;
        }
        var bytes = enc.GetBytes(value);
        WriteVarUInt(w, (uint)bytes.Length);
        w.Write(bytes);
    }

    private static string ReadStr(BinaryReader r, Encoding enc)
    {
        var len = (int)ReadVarUInt(r);
        if (len == 0) return string.Empty;
        if (len < 0 || len > MaxDecompressedBytes)
            throw new InvalidDataException("Invalid string length.");
        var bytes = r.ReadBytes(len);
        if (bytes.Length != len)
            throw new EndOfStreamException();
        return enc.GetString(bytes);
    }

    private static bool HasPngSignature(byte[] bytes)
    {
        if (bytes.Length < PngSignature.Length) return false;
        for (var i = 0; i < PngSignature.Length; i++)
        {
            if (bytes[i] != PngSignature[i]) return false;
        }
        return true;
    }

    private static int FindChunkPosition(byte[] pngBytes, string chunkType)
    {
        var pos = 8;
        while (pos + 12 <= pngBytes.Length)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(pngBytes.AsSpan(pos, 4));
            if (length < 0 || pos + 12L + length > pngBytes.Length)
                return -1;

            if (pngBytes[pos + 4] == (byte)chunkType[0] &&
                pngBytes[pos + 5] == (byte)chunkType[1] &&
                pngBytes[pos + 6] == (byte)chunkType[2] &&
                pngBytes[pos + 7] == (byte)chunkType[3])
            {
                return pos;
            }

            pos += 12 + length;
        }
        return -1;
    }

    private static string ToBase64Url(byte[] data) =>
        Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] FromBase64Url(string input)
    {
        var s = input.Replace('-', '+').Replace('_', '/');
        var rem = s.Length % 4;
        if (rem == 2) s += "==";
        else if (rem == 3) s += "=";
        else if (rem == 1) throw new FormatException("Invalid Base64Url length.");
        return Convert.FromBase64String(s);
    }

    private static uint[] BuildCrc32Table()
    {
        var table = new uint[256];
        for (uint n = 0; n < 256; n++)
        {
            var c = n;
            for (var k = 0; k < 8; k++)
                c = (c & 1) != 0 ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
            table[n] = c;
        }
        return table;
    }

    private static uint ComputeCrc32(ReadOnlySpan<byte> dataBytes)
    {
        var c = 0xFFFFFFFFu;
        foreach (var b in dataBytes)
            c = Crc32Table[(c ^ b) & 0xFF] ^ (c >> 8);
        return c ^ 0xFFFFFFFFu;
    }

    private static uint ComputeCrc32(byte[] typeBytes, byte[] dataBytes)
    {
        var c = 0xFFFFFFFFu;
        foreach (var b in typeBytes)
            c = Crc32Table[(c ^ b) & 0xFF] ^ (c >> 8);
        foreach (var b in dataBytes)
            c = Crc32Table[(c ^ b) & 0xFF] ^ (c >> 8);
        return c ^ 0xFFFFFFFFu;
    }
}
