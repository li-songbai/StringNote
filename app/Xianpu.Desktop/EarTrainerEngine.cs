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
    double AnalyzedSeconds,
    bool IsAmbiguousRelativePair = false,
    bool IsLowConfidence = false,
    string? ModulationHint = null,
    string? VerificationTip = null,
    int TuningCentsOffset = 0,
    bool UsedLoopWindow = false);

/// <summary>
/// Pure-logic engine for the upgraded Ear Trainer &amp; Song Transcriber:
/// - Key-finding challenges (major/minor tonic gravity progressions)
/// - Degree tendency resolution paths (e.g. 7->1, 4->3->1)
/// - Real-song blind transcription clip extractor from user's LibraryData (+ curated fallback)
/// - Professional-grade Zero-Dependency DSP Audio Key Detector:
///   Anti-aliased decimated HPCP + ±36c auto-tuning calibration + drum transient rejection
///   + 3rd/5th overtone suppression + independent Bass-Root &amp; Cadence weighting
///   + Albrecht-Shanahan / Sha'ath Pop / K-S ensemble + late-song modulation &amp; relative-key guardrails.
/// </summary>
public static class EarTrainerEngine
{
    // 1. Albrecht-Shanahan (2013) empirical tonal corpus profiles (highest benchmarked general accuracy)
    private static readonly double[] AlbrechtMajorProfile =
        [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081];

    private static readonly double[] AlbrechtMinorProfile =
        [0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052];

    // 2. Sha'ath (2011) popular/rock/folk profiles (captures natural minor b7 & pop IV/vi balance)
    private static readonly double[] ShaathPopMajorProfile =
        [6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4];

    private static readonly double[] ShaathPopMinorProfile =
        [6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2];

    // 3. Krumhansl-Schmuckler tonal hierarchy key profiles
    private static readonly double[] MajorProfile =
        [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];

    private static readonly double[] MinorProfile =
        [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

    private static readonly int[] MajorScaleSemis = [0, 2, 4, 5, 7, 9, 11];
    private static readonly int[] MinorScaleSemis = [0, 2, 3, 5, 7, 8, 10];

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
                "i7" => N(0) + "m7",
                "ii" => N(2) + "m",
                "ii°" => N(2) + "m7-5",
                "bIII" or "III" => N(3),
                "iv" => N(5) + "m",
                "IV" => N(5),
                "v" => N(7) + "m",
                "V" => N(7),
                "V7" => N(7) + "7",
                "bVI" or "VI" => N(8),
                "bVII" or "VII" => N(10),
                "V7/iv" => N(0) + "7",
                "V7/bVI" => N(3) + "7",
                "V7/bVII" => N(5) + "7",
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

    // ─── Professional Multi-Feature Audio Key Detector (HPCP + Bass + Cadence + Guardrails) ───────

    public static AudioKeyEstimateResult AnalyzeAudioFile(
        string filePath,
        double? loopStartSec = null,
        double? loopEndSec = null)
    {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
            return new AudioKeyEstimateResult(false, "找不到指定的音频文件。", [], new double[12], 0);

        var (isDrm, drmKind, _) = Services.MediaAssetStore.InspectAudioHeader(filePath);
        if (isDrm)
            return new AudioKeyEstimateResult(
                false,
                $"检测到该文件为{drmKind}，受平台版权加密保护，无法直接解码。请使用标准未加密的 MP3 / WAV / FLAC / M4A 文件。",
                [],
                new double[12],
                0);

        var hasValidLoop = loopStartSec.HasValue && loopEndSec.HasValue && loopEndSec.Value - loopStartSec.Value >= 2.5;
        var reqStart = hasValidLoop ? Math.Max(0, loopStartSec!.Value) : 0.0;
        var reqDur = hasValidLoop
            ? Math.Clamp(loopEndSec!.Value - reqStart, 2.5, 120.0)
            : 210.0; // Decode up to 3.5 minutes (full song body + ending cadence!) via fast decimation

        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext == ".wav")
        {
            if (TryReadWavMonoRange(filePath, reqStart, reqDur, out var samples, out var sampleRate, out _))
            {
                var wavRes = EstimateKeyFromSamples(samples, sampleRate, isSubLoopWindow: hasValidLoop);
                return wavRes with { UsedLoopWindow = hasValidLoop };
            }
        }

        // Primary native decoder on Windows: Media Foundation Source Reader with seeking & anti-aliased decimation
        if (Services.WinMediaFoundationDecoder.TryDecodeMonoRange(
                filePath,
                startSeconds: reqStart,
                maxDurationSeconds: reqDur,
                targetMaxSampleRate: 11025,
                out var mfSamples,
                out var mfSr,
                out _,
                out _))
        {
            var mfRes = EstimateKeyFromSamples(mfSamples, mfSr, isSubLoopWindow: hasValidLoop);
            return mfRes with { UsedLoopWindow = hasValidLoop };
        }

        // Secondary fallback: ffmpeg if installed on PATH
        if (TryDecodeViaFfmpeg(filePath, reqStart, reqDur, out var decoded, out var sr))
        {
            var ffRes = EstimateKeyFromSamples(decoded, sr, isSubLoopWindow: hasValidLoop);
            return ffRes with { UsedLoopWindow = hasValidLoop };
        }

        return new AudioKeyEstimateResult(
            false,
            "当前系统解码器暂未能读取该音频的原始采样（请确认文件未损坏，或使用标准 MP3 / WAV / FLAC / M4A 格式）。",
            [],
            new double[12],
            0);
    }

