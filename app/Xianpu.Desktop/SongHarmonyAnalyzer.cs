namespace Xianpu.Desktop;

public sealed record CapoOptionRecommendation(
    string TargetKey,
    int CapoFret,
    string CapoLabel,
    int BarreOccurrences,
    int TotalOccurrences,
    int UniqueBarreChords,
    int OpenStringResonanceCount,
    string BadgeText,
    string Reason,
    IReadOnlyList<string> PreviewChords,
    double Score);

public enum HarmonicRoleKind
{
    Diatonic,
    SlashInversion,
    SecondaryDominant,
    ModalInterchange,
    ChromaticColor
}

public sealed record ChordHarmonyInsight(
    string ChordName,
    string RomanLabel,
    HarmonicRoleKind RoleKind,
    string RoleBadge,
    string Explanation,
    int OccurrenceCount);

public sealed record SongHarmonyReport(
    string EffectiveKey,
    string ConcertKey,
    int CurrentCapo,
    int TotalChordPlacements,
    int CurrentBarreOccurrences,
    IReadOnlyList<string> DetectedPatterns,
    IReadOnlyList<ChordHarmonyInsight> ChordInsights,
    IReadOnlyList<CapoOptionRecommendation> CapoRecommendations);

public static class SongHarmonyAnalyzer
{
    private static readonly HashSet<string> AcousticGoldenKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "C", "G", "D", "A", "E",
        "Am", "Em", "Dm"
    };

    /// <summary>
    /// Analyzes a single chord's functional role within a given tonic &amp; mode,
    /// accurately identifying diatonic degrees, inversions, secondary dominants (V/x),
    /// and modal interchange / borrowed chords (iv, bVII, bVI, bIII, iiø7, etc.).
    /// </summary>
    public static (string Roman, HarmonicRoleKind Kind, string RoleBadge, string Explanation) ClassifyChordInKey(
        string chordSymbol,
        int tonicPitch,
        bool isMinorKey)
    {
        if (!ChordVoicingEngine.TryParseChord(chordSymbol, out var parsed))
            return (chordSymbol, HarmonicRoleKind.ChromaticColor, "自由色彩", "扩展或特殊记号和弦，用于营造特定声响色彩。");

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(tonicPitch);
        var relMajorTonic = isMinorKey ? (tonicPitch + 3) % 12 : ((tonicPitch % 12) + 12) % 12;
        var semiFromTonic = ((parsed.RootPitch - tonicPitch) % 12 + 12) % 12;
        var q = parsed.CanonicalQuality;
        var isMinorChord = q is "m" or "m7" or "m9" or "m6" || (q.StartsWith("m", StringComparison.Ordinal) && !q.StartsWith("maj", StringComparison.Ordinal));
        var isDomChord = q is "7" or "9" or "13" or "7sus4" or "7b9" or "7#9";
        var isHalfDim = q is "m7b5";
        var isDim = q is "dim" or "dim7";
        var isSusOrPower = q is "sus2" or "sus4" or "5" || parsed.IsPowerChord;
        var isMaj7Family = q.StartsWith("maj", StringComparison.Ordinal);
        var isMajorOrDomTriad = !isMinorChord && !isHalfDim && !isDim && !isSusOrPower && !isMaj7Family;
        var isMajorFamily = !isMinorChord && !isHalfDim && !isDim;

        string SlashSuffix()
        {
            if (!parsed.HasSlashBass) return "";
            var bassIv = ((parsed.BassPitch - parsed.RootPitch) % 12 + 12) % 12;
            return bassIv switch
            {
                3 or 4 => " (第一转位·3音低音)",
                7 => " (第二转位·5音低音)",
                10 or 11 => " (第三转位·7音低音)",
                _ => $" (/{MusicTheoryCatalog.NoteName(parsed.BassPitch, preferFlats)} 斜杠低音)"
            };
        }

        if (!isMinorKey)
        {
            // 1. Check Secondary Dominants in Major Key (Major triad or Dom7 on non-diatonic-major degrees)
            if (semiFromTonic == 4 && isMajorOrDomTriad) // III or III7 -> V/vi (e.g. E or E7 in C)
            {
                var target = MusicTheoryCatalog.NoteName((tonicPitch + 9) % 12, preferFlats) + "m";
                var roman = isDomChord ? "V7/vi" : "V/vi";
                return (roman, HarmonicRoleKind.SecondaryDominant, "副属离调",
                    $"【{roman} 副属和弦】将原本柔和的 iii 级升高三音变成大三/属七，产生强烈导音倾向解决到关系小调 {target}（华语与日系流行副歌必杀技）{SlashSuffix()}。");
            }
            if (semiFromTonic == 9 && isMajorOrDomTriad) // VI or VI7 -> V/ii (e.g. A or A7 in C)
            {
                var target = MusicTheoryCatalog.NoteName((tonicPitch + 2) % 12, preferFlats) + "m";
                var roman = isDomChord ? "V7/ii" : "V/ii";
                return (roman, HarmonicRoleKind.SecondaryDominant, "副属离调",
                    $"【{roman} 副属和弦】临时借用 {target} 的属和弦，强力牵引至二级 {target}，常用于开启 ii–V–I 走向{SlashSuffix()}。");
            }
            if (semiFromTonic == 2 && isMajorOrDomTriad) // II or II7 -> V/V (e.g. D or D7 in C)
            {
                var target = MusicTheoryCatalog.NoteName((tonicPitch + 7) % 12, preferFlats);
                var roman = isDomChord ? "V7/V" : "V/V";
                return (roman, HarmonicRoleKind.SecondaryDominant, "重属离调",
                    $"【{roman} 重属和弦】属和弦 {target} 的属和弦！在半终止或转调前制造明亮上扬的推进感{SlashSuffix()}。");
            }
            if (semiFromTonic == 0 && isDomChord) // I7 -> V7/IV (e.g. C7 in C)
            {
                var target = MusicTheoryCatalog.NoteName((tonicPitch + 5) % 12, preferFlats);
                return ("V7/IV", HarmonicRoleKind.SecondaryDominant, "副属离调",
                    $"【V7/IV 副属和弦】在主和弦加入 b7 音，瞬间产生推向下属 {target}（进入副歌或桥段）的蓝调/福音张力{SlashSuffix()}。");
            }
            if (semiFromTonic == 11 && isMajorOrDomTriad) // VII or VII7 -> V/iii (e.g. B7 in C)
            {
                var target = MusicTheoryCatalog.NoteName((tonicPitch + 4) % 12, preferFlats) + "m";
                var roman = isDomChord ? "V7/iii" : "V/iii";
                return (roman, HarmonicRoleKind.SecondaryDominant, "副属离调",
                    $"【{roman} 副属和弦】引向三级 {target} 的戏剧性离调属和弦（常见于 R&B 与动漫燃曲）{SlashSuffix()}。");
            }

            // 2. Check Modal Interchange / Parallel Minor Borrowings in Major Key
            if (semiFromTonic == 5 && (isMinorChord || q == "m6")) // iv (e.g. Fm or Fm6 in C)
            {
                return ("iv", HarmonicRoleKind.ModalInterchange, "同主音借用",
                    $"【iv 平行小调下属借用】全流行乐最经典的「催泪和弦」（常用于 IV → iv → I），利用 b6 音半音下行落回主和弦 5 音{SlashSuffix()}。");
            }
            if (semiFromTonic == 10 && isMajorOrDomTriad) // bVII (e.g. Bb or Bb7 in C)
            {
                return (isDomChord ? "bVII7" : "bVII", HarmonicRoleKind.ModalInterchange, "调式借用",
                    $"【bVII 混合利底亚/小调借用】既可构建大气摇滚感（bVI–bVII–I），也可作「后门进行 (iv–bVII7–I)」温暖回到主和弦{SlashSuffix()}。");
            }
            if (semiFromTonic == 8 && isMajorOrDomTriad) // bVI (e.g. Ab or Abmaj7 in C)
            {
                return ("bVI", HarmonicRoleKind.ModalInterchange, "同主音借用",
                    $"【bVI 平行小调借用】借自同主音自然小调的六级大三和弦，常构成 bVI → bVII → I 史诗级抬升终止{SlashSuffix()}。");
            }
            if (semiFromTonic == 3 && isMajorOrDomTriad) // bIII (e.g. Eb in C)
            {
                return ("bIII", HarmonicRoleKind.ModalInterchange, "同主音借用",
                    $"【bIII 平行小调借用】色彩硬朗鲜明，常见于摇滚 Riff 与蓝调调式互换{SlashSuffix()}。");
            }
            if (semiFromTonic == 2 && isHalfDim) // iiø7 (e.g. Dm7-5 in C)
            {
                return ("iiø7", HarmonicRoleKind.ModalInterchange, "同主音借用",
                    $"【iiø7 半减七借用】借自同主音小调的二级半减七，接 V7 → I 时兼具古典与爵士的浓郁深情{SlashSuffix()}。");
            }
            if (semiFromTonic is 1 or 6 or 8 && isDim) // #i°7 / #iv°7 / #v°7 passing diminished
            {
                var passLabel = semiFromTonic == 1 ? "#i°7" : semiFromTonic == 6 ? "#iv°7" : "#v°7";
                return (passLabel, HarmonicRoleKind.ChromaticColor, "半音经过减七",
                    $"【{passLabel} 半音经过减七】夹在相邻顺阶和弦之间做半音爬升连接，声部极度丝滑{SlashSuffix()}。");
            }

            // 3. Standard Diatonic Degrees in Major Key (verify chord quality matches diatonic expectation!)
            var roleKind = parsed.HasSlashBass ? HarmonicRoleKind.SlashInversion : HarmonicRoleKind.Diatonic;
            var badge = parsed.HasSlashBass ? "转位连接" : "调内顺阶";
            if (semiFromTonic == 0 && isMajorFamily)
                return ("I" + FormatQualityTag(q), roleKind, badge, $"【I 级主和弦】全曲调性中心与最稳归宿点{SlashSuffix()}。");
            if (semiFromTonic == 2 && (isMinorChord || isSusOrPower))
                return ("ii" + FormatMinorQualityTag(q), roleKind, badge, $"【ii 级下属功能】柔和推进桥梁，常接 V 级构成黄金 ii–V–I{SlashSuffix()}。");
            if (semiFromTonic == 4 && (isMinorChord || isSusOrPower))
                return ("iii" + FormatMinorQualityTag(q), roleKind, badge, $"【iii 级中音和弦】带淡淡抒情色彩，常承接 I→iii→IV 或 4536 走向{SlashSuffix()}。");
            if (semiFromTonic == 5 && isMajorFamily)
                return ("IV" + FormatQualityTag(q), roleKind, badge, $"【IV 级下属和弦】开阔明亮的情绪展开点，副歌起句高频首选{SlashSuffix()}。");
            if (semiFromTonic == 7 && isMajorFamily)
                return ("V" + FormatQualityTag(q), roleKind, badge, $"【V 级属和弦】全调最强回归张力，牵引旋律解决回 I 级主和弦{SlashSuffix()}。");
            if (semiFromTonic == 9 && (isMinorChord || isSusOrPower))
                return ("vi" + FormatMinorQualityTag(q), roleKind, badge, $"【vi 级关系小调主】叙事与感伤核心，可与 I 级代理互换{SlashSuffix()}。");
            if (semiFromTonic == 11 && (isHalfDim || isDim))
                return ("vii°", roleKind, badge, $"【vii° 级导音减和弦】内含三全音张力，弹唱中常与 V/7 第一转位互换{SlashSuffix()}。");

            return (ChordTranspose.ToDegree(chordSymbol, MusicTheoryCatalog.NoteName(relMajorTonic, preferFlats)),
                HarmonicRoleKind.ChromaticColor, "离调色彩", $"调外色彩过渡或同主音变化和弦，制造意外和声转折{SlashSuffix()}。");
        }

        // Minor Key Classification
        if (semiFromTonic == 7 && isMajorOrDomTriad) // V or V7 in minor (Harmonic minor dominant!)
        {
            var target = MusicTheoryCatalog.NoteName(tonicPitch, preferFlats) + "m";
            var roman = isDomChord ? "V7" : "V";
            return (roman, HarmonicRoleKind.SecondaryDominant, "和声小调属",
                $"【{roman} 和声小调属和弦】人为升高自然小调七级制造导音，强力拉回小调主和弦 {target}{SlashSuffix()}。");
        }
        if (semiFromTonic == 5 && isMajorOrDomTriad) // IV in minor (Dorian borrow!)
        {
            return (isDomChord ? "IV7" : "IV", HarmonicRoleKind.ModalInterchange, "多利亚借用",
                $"【IV 多利亚调式借用】将暗淡的 iv 级换为大三/属七（含还原6特征音），瞬间注入律动与希望感{SlashSuffix()}。");
        }
        if (semiFromTonic == 1 && isMajorOrDomTriad) // bII Neapolitan
        {
            return ("bII", HarmonicRoleKind.ModalInterchange, "弗里吉亚/那不勒斯",
                $"【bII 降二级大三和弦】极具异域与电影张力的下属替代和弦，常接 V7 → i{SlashSuffix()}。");
        }

        var minorRoleKind = parsed.HasSlashBass ? HarmonicRoleKind.SlashInversion : HarmonicRoleKind.Diatonic;
        var minorBadge = parsed.HasSlashBass ? "转位连接" : "小调顺阶";
        if (semiFromTonic == 0 && (isMinorChord || isSusOrPower))
            return ("i" + FormatMinorQualityTag(q), minorRoleKind, minorBadge, $"【i 级小调主和弦】全曲深沉稳定的调性中心{SlashSuffix()}。");
        if (semiFromTonic == 2 && (isHalfDim || isDim || isMinorChord))
            return (isHalfDim || isDim ? "ii°" : "ii", minorRoleKind, minorBadge, $"【ii° 级小调二级】半减张力极适合衔接 V7 → i 小调 2-5-1{SlashSuffix()}。");
        if (semiFromTonic == 3 && isMajorFamily)
            return ("bIII" + FormatQualityTag(q), minorRoleKind, minorBadge, $"【bIII 级关系大调主】小调中豁然开朗的明亮色彩支点{SlashSuffix()}。");
        if (semiFromTonic == 5 && (isMinorChord || isSusOrPower))
            return ("iv" + FormatMinorQualityTag(q), minorRoleKind, minorBadge, $"【iv 级小调下属】浓郁抒情的展开和弦{SlashSuffix()}。");
        if (semiFromTonic == 7 && (isMinorChord || isSusOrPower))
            return ("v" + FormatMinorQualityTag(q), minorRoleKind, minorBadge, $"【v 级自然小调属】比大三 V7 更柔和内敛的回归感{SlashSuffix()}。");
        if (semiFromTonic == 8 && isMajorFamily)
            return ("bVI" + FormatQualityTag(q), minorRoleKind, minorBadge, $"【bVI 级小调六级】大气恢弘，常用于 i–bVI–bIII–bVII 或 i–bVII–bVI–V7{SlashSuffix()}。");
        if (semiFromTonic == 10 && isMajorFamily)
            return ("bVII" + FormatQualityTag(q), minorRoleKind, minorBadge, $"【bVII 级小调七级】现代流行/摇滚小调顺滑推进核心{SlashSuffix()}。");

        return (ChordTranspose.ToDegree(chordSymbol, MusicTheoryCatalog.NoteName(tonicPitch, preferFlats) + "m"),
            HarmonicRoleKind.ChromaticColor, "离调色彩", $"调外经过或借用色彩和弦{SlashSuffix()}。");
    }

    private static string FormatQualityTag(string q) => q switch
    {
        "" => "",
        "maj7" => "maj7",
        "7" => "7",
        "add9" => "add9",
        "sus2" => "sus2",
        "sus4" => "sus4",
        "6" => "6",
        _ => q
    };

    private static string FormatMinorQualityTag(string q) => q switch
    {
        "m" => "",
        "m7" => "7",
        "m9" => "9",
        "m6" => "6",
        _ => ""
    };

    public static SongHarmonyReport AnalyzeSong(SongModel song, int maxRecommendations = 4)
    {
        var rawSelKey = !string.IsNullOrWhiteSpace(song.SelectedKey)
            ? song.SelectedKey.Trim()
            : (!string.IsNullOrWhiteSpace(song.OriginalKey) ? song.OriginalKey.Trim() : "C");

        var parsedSel = ChordTranspose.ReadKey(rawSelKey) ?? (0, false);
        var currentCapo = GuitarAudioService.ParseCapoFret(song.Capo);

        // Determine concert (sounding) key: if OriginalKey is explicitly set and SelectedKey == OriginalKey while Capo == 0, concert == SelectedKey;
        // Otherwise sounding pitch = SelectedKey.Pitch + currentCapo (unless OriginalKey was explicitly set and matches another pitch when Capo == 0)
        int concertPitch;
        if (currentCapo > 0)
        {
            concertPitch = (parsedSel.Pitch + currentCapo) % 12;
        }
        else if (!string.IsNullOrWhiteSpace(song.OriginalKey) && ChordTranspose.ReadKey(song.OriginalKey) is { } origParsed)
        {
            // When Capo is blank, SelectedKey shapes are at fret 0, so sounding pitch of the current sheet chords is parsedSel.Pitch;
            // keep parsedSel.Pitch as current sheet sounding pitch so applying a Capo recommendation shifts current chords accurately!
            concertPitch = parsedSel.Pitch;
            _ = origParsed;
        }
        else
        {
            concertPitch = parsedSel.Pitch;
        }

        var isMinor = parsedSel.Minor;
        var concertKeyName = BuildKeyName(concertPitch, isMinor);
        var effectiveKeyName = BuildKeyName(parsedSel.Pitch, isMinor);

        var allPlacements = new List<string>();
        var seqDedup = new List<string>();
        foreach (var line in song.Lines)
        {
            if (line.IsReferenceLine || line.Chords is null) continue;
            foreach (var c in line.Chords)
            {
                var norm = ChordCatalog.NormalizeChordName(c.Name);
                if (string.IsNullOrWhiteSpace(norm)) continue;
                allPlacements.Add(norm);
                if (seqDedup.Count == 0 || !string.Equals(seqDedup[^1], norm, StringComparison.OrdinalIgnoreCase))
                    seqDedup.Add(norm);
            }
        }

        var currentBarreOccurrences = allPlacements.Count(IsBarreChord);

        // 1. Chord-by-chord functional insights (ordered by first appearance)
        var counts = allPlacements
            .GroupBy(c => c, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Count(), StringComparer.OrdinalIgnoreCase);

        var insights = new List<ChordHarmonyInsight>();
        var seenChords = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var c in allPlacements)
        {
            if (!seenChords.Add(c)) continue;
            var (roman, kind, badge, exp) = ClassifyChordInKey(c, parsedSel.Pitch, isMinor);
            insights.Add(new ChordHarmonyInsight(c, roman, kind, badge, exp, counts[c]));
        }

        // 2. Classic progression formula signature detection
        var detectedPatterns = DetectProgressionSignatures(seqDedup, parsedSel.Pitch, isMinor);

        // 3. Ergonomic Capo + SelectedKey optimizer preserving exact concert pitch
        var recommendations = ComputeCapoRecommendations(
            allPlacements,
            seqDedup,
            parsedSel.Pitch,
            isMinor,
            concertPitch,
            maxRecommendations);

        return new SongHarmonyReport(
            EffectiveKey: effectiveKeyName,
            ConcertKey: concertKeyName,
            CurrentCapo: currentCapo,
            TotalChordPlacements: allPlacements.Count,
            CurrentBarreOccurrences: currentBarreOccurrences,
            DetectedPatterns: detectedPatterns,
            ChordInsights: insights,
            CapoRecommendations: recommendations);
    }

    private static List<CapoOptionRecommendation> ComputeCapoRecommendations(
        List<string> allPlacements,
        List<string> seqDedup,
        int currentSheetPitch,
        bool isMinor,
        int concertPitch,
        int maxResults)
    {
        if (allPlacements.Count == 0)
            return [];

        var candidates = new List<CapoOptionRecommendation>();

        // Test Capo frets 0 .. 8 (includes Eb -> G at Capo 8)
        for (var capo = 0; capo <= 8; capo++)
        {
            var shapeKeyPitch = ((concertPitch - capo) % 12 + 12) % 12;
            var targetKey = BuildKeyName(shapeKeyPitch, isMinor);
            var shiftFromCurrent = ((shapeKeyPitch - currentSheetPitch) % 12 + 12) % 12;
            var useFlats = ChordTranspose.PreferFlats(targetKey);

            var barreOccurrences = 0;
            var uniqueBarreSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var openStringTotal = 0;

            foreach (var raw in allPlacements)
            {
                var shifted = ChordTranspose.Shift(raw, shiftFromCurrent, useFlats) ?? raw;
                var norm = ChordCatalog.NormalizeChordName(shifted);
                var shape = ChordCatalog.ByName(norm);
                if (shape is not null)
                {
                    if (IsFullBarreShape(shape))
                    {
                        barreOccurrences++;
                        uniqueBarreSet.Add(norm);
                    }
                    openStringTotal += shape.Frets.Count(f => f == 0);
                }
            }

            var preview = seqDedup
                .Take(6)
                .Select(c => ChordCatalog.NormalizeChordName(ChordTranspose.Shift(c, shiftFromCurrent, useFlats) ?? c))
                .ToList();

            // Lower score = better playability!
            var barreRatio = (double)barreOccurrences / Math.Max(1, allPlacements.Count);
            var avgOpenStrings = (double)openStringTotal / Math.Max(1, allPlacements.Count);
            var goldenBonus = AcousticGoldenKeys.Contains(targetKey) ? -8.5 : 0.0;
            var capoPenalty = capo == 0 ? 0.0 : (capo <= 4 ? capo * 1.15 : 4.6 + (capo - 4) * 3.4);
            var score = barreRatio * 65.0 + uniqueBarreSet.Count * 4.2 - avgOpenStrings * 3.2 + goldenBonus + capoPenalty;

            var capoLabel = capo == 0 ? "不夹" : $"{capo} 品";
            var reason = barreOccurrences == 0
                ? $"全曲 0 大横按！采用 {targetKey} 调开放指法，空弦共鸣饱满且左手最轻松。"
                : $"全曲大横按降至 {barreOccurrences}/{allPlacements.Count} 处（仅 {uniqueBarreSet.Count} 个横按和弦：{string.Join("、", uniqueBarreSet.Take(3))}）。";

            candidates.Add(new CapoOptionRecommendation(
                TargetKey: targetKey,
                CapoFret: capo,
                CapoLabel: capoLabel,
                BarreOccurrences: barreOccurrences,
                TotalOccurrences: allPlacements.Count,
                UniqueBarreChords: uniqueBarreSet.Count,
                OpenStringResonanceCount: openStringTotal,
                BadgeText: "",
                Reason: reason,
                PreviewChords: preview,
                Score: score));
        }

        var ranked = candidates
            .OrderBy(c => c.Score)
            .Take(maxResults)
            .Select((c, idx) =>
            {
                var badge = idx == 0
                    ? (c.BarreOccurrences == 0 ? "★ 最佳推荐 · 零大横按" : "★ 最佳省力选调")
                    : (c.CapoFret == 0 ? "原把位不夹变调夹" : $"备选方案 {idx}");
                return c with { BadgeText = badge };
            })
            .ToList();

        return ranked;
    }

    private static List<string> DetectProgressionSignatures(List<string> seqChords, int tonicPitch, bool isMinor)
    {
        var found = new List<string>();
        if (seqChords.Count < 3) return found;

        var majorRef = isMinor ? (tonicPitch + 3) % 12 : ((tonicPitch % 12) + 12) % 12;
        var degSeq = new List<int>(seqChords.Count);
        var qualSeq = new List<string>(seqChords.Count);

        foreach (var c in seqChords)
        {
            if (ChordVoicingEngine.TryParseChord(c, out var p))
            {
                degSeq.Add(((p.RootPitch - majorRef) % 12 + 12) % 12);
                qualSeq.Add(p.CanonicalQuality);
            }
        }

        var chain = "-" + string.Join("-", degSeq) + "-";

        if (chain.Contains("-0-7-9-5-", StringComparison.Ordinal))
            found.Add("🌟 1–5–6–4 流行黄金四和弦循环");
        if (chain.Contains("-5-7-4-9-", StringComparison.Ordinal))
            found.Add("🍂 4–5–3–6 华语/日系王道抒情走向");
        if (chain.Contains("-0-7-9-4-5-0-", StringComparison.Ordinal))
            found.Add("🎻 1–5–6–3–4–1 卡农（Canon）经典级进");
        if (chain.Contains("-9-5-0-7-", StringComparison.Ordinal))
            found.Add("🔥 6–4–1–5 燃系副歌和声循环");
        if (chain.Contains("-2-7-0-", StringComparison.Ordinal))
            found.Add("🎷 2–5–1（ii–V–I）黄金功能终止式");
        if (chain.Contains("-9-7-5-4-", StringComparison.Ordinal))
            found.Add("💃 6–5–4–3（i–bVII–bVI–V）安达卢西亚下行");

        // Check IV -> iv -> I minor plagal cadence
        for (var i = 0; i + 2 < degSeq.Count; i++)
        {
            if (degSeq[i] == 5 && degSeq[i + 1] == 5 && degSeq[i + 2] == 0 &&
                !qualSeq[i].StartsWith("m", StringComparison.Ordinal) &&
                qualSeq[i + 1].StartsWith("m", StringComparison.Ordinal) &&
                !qualSeq[i + 1].StartsWith("maj", StringComparison.Ordinal))
            {
                found.Add("💧 IV → iv → I 同主音小调下属催泪终止");
                break;
            }
        }

        return found;
    }

    private static bool IsBarreChord(string chordName) =>
        IsFullBarreShape(ChordCatalog.ByName(chordName));

    private static bool IsFullBarreShape(ChordShape? shape) =>
        shape is not null &&
        (string.Equals(shape.Type, "barre", StringComparison.OrdinalIgnoreCase) ||
         (shape.Barre is { } b && b.EndString - b.FromString >= 3));

    private static string BuildKeyName(int pitch, bool isMinor)
    {
        string[] majors = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
        string[] minors = ["Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"];
        var p = ((pitch % 12) + 12) % 12;
        return isMinor ? minors[p] : majors[p];
    }
}
