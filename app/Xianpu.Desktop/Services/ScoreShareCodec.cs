using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Zero-backend score sharing codec for StringNote (弦笺):
/// 1. Compact "弦笺口令" share tokens (XIANPU://v1/...) using default-stripped JSON + Brotli + Base64Url
///    for 1-click WeChat/QQ copy-paste sharing and automatic clipboard detection.
/// 2. Invisible PNG tEXt metadata chunk ("StringNoteScore") embedded into exported HD score PNGs
///    so dragging an original PNG back into StringNote restores the full editable, playable score.
/// </summary>
public static class ScoreShareCodec
{
    public const string TokenPrefix = "XIANPU://v1/";
    private const string PngChunkKeyword = "StringNoteScore";
    private const int MaxCompressedBytes = 256 * 1024;
    private const int MaxDecompressedBytes = 2 * 1024 * 1024;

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

    public static string EncodeSongToToken(SongModel song)
    {
        ArgumentNullException.ThrowIfNull(song);
        var clean = new SongModel
        {
            Id = string.Empty,
            Title = song.Title,
            Artist = song.Artist,
            OriginalKey = song.OriginalKey,
            SelectedKey = song.SelectedKey,
            Capo = song.Capo,
            Bpm = song.Bpm,
            Category = song.Category,
            Favorite = false,
            ChordDisplayMode = song.ChordDisplayMode,
            ColumnMode = song.ColumnMode,
            ShowChordGuide = song.ShowChordGuide,
            ShowTabSections = song.ShowTabSections,
            UpdatedAt = default,
            Lines = song.Lines,
            TabSections = song.TabSections
        };

        var jsonBytes = JsonSerializer.SerializeToUtf8Bytes(clean, CompactJsonOptions);
        using var outMs = new MemoryStream();
        using (var brotli = new BrotliStream(outMs, CompressionLevel.SmallestSize, leaveOpen: true))
        {
            brotli.Write(jsonBytes, 0, jsonBytes.Length);
        }

        var compressed = outMs.ToArray();
        var b64Url = ToBase64Url(compressed);
        return TokenPrefix + b64Url;
    }

    public static string FormatShareMessage(SongModel song)
    {
        var token = EncodeSongToToken(song);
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

        return $"【弦笺曲谱】{artist}《{title}》{meta}\r\n复制整段打开「弦笺 StringNote」即可一键导入：\r\n{token}";
    }

    public static bool TryExtractToken(string? text, out string token)
    {
        token = string.Empty;
        if (string.IsNullOrWhiteSpace(text))
            return false;

        var start = text.IndexOf(TokenPrefix, StringComparison.OrdinalIgnoreCase);
        if (start < 0)
            return false;

        var payloadStart = start + TokenPrefix.Length;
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

        if (sb.Length < 16)
            return false;

        token = TokenPrefix + sb;
        return true;
    }

    public static bool TryDecodeSongFromText(string? text, out SongModel? song, out string? error)
    {
        song = null;
        error = null;
        if (!TryExtractToken(text, out var token))
        {
            error = "未检测到有效的弦笺口令（需包含 XIANPU://v1/...）。";
            return false;
        }

        try
        {
            var payload = token[TokenPrefix.Length..];
            var compressed = FromBase64Url(payload);
            if (compressed.Length == 0 || compressed.Length > MaxCompressedBytes)
            {
                error = "口令数据长度异常，可能复制不完整。";
                return false;
            }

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

            var parsed = JsonSerializer.Deserialize<SongModel>(outMs.ToArray(), CompactJsonOptions);
            if (parsed is null)
            {
                error = "口令解析结果为空。";
                return false;
            }

            parsed.Id = Guid.NewGuid().ToString("N");
            parsed.UpdatedAt = DateTime.Now;
            LibraryStore.NormalizeSong(parsed);
            song = parsed;
            return true;
        }
        catch (Exception ex) when (ex is FormatException or InvalidDataException or JsonException or IOException)
        {
            error = "弦笺口令解析失败，请确认已完整复制整段口令。";
            return false;
        }
    }

    /// <summary>
    /// Injects an ancillary PNG tEXt chunk ("StringNoteScore") containing the compressed share token
    /// right before the IEND chunk, adding only ~1-3 KB with zero visual impact.
    /// </summary>
    public static byte[] EmbedSongIntoPngBytes(byte[] pngBytes, SongModel song)
    {
        if (pngBytes is null || pngBytes.Length < 24 || !HasPngSignature(pngBytes) || song is null)
            return pngBytes ?? [];

        var token = EncodeSongToToken(song);
        var keyBytes = Encoding.ASCII.GetBytes(PngChunkKeyword);
        var valBytes = Encoding.ASCII.GetBytes(token);
        var chunkData = new byte[keyBytes.Length + 1 + valBytes.Length];
        Buffer.BlockCopy(keyBytes, 0, chunkData, 0, keyBytes.Length);
        chunkData[keyBytes.Length] = 0; // Latin-1 NUL separator per PNG tEXt spec
        Buffer.BlockCopy(valBytes, 0, chunkData, keyBytes.Length + 1, valBytes.Length);

        // Locate IEND chunk start so we insert cleanly right before IEND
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
