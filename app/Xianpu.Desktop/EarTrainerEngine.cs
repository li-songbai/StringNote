using System.Diagnostics;
using System.IO;
using System.Text;

namespace Xianpu.Desktop;

public enum BassFilterMode
{
    Full = 0,
    BassBoost = 1,
    BassOnly = 2
}

public sealed record KeyFindChallenge(
    int TonicPitch,
    bool IsMinor,
    string KeyDisplayName,
    string PatternName,
    IReadOnlyList<string> Romans,
    IReadOnlyList<string> ChordSymbols);

public sealed record SongBlindBar(
    string Roman,
    string ChordSymbol,
    string RoleBadge,
    string Explanation);

public sealed record SongBlindClip(
    string SongTitle,
    string Artist,
    string KeyDisplayName,
    int TonicPitch,
    bool IsMinor,
    bool IsFromUserLibrary,
    IReadOnlyList<SongBlindBar> Bars);

public sealed record KeyEstimateCandidate(
    int TonicPitch,
    bool IsMinor,
    string DisplayName,
    double Correlation,
    int ConfidencePercent);

public sealed record AudioKeyEstimateResult(
    bool Success,
    string Message,
    IReadOnlyList<KeyEstimateCandidate> Candidates,
    double[] ChromaEnergy,
    double AnalyzedSeconds);

/// <summary>
/// Pure-logic engine for the upgraded Ear Trainer &amp; Song Transcriber:
/// - Key-finding challenges (major/minor tonic gravity progressions)
/// - Degree tendency resolution paths (e.g. 7->1, 4->3->1)
/// - Real-song blind transcription clip extractor from user's LibraryData (+ curated fallback)
/// - Zero-dependency DSP Audio Key Detector (WAV native PCM/Float decoder + optional ffmpeg fallback
///   + 39-bin Goertzel Chroma + Krumhansl-Schmuckler 24-key profile correlation)
/// </summary>
public static class EarTrainerEngine
{
    // Krumhansl-Schmuckler tonal hierarchy key profiles (C-based, index 0..11)
    private static readonly double[] MajorProfile =
        [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];

    private static readonly double[] MinorProfile =
        [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

    public static KeyFindChallenge BuildKeyFindChallenge(
        int tonicPitch,
        bool isMinor,
        EarDifficulty difficulty,
        Random rng)
    {
        var tonic = ((tonicPitch % 12) + 12) % 12;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(isMinor ? "小调" : "大调")}";

        (string Name, string[] Romans)[] pool = isMinor
            ? difficulty switch
            {
                EarDifficulty.Beginner =>
                [
                    ("小调经典落脚", ["i", "iv", "v", "i"]),
                    ("小调抒情四和弦", ["i", "bVI", "bVII", "i"]),
                    ("自然小调下行", ["i", "bVII", "bVI", "i"])
                ],
                EarDifficulty.Intermediate =>
                [
                    ("和声小调强终止", ["i", "iv", "V7", "i"]),
                    ("安达卢西亚小调下行", ["i", "bVII", "bVI", "V"]),
                    ("小调二五一准备", ["i", "bIII", "bVI", "V7"])
                ],
                _ =>
                [
                    ("非主音起手小调进行", ["bVI", "bVII", "i", "i"]),
                    ("小调副歌张力线", ["iv", "bVII", "bIII", "i"]),
                    ("戏剧小调属七回主", ["bVI", "iv", "V7", "i"])
                ]
            }
            : difficulty switch
            {
                EarDifficulty.Beginner =>
                [
                    ("正格完全终止", ["I", "IV", "V", "I"]),
                    ("流行万能四和弦", ["I", "V", "vi", "IV"]),
                    ("温柔主和弦回归", ["I", "vi", "IV", "V"])
                ],
                EarDifficulty.Intermediate =>
                [
                    ("华语黄金四五三六", ["IV", "V", "iii", "vi"]),
                    ("爵士流行二五一", ["ii", "V", "I", "vi"]),
                    ("下属起手回归", ["IV", "I", "V", "I"])
                ],
                _ =>
                [
                    ("非主音起手黄金线", ["IV", "V", "iii", "vi"]),
                    ("小四级催泪回归", ["I", "IV", "iv", "I"]),
                    ("副属推向六级", ["I", "V7/vi", "vi", "IV"])
                ]
            };

        var pick = pool[rng.Next(pool.Length)];
        var symbols = pick.Romans.Select(r => RomanToChordSymbol(r, tonic, isMinor, pf)).ToList();
        return new KeyFindChallenge(tonic, isMinor, keyName, pick.Name, pick.Romans, symbols);
    }