    public static AudioKeyEstimateResult EstimateKeyFromSamples(
        float[] monoSamples,
        int sampleRate,
        bool isSubLoopWindow = false)
    {
        if (monoSamples is null || monoSamples.Length < 1024 || sampleRate < 8000)
            return new AudioKeyEstimateResult(false, "音频过短，无法可靠分析调性。", [], new double[12], 0);

        var originalDurationSec = (double)monoSamples.Length / sampleRate;

        // 1. Anti-aliased low-pass decimation to ~11,025 Hz so a 4096-sample frame achieves ~2.7 Hz resolution
        //    (cleanly separating low bass guitar & 6th-string E2=82.4Hz from F2=87.3Hz without semitone leakage!)
        var (workSamples, workSr) = PrepareLowPassAnalysisSignal(monoSamples, sampleRate);
        if (workSamples.Length < 1024)
            return new AudioKeyEstimateResult(false, "有效音频采样不足，无法分析调性。", [], new double[12], originalDurationSec);

        var frameSize = workSamples.Length >= 4096 ? 4096 : (workSamples.Length >= 2048 ? 2048 : 1024);
        const int maxFrames = 260;
        var rawTotalFrames = Math.Max(1, (workSamples.Length - frameSize) / (frameSize / 2) + 1);
        var hop = rawTotalFrames <= maxFrames
            ? Math.Max(frameSize / 4, frameSize / 2)
            : Math.Max(frameSize / 2, (workSamples.Length - frameSize) / maxFrames);

        var hann = new double[frameSize];
        for (var i = 0; i < frameSize; i++)
            hann[i] = 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * i / (frameSize - 1)));

        // Collect non-silent windowed frames
        var activeStarts = new List<int>(maxFrames + 4);
        for (var start = 0; start + frameSize <= workSamples.Length && activeStarts.Count < maxFrames; start += hop)
        {
            double energy = 0;
            for (var i = 0; i < frameSize; i += 2)
            {
                var v = workSamples[start + i];
                energy += v * v;
            }
            if (energy * 2.0 > 1e-6)
                activeStarts.Add(start);
        }

        if (activeStarts.Count == 0)
            return new AudioKeyEstimateResult(false, "音频几乎静音，未检测到有效乐音。", [], new double[12], originalDurationSec);

        // 2. Auto-Detune Calibration (±36 cents around A4 = 440 Hz)
        var centsOffset = EstimateTuningOffsetCents(workSamples, workSr, frameSize, hann, activeStarts);

        // 3. Precompute 3-sub-bin Goertzel coefficients (-16c, 0c, +16c around calibrated A4) for MIDI 40 (E2) .. MIDI 83 (B5)
        const int minMidi = 40; // E2 (~82.4 Hz)
        const int maxMidi = 83; // B5 (~987.8 Hz)
        const int numSemis = maxMidi - minMidi + 1; // 44 semitones
        int[] microCents = [-16, 0, 16];
        var coeffs = new double[numSemis * 3];
        for (var k = 0; k < numSemis; k++)
        {
            var m = minMidi + k;
            for (var sub = 0; sub < 3; sub++)
            {
                var exactMidi = m + (centsOffset + microCents[sub]) / 100.0;
                var freq = 440.0 * Math.Pow(2.0, (exactMidi - 69.0) / 12.0);
                var omega = 2.0 * Math.PI * freq / workSr;
                coeffs[k * 3 + sub] = 2.0 * Math.Cos(omega);
            }
        }

        var fullChroma = new double[12];
        var bassChroma = new double[12];
        var cadenceChroma = new double[12];
        var cadenceBass = new double[12];
        var earlyChroma = new double[12];
        var earlyBass = new double[12];
        var lateChroma = new double[12];
        var lateBass = new double[12];

        var windowed = new double[frameSize];
        var rawMag = new double[numSemis];
        var whitened = new double[numSemis];
        var logSpec = new double[numSemis];

        var skipIntroFrames = (!isSubLoopWindow && originalDurationSec >= 35.0 && activeStarts.Count >= 24)
            ? (int)(activeStarts.Count * 0.07)
            : 0;
        var cadenceStartIdx = Math.Max(skipIntroFrames, activeStarts.Count - Math.Max(3, (int)Math.Ceiling(activeStarts.Count * 0.18)));
        var tonalFramesCount = 0;

        for (var fIdx = 0; fIdx < activeStarts.Count; fIdx++)
        {
            var start = activeStarts[fIdx];
            for (var i = 0; i < frameSize; i++)
                windowed[i] = workSamples[start + i] * hann[i];

            double meanMag = 0;
            for (var k = 0; k < numSemis; k++)
            {
                double bestAmp = 0;
                var baseC = k * 3;
                for (var sub = 0; sub < 3; sub++)
                {
                    var coeff = coeffs[baseC + sub];
                    double s0 = 0, s1 = 0, s2 = 0;
                    for (var i = 0; i < frameSize; i++)
                    {
                        s0 = windowed[i] + coeff * s1 - s2;
                        s2 = s1;
                        s1 = s0;
                    }
                    var power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
                    if (power > 0)
                    {
                        var amp = Math.Sqrt(power);
                        if (amp > bestAmp) bestAmp = amp;
                    }
                }
                rawMag[k] = bestAmp;
                meanMag += bestAmp;
            }
            meanMag /= numSemis;
            if (meanMag < 1e-7) continue;

            // Local spectral whitening: subtract surrounding chromatic floor (excluding [k-1..k+1]) to suppress broadband drums
            double maxWhite = 0;
            for (var k = 0; k < numSemis; k++)
            {
                double bgSum = 0;
                var bgCnt = 0;
                for (var d = -5; d <= 5; d++)
                {
                    if (d is >= -1 and <= 1) continue;
                    var nk = k + d;
                    if (nk >= 0 && nk < numSemis)
                    {
                        bgSum += rawMag[nk];
                        bgCnt++;
                    }
                }
                var bg = bgCnt > 0 ? bgSum / bgCnt : meanMag;
                var w = Math.Max(0.0, rawMag[k] - 0.78 * bg);
                whitened[k] = w;
                if (w > maxWhite) maxWhite = w;
            }

            if (maxWhite <= 1e-8) continue;

            // Broadband percussive transient gate: drum hits have low peak-to-floor crest
            var crest = maxWhite / (meanMag + 1e-9);
            var frameWeight = crest < 1.55 ? 0.14 : (crest < 2.1 ? 0.55 : 1.0);
            if (crest >= 1.55) tonalFramesCount++;

            // Log compression + 3rd harmonic (+19 semitones = P5) & 5th harmonic (+28 semitones = M3) de-weighting
            for (var k = 0; k < numSemis; k++)
                logSpec[k] = Math.Log(1.0 + 6.0 * (whitened[k] / maxWhite));

            for (var k = 0; k < numSemis; k++)
            {
                var baseVal = logSpec[k];
                if (baseVal <= 0.02) continue;
                if (k + 19 < numSemis)
                    logSpec[k + 19] = Math.Max(0.0, logSpec[k + 19] - 0.30 * baseVal);
                if (k + 28 < numSemis)
                    logSpec[k + 28] = Math.Max(0.0, logSpec[k + 28] - 0.12 * baseVal);
            }

            // Extract bass-register root candidates (MIDI 40..59 = E2..B3, k = 0..19) with octave reinforcement
            double maxBass = 0;
            var bassFrame = new double[20];
            for (var k = 0; k < 20; k++)
            {
                var bv = logSpec[k] + (k + 12 < numSemis ? 0.28 * logSpec[k + 12] : 0.0);
                bassFrame[k] = bv;
                if (bv > maxBass) maxBass = bv;
            }

            var inBody = fIdx >= skipIntroFrames;
            var inCadence = fIdx >= cadenceStartIdx;
            var relPos = (double)fIdx / Math.Max(1, activeStarts.Count - 1);
            var inEarlyHalf = relPos is >= 0.10 and <= 0.52;
            var inLateHalf = relPos is >= 0.65 and <= 0.98;

            for (var k = 0; k < numSemis; k++)
            {
                var pc = (minMidi + k) % 12;
                // Mild mid-register emphasis (guitar/piano chord body MIDI 48..74)
                var regW = k is >= 8 and <= 34 ? 1.0 : 0.78;
                var val = logSpec[k] * regW * frameWeight;
                if (inBody) fullChroma[pc] += val;
                if (inCadence) cadenceChroma[pc] += val;
                if (inEarlyHalf) earlyChroma[pc] += val;
                if (inLateHalf) lateChroma[pc] += val;
            }

            if (maxBass > 0.08)
            {
                for (var k = 0; k < 20; k++)
                {
                    if (bassFrame[k] < maxBass * 0.58) continue;
                    var pc = (minMidi + k) % 12;
                    var bVal = bassFrame[k] * frameWeight;
                    if (inBody) bassChroma[pc] += bVal;
                    if (inCadence) cadenceBass[pc] += bVal;
                    if (inEarlyHalf) earlyBass[pc] += bVal;
                    if (inLateHalf) lateBass[pc] += bVal;
                }
            }
        }

        NormalizeMaxInPlace(fullChroma);
        NormalizeMaxInPlace(bassChroma);
        NormalizeMaxInPlace(cadenceChroma);
        NormalizeMaxInPlace(cadenceBass);

        if (fullChroma.Max() <= 1e-8)
            return new AudioKeyEstimateResult(false, "未检测到足够清晰的乐音和声（可能为纯打击乐或环境噪音）。", [], new double[12], originalDurationSec);

        // 4. Score all 24 Major/Minor keys using multi-profile ensemble + diatonic purity + bass + ending cadence
        var scored = ScoreAll24Keys(fullChroma, bassChroma, cadenceChroma, cadenceBass);
        var top3 = scored.Take(3).ToList();
        var best = top3[0];
        var second = top3[1];

        // Compute honest calibrated confidence based on BOTH absolute fit AND margin over non-relative competitors
        var bestNonRelative = scored.First(c => !AreRelativeMajorMinor(best.TonicPitch, best.IsMinor, c.TonicPitch, c.IsMinor));
        var marginNonRel = Math.Max(0.0, best.Correlation - bestNonRelative.Correlation);
        var marginSecond = Math.Max(0.0, best.Correlation - second.Correlation);

        var chromaEntropyRatio = fullChroma.Sum() / 12.0; // closer to 1.0 = flat noisy chroma; closer to 0.35..0.55 = crisp tonal peaks
        var isNoisyOrFlat = tonalFramesCount < 3 || chromaEntropyRatio > 0.78 || best.Correlation < 0.34;
        var isLowConfidence = isNoisyOrFlat || marginNonRel < 0.045;

        var isAmbiguousRelative = AreRelativeMajorMinor(best.TonicPitch, best.IsMinor, second.TonicPitch, second.IsMinor) &&
                                  marginSecond < 0.055;

        var candidatesWithConf = top3.Select((c, idx) =>
        {
            var rawConf = (c.Correlation - 0.12) / 0.76 * 100.0 + (idx == 0 ? marginNonRel * 65.0 : 0.0);
            if (isNoisyOrFlat) rawConf = Math.Min(rawConf, 56.0);
            else if (isLowConfidence && idx == 0) rawConf = Math.Min(rawConf, 68.0);
            if (isAmbiguousRelative && idx == 0) rawConf = Math.Min(rawConf, 84.0);
            var conf = (int)Math.Clamp(Math.Round(rawConf), 18, 97);
            return c with { ConfidencePercent = conf };
        }).ToList();

        // Ensure strict monotonic confidence display across top 3 when correlations differ
        for (var i = 1; i < candidatesWithConf.Count; i++)
        {
            if (candidatesWithConf[i].ConfidencePercent >= candidatesWithConf[i - 1].ConfidencePercent &&
                candidatesWithConf[i].Correlation < candidatesWithConf[i - 1].Correlation)
            {
                candidatesWithConf[i] = candidatesWithConf[i] with { ConfidencePercent = Math.Max(15, candidatesWithConf[i - 1].ConfidencePercent - 2) };
            }
        }

        // 5. Check for mid/late-song key modulation (e.g. final chorus +1 or +2 semitones step-up!)
        string? modulationHint = null;
        if (!isSubLoopWindow && originalDurationSec >= 55.0 && activeStarts.Count >= 40)
        {
            NormalizeMaxInPlace(earlyChroma);
            NormalizeMaxInPlace(earlyBass);
            NormalizeMaxInPlace(lateChroma);
            NormalizeMaxInPlace(lateBass);
            if (earlyChroma.Max() > 0.1 && lateChroma.Max() > 0.1)
            {
                var earlyBest = ScoreAll24Keys(earlyChroma, earlyBass, earlyChroma, earlyBass)[0];
                var lateBest = ScoreAll24Keys(lateChroma, lateBass, lateChroma, lateBass)[0];
                if (earlyBest.Correlation >= 0.45 &&
                    lateBest.Correlation >= 0.45 &&
                    (earlyBest.TonicPitch != lateBest.TonicPitch || earlyBest.IsMinor != lateBest.IsMinor) &&
                    !AreRelativeMajorMinor(earlyBest.TonicPitch, earlyBest.IsMinor, lateBest.TonicPitch, lateBest.IsMinor))
                {
                    var semiShift = ((lateBest.TonicPitch - earlyBest.TonicPitch) % 12 + 12) % 12;
                    var shiftDesc = semiShift switch
                    {
                        1 => "升半音转调",
                        2 => "升全音转调",
                        _ => "段落转调"
                    };
                    modulationHint = $"⚠️ 检测到全曲疑似发生{shiftDesc}：前中段偏向「{earlyBest.DisplayName}」→ 后段/尾奏偏向「{lateBest.DisplayName}」！建议用上方「设为 A 点 / B 点」单独框选主歌或最后一遍副歌分段重测。";
                }
            }
        }

        // 6. Build guitar-teacher anti-misleading verification tip
        var verificationTip = BuildPedagogicalVerificationTip(candidatesWithConf, isAmbiguousRelative, isLowConfidence, centsOffset);

        var summary = isLowConfidence
            ? $"调性特征偏弱，暂估参考：{candidatesWithConf[0].DisplayName}（建议框选人声/伴奏清晰的副歌 A–B 段重测并叠听主和弦核验）"
            : $"参考调性：{candidatesWithConf[0].DisplayName}（置信度 {candidatesWithConf[0].ConfidencePercent}%），备选：{candidatesWithConf[1].DisplayName}";

        return new AudioKeyEstimateResult(
            Success: true,
            Message: summary,
            Candidates: candidatesWithConf,
            ChromaEnergy: fullChroma,
            AnalyzedSeconds: originalDurationSec,
            IsAmbiguousRelativePair: isAmbiguousRelative,
            IsLowConfidence: isLowConfidence,
            ModulationHint: modulationHint,
            VerificationTip: verificationTip,
            TuningCentsOffset: centsOffset,
            UsedLoopWindow: isSubLoopWindow);
    }

    private static List<KeyEstimateCandidate> ScoreAll24Keys(
        double[] fullChroma,
        double[] bassChroma,
        double[] cadenceChroma,
        double[] cadenceBass)
    {
        var chromaSum = Math.Max(1e-9, fullChroma.Sum());
        var hasBass = bassChroma.Max() > 1e-6;
        var hasCadence = cadenceChroma.Max() > 1e-6;
        var hasCadenceBass = cadenceBass.Max() > 1e-6;

        var list = new List<KeyEstimateCandidate>(24);
        for (var tonic = 0; tonic < 12; tonic++)
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
            var name = MusicTheoryCatalog.NoteName(tonic, pf);

            list.Add(ScoreSingleKey(tonic, isMinor: false, $"{name} 大调", fullChroma, chromaSum, bassChroma, hasBass, cadenceChroma, hasCadence, cadenceBass, hasCadenceBass));
            list.Add(ScoreSingleKey(tonic, isMinor: true, $"{name} 小调", fullChroma, chromaSum, bassChroma, hasBass, cadenceChroma, hasCadence, cadenceBass, hasCadenceBass));
        }

        return list.OrderByDescending(c => c.Correlation).ToList();
    }

    private static KeyEstimateCandidate ScoreSingleKey(
        int tonic,
        bool isMinor,
        string displayName,
        double[] fullChroma,
        double chromaSum,
        double[] bassChroma,
        bool hasBass,
        double[] cadenceChroma,
        bool hasCadence,
        double[] cadenceBass,
        bool hasCadenceBass)
    {
        var corrAS = PearsonCorrelation(fullChroma, isMinor ? AlbrechtMinorProfile : AlbrechtMajorProfile, tonic);
        var corrPop = PearsonCorrelation(fullChroma, isMinor ? ShaathPopMinorProfile : ShaathPopMajorProfile, tonic);
        var corrKS = PearsonCorrelation(fullChroma, isMinor ? MinorProfile : MajorProfile, tonic);

        // Diatonic scale purity (penalizes prominent notes outside the candidate 7-note scale)
        var scaleSemis = isMinor ? MinorScaleSemis : MajorScaleSemis;
        double inScale = 0, outScale = 0;
        for (var semi = 0; semi < 12; semi++)
        {
            var e = fullChroma[(tonic + semi) % 12];
            if (Array.IndexOf(scaleSemis, semi) >= 0)
                inScale += e;
            else if (isMinor && semi == 11) // harmonic minor V7 leading tone is idiomatic, half-weight in-scale
                inScale += 0.55 * e;
            else
                outScale += e;
        }
        var purity = (inScale - 1.05 * outScale) / chromaSum;

        var thirdSemi = isMinor ? 3 : 4;
        var triadScore = (1.0 * fullChroma[tonic] + 0.62 * fullChroma[(tonic + thirdSemi) % 12] + 0.58 * fullChroma[(tonic + 7) % 12]) / 2.20;

        var bassScore = hasBass
            ? 0.76 * bassChroma[tonic] + 0.24 * bassChroma[(tonic + 7) % 12]
            : triadScore;

        var cadHarm = hasCadence
            ? 0.55 * cadenceChroma[tonic] + 0.25 * cadenceChroma[(tonic + thirdSemi) % 12] + 0.20 * cadenceChroma[(tonic + 7) % 12]
            : triadScore;
        var cadScore = hasCadenceBass
            ? 0.56 * cadenceBass[tonic] + 0.44 * cadHarm
            : cadHarm;

        var totalScore =
            0.33 * corrAS +
            0.25 * corrPop +
            0.09 * corrKS +
            0.12 * purity +
            0.07 * triadScore +
            0.07 * bassScore +
            0.07 * cadScore;

        return new KeyEstimateCandidate(tonic, isMinor, displayName, totalScore, 0);
    }

    public static bool AreRelativeMajorMinor(int tonicA, bool minorA, int tonicB, bool minorB)
    {
        if (minorA == minorB) return false;
        var majTonic = minorA ? tonicB : tonicA;
        var minTonic = minorA ? tonicA : tonicB;
        return ((majTonic + 9) % 12) == ((minTonic % 12 + 12) % 12);
    }

    private static string BuildPedagogicalVerificationTip(
        IReadOnlyList<KeyEstimateCandidate> top,
        bool isAmbiguousRelative,
        bool isLowConfidence,
        int centsOffset)
    {
        var sb = new StringBuilder();
        if (top.Count >= 2 && isAmbiguousRelative)
        {
            var c0 = top[0];
            var c1 = top[1];
            var pf0 = MusicTheoryCatalog.PreferFlatsForTonic(c0.TonicPitch);
            var pf1 = MusicTheoryCatalog.PreferFlatsForTonic(c1.TonicPitch);
            var chord0 = MusicTheoryCatalog.NoteName(c0.TonicPitch, pf0) + (c0.IsMinor ? "m" : "");
            var chord1 = MusicTheoryCatalog.NoteName(c1.TonicPitch, pf1) + (c1.IsMinor ? "m" : "");
            sb.Append($"💡 关系大小调双生提示：「{c0.DisplayName}」与「{c1.DisplayName}」在吉他指板上共用完全相同的 7 个音阶音（爬音阶/即兴指型 100% 通用，不会弹错音）！流行歌（如 4-5-3-6 或 6-4-1-5）常在两者间游走——可在乐句收尾处点击下方「🎸 叠听 {chord0} 归宿」与「🎸 叠听 {chord1} 归宿」，听哪个和弦有彻底落叶归根的收束感即可一锤定音。");
        }
        else if (isLowConfidence)
        {
            sb.Append("⚠️ 当前片段和声对比度较低（可能含较长鼓点前奏、说唱或密集离调）。建议先播放找到副歌，用「设为 A 点 / B 点」框选 15～30 秒副歌再点检测，并用下方「🎸 叠听主和弦」由耳朵终审！");
        }
        else if (top.Count >= 1)
        {
            var c0 = top[0];
            var pf0 = MusicTheoryCatalog.PreferFlatsForTonic(c0.TonicPitch);
            var chord0 = MusicTheoryCatalog.NoteName(c0.TonicPitch, pf0) + (c0.IsMinor ? "m" : "");
            sb.Append($"✓ 耳朵 3 秒终审法：在原曲乐句收尾或副歌结尾处，点击下方「🎸 叠听 {chord0} 主和弦」，若与原曲融合稳定、毫无违和感，即可 100% 锁定本调！");
        }

        if (Math.Abs(centsOffset) >= 22)
        {
            var dir = centsOffset > 0 ? $"偏高约 +{centsOffset}" : $"偏低约 {centsOffset}";
            sb.Append($"\n🎸 音准提示：检测到原曲基准音相对标准 A=440Hz {dir} 音分（常见于老唱片/现场版或变速音频），若标准调弦吉他跟弹时感觉微飘并非定错调。");
        }

        return sb.ToString();
    }

    private static (float[] Samples, int SampleRate) PrepareLowPassAnalysisSignal(float[] input, int sampleRate)
    {
        if (sampleRate < 18000)
            return (input, sampleRate);

        var decim = Math.Max(2, sampleRate / 11025);
        var outSr = sampleRate / decim;
        if (outSr < 8000 || input.Length / decim < 1024)
            return (input, sampleRate);

        // 9-tap Hamming-windowed sinc low-pass filter (cutoff = 0.42 / decim) to prevent high-hat/harmonic aliasing
        const int halfTap = 4;
        var taps = new double[9];
        var fc = 0.42 / decim;
        double tapSum = 0;
        for (var i = -halfTap; i <= halfTap; i++)
        {
            var idx = i + halfTap;
            var sinc = i == 0 ? 2.0 * fc : Math.Sin(2.0 * Math.PI * fc * i) / (Math.PI * i);
            var win = 0.54 - 0.46 * Math.Cos(2.0 * Math.PI * idx / 8.0);
            taps[idx] = sinc * win;
            tapSum += taps[idx];
        }
        for (var i = 0; i < 9; i++)
            taps[i] /= tapSum;

        var outLen = input.Length / decim;
        var output = new float[outLen];
        var n = input.Length;
        for (var o = 0; o < outLen; o++)
        {
            var center = o * decim;
            double acc = 0;
            for (var t = -halfTap; t <= halfTap; t++)
            {
                var pos = center + t;
                if (pos < 0) pos = 0;
                else if (pos >= n) pos = n - 1;
                acc += input[pos] * taps[t + halfTap];
            }
            output[o] = (float)acc;
        }

        return (output, outSr);
    }

    private static int EstimateTuningOffsetCents(
        float[] samples,
        int sampleRate,
        int frameSize,
        double[] hann,
        List<int> activeStarts)
    {
        if (activeStarts.Count < 3)
            return 0;

        int[] candidateCents = [-36, -24, -12, 0, 12, 24, 36];
        var step = Math.Max(1, activeStarts.Count / 18);
        var windowed = new double[frameSize];
        var bestCents = 0;
        double bestSharpness = -1;

        foreach (var cents in candidateCents)
        {
            // Probe MIDI 55 (G3) .. MIDI 78 (F#5)
            var coeffs = new double[24];
            for (var k = 0; k < 24; k++)
            {
                var exactMidi = 55 + k + cents / 100.0;
                var freq = 440.0 * Math.Pow(2.0, (exactMidi - 69.0) / 12.0);
                coeffs[k] = 2.0 * Math.Cos(2.0 * Math.PI * freq / sampleRate);
            }

            double sharpness = 0;
            for (var idx = 0; idx < activeStarts.Count; idx += step)
            {
                var start = activeStarts[idx];
                for (var i = 0; i < frameSize; i++)
                    windowed[i] = samples[start + i] * hann[i];

                for (var k = 0; k < 24; k++)
                {
                    var c = coeffs[k];
                    double s0 = 0, s1 = 0, s2 = 0;
                    for (var i = 0; i < frameSize; i++)
                    {
                        s0 = windowed[i] + c * s1 - s2;
                        s2 = s1;
                        s1 = s0;
                    }
                    var power = s1 * s1 + s2 * s2 - c * s1 * s2;
                    if (power > 0)
                        sharpness += power * Math.Sqrt(power); // L3 norm rewards centered bin alignment
                }
            }

            // Slight prior favoring standard A=440Hz (cents == 0) unless detuning is clearly stronger
            if (cents == 0)
                sharpness *= 1.03;

            if (sharpness > bestSharpness)
            {
                bestSharpness = sharpness;
                bestCents = cents;
            }
        }

        return bestCents;
    }

    private static void NormalizeMaxInPlace(double[] arr)
    {
        var max = arr.Max();
        if (max > 1e-9)
        {
            for (var i = 0; i < arr.Length; i++)
                arr[i] /= max;
        }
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

    public static bool TryReadWavMono(string filePath, out float[] monoSamples, out int sampleRate, out string? error) =>
        TryReadWavMonoRange(filePath, startSeconds: 0, maxDurationSeconds: 180.0, out monoSamples, out sampleRate, out error);

    public static bool TryReadWavMonoRange(
        string filePath,
        double startSeconds,
        double maxDurationSeconds,
        out float[] monoSamples,
        out int sampleRate,
        out string? error)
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
                    var bytesPerFrame = Math.Max(1, channels * (bitsPerSample / 8));
                    var skipFrames = sampleRate > 0 && startSeconds > 0 ? (long)Math.Round(sampleRate * startSeconds) : 0L;
                    var skipBytes = Math.Min((long)chunkSize, skipFrames * bytesPerFrame);
                    if (skipBytes > 0)
                        fs.Position = Math.Min(fs.Length, fs.Position + skipBytes);

                    var remainingChunk = Math.Max(0L, chunkSize - skipBytes);
                    var clampedDur = Math.Clamp(maxDurationSeconds, 2.5, 240.0);
                    var maxBytes = sampleRate > 0 ? (long)(sampleRate * bytesPerFrame * clampedDur) : 16_000_000L;
                    var toRead = (int)Math.Min(Math.Min(remainingChunk, maxBytes), fs.Length - fs.Position);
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

    private static bool TryDecodeViaFfmpeg(
        string filePath,
        double startSeconds,
        double durationSeconds,
        out float[] monoSamples,
        out int sampleRate)
    {
        monoSamples = [];
        sampleRate = 11025;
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
            if (startSeconds >= 0.5)
            {
                psi.ArgumentList.Add("-ss");
                psi.ArgumentList.Add(startSeconds.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture));
            }
            psi.ArgumentList.Add("-t");
            psi.ArgumentList.Add(Math.Clamp(durationSeconds, 3.0, 210.0).ToString("0.##", System.Globalization.CultureInfo.InvariantCulture));
            psi.ArgumentList.Add("-i");
            psi.ArgumentList.Add(filePath);
            psi.ArgumentList.Add("-ac");
            psi.ArgumentList.Add("1");
            psi.ArgumentList.Add("-ar");
            psi.ArgumentList.Add("11025");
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