    public static string RomanToChordSymbol(string token, int tonicPitch, bool isMinorKey, bool preferFlats)
    {
        var tonic = ((tonicPitch % 12) + 12) % 12;
        string N(int semi) => MusicTheoryCatalog.NoteName((tonic + semi) % 12, preferFlats);

        if (isMinorKey)
        {
            return token switch
            {
                "i" => N(0) + "m",
                "ii°" => N(2) + "m7-5",
                "bIII" => N(3),
                "iv" => N(5) + "m",
                "v" => N(7) + "m",
                "V" => N(7),
                "V7" => N(7) + "7",
                "bVI" => N(8),
                "bVII" => N(10),
                _ => N(0) + "m"
            };
        }

        return token switch
        {
            "I" => N(0),
            "ii" => N(2) + "m",
            "iii" => N(4) + "m",
            "IV" => N(5),
            "iv" => N(5) + "m",
            "V" => N(7),
            "V7" => N(7) + "7",
            "vi" => N(9) + "m",
            "bVI" => N(8),
            "bVII" => N(10),
            "V7/vi" => N(4) + "7",
            "V7/ii" => N(9) + "7",
            "V7/IV" => N(0) + "7",
            "V7/V" => N(2) + "7",
            _ => N(0)
        };
    }

    /// <summary>
    /// Builds a melodic tendency resolution path from the target note back to the tonic
    /// (e.g., 7 -> 1, 4 -> 3 -> 1, 2 -> 1, 6 -> 5 -> 1) so the ear feels tonal gravity.
    /// </summary>
    public static List<int> GetDegreeResolutionMidis(int targetMidi, int tonicPitch, bool isMinor)
    {
        var semi = ((targetMidi - tonicPitch) % 12 + 12) % 12;
        var thirdSemi = isMinor ? 3 : 4;

        return semi switch
        {
            0 => [targetMidi],
            1 => [targetMidi, targetMidi - 1], // b2 -> 1
            2 => [targetMidi, targetMidi - 2], // 2 -> 1
            3 => isMinor ? [targetMidi, targetMidi - 1, targetMidi - 3] : [targetMidi, targetMidi + 1, targetMidi - 3],
            4 => [targetMidi, targetMidi - 2, targetMidi - 4], // 3 -> 2 -> 1
            5 => [targetMidi, targetMidi - (5 - thirdSemi), targetMidi - 5], // 4 -> 3/b3 -> 1
            6 => [targetMidi, targetMidi + 1, targetMidi + 6], // #4 -> 5 -> 1
            7 => [targetMidi, targetMidi - 7], // 5 -> 1 (low)
            8 => [targetMidi, targetMidi - 1, targetMidi + 4], // b6 -> 5 -> 1
            9 => [targetMidi, targetMidi - 2, targetMidi + 3], // 6 -> 5 -> 1
            10 => [targetMidi, targetMidi + 2], // b7 -> 1
            11 => [targetMidi, targetMidi + 1], // 7 -> 1
            _ => [targetMidi]
        };
    }

    /// <summary>
    /// Extracts 4-chord blind transcription clips from the user's real song library using SongHarmonyAnalyzer.
    /// Falls back to curated classic pop/folk clips when the library has no eligible chord progressions yet.
    /// </summary>
    public static List<SongBlindClip> ExtractLibraryProgressionClips(LibraryData? library)
    {
        var clips = new List<SongBlindClip>();

        if (library?.Songs is not null)
        {
            foreach (var song in library.Songs)
            {
                if (song is null || song.Lines.Count == 0) continue;

                var keyText = !string.IsNullOrWhiteSpace(song.SelectedKey) ? song.SelectedKey : song.OriginalKey;
                if (!TryParseKeyName(keyText, out var tonic, out var isMinor))
                    continue;

                var dedupChords = new List<string>();
                foreach (var line in song.Lines)
                {
                    if (line.Chords.Count == 0) continue;
                    foreach (var cp in line.Chords.OrderBy(c => c.Position))
                    {
                        var name = (cp.Name ?? "").Trim();
                        if (string.IsNullOrEmpty(name)) continue;
                        if (dedupChords.Count == 0 || !string.Equals(dedupChords[^1], name, StringComparison.OrdinalIgnoreCase))
                            dedupChords.Add(name);
                    }
                }

                if (dedupChords.Count < 4) continue;

                // Pick the most musically diverse 4-chord window (preferring chorus/middle section if available)
                List<string>? bestWindow = null;
                var bestScore = -1;
                var maxStart = Math.Min(dedupChords.Count - 4, 24);
                for (var start = 0; start <= maxStart; start++)
                {
                    var win = dedupChords.GetRange(start, 4);
                    var distinct = win.Distinct(StringComparer.OrdinalIgnoreCase).Count();
                    if (distinct < 3) continue;

                    var validCount = win.Count(c => ChordVoicingEngine.TryParseChord(c, out _));
                    if (validCount < 4) continue;

                    var score = distinct * 10 + (start > 0 ? 2 : 0);
                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestWindow = win;
                    }
                }

                if (bestWindow is null) continue;

                var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
                var keyDisplay = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(isMinor ? "小调" : "大调")}";
                var bars = bestWindow.Select(sym =>
                {
                    var (roman, _, badge, explain) = SongHarmonyAnalyzer.ClassifyChordInKey(sym, tonic, isMinor);
                    return new SongBlindBar(NormalizeSimpleRoman(roman), sym, badge, explain);
                }).ToList();

                clips.Add(new SongBlindClip(
                    string.IsNullOrWhiteSpace(song.Title) ? "未命名歌曲" : song.Title,
                    song.Artist ?? "",
                    keyDisplay,
                    tonic,
                    isMinor,
                    IsFromUserLibrary: true,
                    bars));
            }
        }

        if (clips.Count == 0)
            clips.AddRange(BuildFallbackClassicClips());

        return clips;
    }

    public static bool TryParseKeyName(string? keyText, out int tonicPitch, out bool isMinor)
    {
        tonicPitch = 0;
        isMinor = false;
        if (string.IsNullOrWhiteSpace(keyText)) return false;

        var raw = keyText.Trim();
        // Strip leading "1=" if present
        if (raw.StartsWith("1=", StringComparison.OrdinalIgnoreCase))
            raw = raw[2..].Trim();
        raw = raw.Replace("大调", "", StringComparison.Ordinal)
                 .Replace("小调", "m", StringComparison.Ordinal)
                 .Replace("调", "", StringComparison.Ordinal)
                 .Trim();
        if (string.IsNullOrEmpty(raw)) return false;

        if (!ChordVoicingEngine.TryParseChord(raw, out var parsed))
            return false;

        tonicPitch = ((parsed.RootPitch % 12) + 12) % 12;
        var q = parsed.CanonicalQuality;
        isMinor = q.StartsWith("m", StringComparison.Ordinal) && !q.StartsWith("maj", StringComparison.Ordinal);
        return true;
    }

    private static string NormalizeSimpleRoman(string roman)
    {
        // Strip slash inversion detail or 7th color decorations when matching standard 4-bar quiz tokens
        var clean = roman.Trim();
        var slashIdx = clean.IndexOf('/');
        if (slashIdx > 0 && !clean.StartsWith("V", StringComparison.Ordinal))
            clean = clean[..slashIdx];
        if (clean.EndsWith("maj7", StringComparison.Ordinal))
            clean = clean[..^4];
        else if (clean.EndsWith("7", StringComparison.Ordinal) && !clean.StartsWith("V7/", StringComparison.Ordinal))
            clean = clean[..^1];
        return clean;
    }

    private static List<SongBlindClip> BuildFallbackClassicClips()
    {
        (string Title, string Style, int Tonic, bool IsMinor, string[] Chords)[] seeds =
        [
            ("经典民谣范例 · 黄金 4536", "华语流行范例", 0, false, ["F", "G", "Em", "Am"]),
            ("经典民谣范例 · 卡农前半段", "经典流行范例", 7, false, ["G", "D", "Em", "Bm"]),
            ("经典情歌范例 · 催泪小四级", "日系/流行范例", 0, false, ["C", "Em", "F", "Fm"]),
            ("经典民谣范例 · 6415 抒情", "吉他弹唱范例", 7, false, ["Em", "C", "G", "D"]),
            ("经典流行范例 · 副属推六级", "戏剧转折范例", 0, false, ["C", "E7", "Am", "F"])
        ];

        var list = new List<SongBlindClip>();
        foreach (var s in seeds)
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(s.Tonic);
            var keyDisplay = $"{MusicTheoryCatalog.NoteName(s.Tonic, pf)} {(s.IsMinor ? "小调" : "大调")}";
            var bars = s.Chords.Select(sym =>
            {
                var (roman, _, badge, explain) = SongHarmonyAnalyzer.ClassifyChordInKey(sym, s.Tonic, s.IsMinor);
                return new SongBlindBar(NormalizeSimpleRoman(roman), sym, badge, explain);
            }).ToList();
            list.Add(new SongBlindClip(s.Title, s.Style, keyDisplay, s.Tonic, s.IsMinor, IsFromUserLibrary: false, bars));
        }
        return list;
    }

    // ─── Zero-Dependency Audio Key Detector (WAV Native + Optional FFmpeg) ───────

    private static readonly HashSet<string> EncryptedPlatformExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".ncm", ".qmc0", ".qmc3", ".qmcflac", ".qmcogg", ".kgm", ".kgma", ".vpr", ".kwm", ".mflac", ".mgg", ".bkcmp3"
    };

    public static bool IsPlatformEncryptedAudioExtension(string? filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath)) return false;
        var ext = Path.GetExtension(filePath).Trim();
        return !string.IsNullOrEmpty(ext) && EncryptedPlatformExtensions.Contains(ext);
    }

    public static AudioKeyEstimateResult AnalyzeAudioFile(string filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
            return new AudioKeyEstimateResult(false, "找不到指定的音频文件。", [], new double[12], 0);

        if (IsPlatformEncryptedAudioExtension(filePath))
            return new AudioKeyEstimateResult(
                false,
                $"检测到平台加密缓存格式（{Path.GetExtension(filePath)}），无法直接读取。推荐使用上方「🎙 监听电脑正在播放」——直接在网易云音乐/QQ音乐里播放原曲，一键截取副歌即可实时定调与 A–B 循环！",
                [],
                new double[12],
                0);

        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext == ".wav")
        {
            if (TryReadWavMono(filePath, out var samples, out var sampleRate, out var err))
                return EstimateKeyFromSamples(samples, sampleRate);
            return new AudioKeyEstimateResult(false, err ?? "WAV 文件解析失败。", [], new double[12], 0);
        }

        // For MP3 / FLAC / M4A / AAC / WMA: try silent ffmpeg decode if available on PATH
        if (TryDecodeViaFfmpeg(filePath, out var decoded, out var sr))
            return EstimateKeyFromSamples(decoded, sr);

        return new AudioKeyEstimateResult(
            false,
            "当前音频已可正常播放、A–B 循环与指板叠音定调！若需启用「自动算法参考定调」，推荐直接点上方「🎙 监听电脑正在播放」截取副歌（原生零依赖实时检测），或导入 WAV / 本机安装 ffmpeg 后检测 MP3/FLAC。",
            [],
            new double[12],
            0);
    }

    public static AudioKeyEstimateResult EstimateKeyFromSamples(float[] monoSamples, int sampleRate)
    {
        if (monoSamples.Length < 2048 || sampleRate < 8000)
            return new AudioKeyEstimateResult(false, "音频过短，无法分析调性。", [], new double[12], 0);

        // Compute 39-bin Goertzel energy across A2 (MIDI 45) .. B5 (MIDI 83) and fold into 12 pitch classes
        const int frameSize = 4096;
        const int maxFrames = 160;
        var totalFrames = Math.Max(1, (monoSamples.Length - frameSize) / frameSize + 1);
        var hop = totalFrames <= maxFrames
            ? frameSize
            : Math.Max(frameSize / 2, (monoSamples.Length - frameSize) / maxFrames);

        var hann = new double[frameSize];
        for (var i = 0; i < frameSize; i++)
            hann[i] = 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * i / (frameSize - 1)));

        const int minMidi = 45; // A2 (~110 Hz)
        const int maxMidi = 83; // B5 (~988 Hz)
        var coeffs = new double[maxMidi - minMidi + 1];
        for (var m = minMidi; m <= maxMidi; m++)
        {
            var freq = 440.0 * Math.Pow(2.0, (m - 69) / 12.0);
            var omega = 2.0 * Math.PI * freq / sampleRate;
            coeffs[m - minMidi] = 2.0 * Math.Cos(omega);
        }

        var chroma = new double[12];
        var framesAnalyzed = 0;
        var windowed = new double[frameSize];

        for (var start = 0; start + frameSize <= monoSamples.Length && framesAnalyzed < maxFrames; start += hop)
        {
            // Skip near-silent frames
            double frameEnergy = 0;
            for (var i = 0; i < frameSize; i++)
            {
                var v = monoSamples[start + i] * hann[i];
                windowed[i] = v;
                frameEnergy += v * v;
            }
            if (frameEnergy < 1e-6) continue;

            for (var m = minMidi; m <= maxMidi; m++)
            {
                var coeff = coeffs[m - minMidi];
                double s0 = 0, s1 = 0, s2 = 0;
                for (var i = 0; i < frameSize; i++)
                {
                    s0 = windowed[i] + coeff * s1 - s2;
                    s2 = s1;
                    s1 = s0;
                }
                var power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
                if (power > 0)
                    chroma[m % 12] += Math.Sqrt(power);
            }
            framesAnalyzed++;
        }

        if (framesAnalyzed == 0)
            return new AudioKeyEstimateResult(false, "音频几乎静音，未检测到有效音高。", [], new double[12], 0);

        var maxChroma = chroma.Max();
        if (maxChroma > 1e-9)
        {
            for (var i = 0; i < 12; i++)
                chroma[i] /= maxChroma;
        }

        var candidates = new List<KeyEstimateCandidate>(24);
        for (var tonic = 0; tonic < 12; tonic++)
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
            var name = MusicTheoryCatalog.NoteName(tonic, pf);

            var majCorr = PearsonCorrelation(chroma, MajorProfile, tonic);
            candidates.Add(new KeyEstimateCandidate(tonic, false, $"{name} 大调", majCorr, 0));

            var minCorr = PearsonCorrelation(chroma, MinorProfile, tonic);
            candidates.Add(new KeyEstimateCandidate(tonic, true, $"{name} 小调", minCorr, 0));
        }

        var ordered = candidates.OrderByDescending(c => c.Correlation).Take(3).ToList();
        var topCorr = Math.Max(0.01, ordered[0].Correlation);
        var normalized = ordered.Select(c =>
        {
            // Map Pearson correlation (~0.2..0.95) to intuitive confidence %
            var conf = (int)Math.Clamp(Math.Round((c.Correlation + 0.15) / 1.10 * 100.0), 15, 99);
            if (c != ordered[0] && c.Correlation < topCorr)
                conf = Math.Min(conf, 95);
            return c with { ConfidencePercent = conf };
        }).ToList();

        var seconds = (double)monoSamples.Length / sampleRate;
        var summary = $"参考调性：{normalized[0].DisplayName}（置信度 {normalized[0].ConfidencePercent}%），备选：{normalized[1].DisplayName}";
        return new AudioKeyEstimateResult(true, summary, normalized, chroma, seconds);
    }

    private static double PearsonCorrelation(double[] chroma, double[] profile, int shift)
    {
        double meanX = 0, meanY = 0;
        for (var i = 0; i < 12; i++)
        {
            meanX += chroma[(i + shift) % 12];
            meanY += profile[i];
        }
        meanX /= 12.0;
        meanY /= 12.0;

        double num = 0, denX = 0, denY = 0;
        for (var i = 0; i < 12; i++)
        {
            var dx = chroma[(i + shift) % 12] - meanX;
            var dy = profile[i] - meanY;
            num += dx * dy;
            denX += dx * dx;
            denY += dy * dy;
        }
        var den = Math.Sqrt(denX * denY);
        return den > 1e-12 ? num / den : 0;
    }

    public static bool TryReadWavMono(string filePath, out float[] monoSamples, out int sampleRate, out string? error)
    {
        monoSamples = [];
        sampleRate = 0;
        error = null;

        try
        {
            using var fs = File.OpenRead(filePath);
            using var br = new BinaryReader(fs, Encoding.ASCII, leaveOpen: false);
            if (fs.Length < 44)
            {
                error = "WAV 文件过小或格式不完整。";
                return false;
            }

            var riff = new string(br.ReadChars(4));
            _ = br.ReadInt32();
            var wave = new string(br.ReadChars(4));
            if (riff != "RIFF" || wave != "WAVE")
            {
                error = "不是有效的 RIFF/WAVE 音频文件。";
                return false;
            }

            short audioFormat = 0;
            short channels = 0;
            short bitsPerSample = 0;
            byte[]? dataBytes = null;

            while (fs.Position + 8 <= fs.Length)
            {
                var chunkId = new string(br.ReadChars(4));
                var chunkSize = br.ReadInt32();
                if (chunkSize < 0) break;

                if (chunkId == "fmt ")
                {
                    var fmtStart = fs.Position;
                    audioFormat = br.ReadInt16();
                    channels = br.ReadInt16();
                    sampleRate = br.ReadInt32();
                    _ = br.ReadInt32(); // byteRate
                    _ = br.ReadInt16(); // blockAlign
                    bitsPerSample = br.ReadInt16();
                    fs.Position = fmtStart + chunkSize + (chunkSize % 2);
                }
                else if (chunkId == "data")
                {
                    // Cap read to first ~45 seconds to keep UI instant on huge files
                    var bytesPerFrame = Math.Max(1, channels * (bitsPerSample / 8));
                    var maxBytes = sampleRate > 0 ? sampleRate * bytesPerFrame * 45 : 8_000_000;
                    var toRead = (int)Math.Min(Math.Min(chunkSize, maxBytes), fs.Length - fs.Position);
                    dataBytes = br.ReadBytes(toRead);
                    break;
                }
                else
                {
                    fs.Position = Math.Min(fs.Length, fs.Position + chunkSize + (chunkSize % 2));
                }
            }

            if (dataBytes is null || channels <= 0 || sampleRate <= 0 || bitsPerSample <= 0)
            {
                error = "WAV 文件缺少有效的 fmt/data 数据块。";
                return false;
            }

            if (audioFormat != 1 && audioFormat != 3)
            {
                error = "仅支持未压缩的 PCM 或 IEEE Float 格式 WAV 文件。";
                return false;
            }

            var bytesPerSample = bitsPerSample / 8;
            var frameStride = channels * bytesPerSample;
            var frameCount = dataBytes.Length / frameStride;
            monoSamples = new float[frameCount];

            for (var f = 0; f < frameCount; f++)
            {
                double sum = 0;
                var baseIdx = f * frameStride;
                for (var ch = 0; ch < channels; ch++)
                {
                    var idx = baseIdx + ch * bytesPerSample;
                    double v = (audioFormat, bitsPerSample) switch
                    {
                        (1, 8) => (dataBytes[idx] - 128) / 128.0,
                        (1, 16) => BitConverter.ToInt16(dataBytes, idx) / 32768.0,
                        (1, 24) => ((dataBytes[idx] | (dataBytes[idx + 1] << 8) | ((sbyte)dataBytes[idx + 2] << 16)) / 8388608.0),
                        (1, 32) => BitConverter.ToInt32(dataBytes, idx) / 2147483648.0,
                        (3, 32) => BitConverter.ToSingle(dataBytes, idx),
                        _ => 0.0
                    };
                    sum += v;
                }
                monoSamples[f] = (float)(sum / channels);
            }

            return true;
        }
        catch (Exception ex)
        {
            error = $"读取 WAV 失败：{ex.Message}";
            return false;
        }
    }

    private static bool TryDecodeViaFfmpeg(string filePath, out float[] monoSamples, out int sampleRate)
    {
        monoSamples = [];
        sampleRate = 22050;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "ffmpeg",
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true
            };
            psi.ArgumentList.Add("-v");
            psi.ArgumentList.Add("error");
            psi.ArgumentList.Add("-t");
            psi.ArgumentList.Add("45");
            psi.ArgumentList.Add("-i");
            psi.ArgumentList.Add(filePath);
            psi.ArgumentList.Add("-ac");
            psi.ArgumentList.Add("1");
            psi.ArgumentList.Add("-ar");
            psi.ArgumentList.Add("22050");
            psi.ArgumentList.Add("-f");
            psi.ArgumentList.Add("s16le");
            psi.ArgumentList.Add("pipe:1");

            using var proc = Process.Start(psi);
            if (proc is null) return false;

            // Drain stderr asynchronously so ffmpeg can never deadlock on a full 4KB error pipe
            proc.ErrorDataReceived += (_, _) => { };
            proc.BeginErrorReadLine();

            using var ms = new MemoryStream();
            var copyTask = proc.StandardOutput.BaseStream.CopyToAsync(ms);
            if (!copyTask.Wait(8000) || !proc.WaitForExit(2000))
            {
                try { proc.Kill(entireProcessTree: true); } catch { }
                return false;
            }
            if (proc.ExitCode != 0) return false;

            var bytes = ms.ToArray();
            if (bytes.Length < 4096) return false;

            var count = bytes.Length / 2;
            monoSamples = new float[count];
            for (var i = 0; i < count; i++)
                monoSamples[i] = BitConverter.ToInt16(bytes, i * 2) / 32768f;
            return true;
        }
        catch
        {
            return false;
        }
    }
}
