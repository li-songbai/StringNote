using System.Text.RegularExpressions;

namespace Xianpu.Desktop;

public sealed record GuitarTuning(string Id, string Name, string Category, int[] OpenMidi);

public sealed record ScaleDefinition(
    string Id,
    string Name,
    string Category,
    int[] Intervals,
    bool IsMinorFamily,
    int[] TriadIntervals);

public sealed record CagedBoxInstance(
    string ShapeLetter,      // "C", "A", "G", "E", "D"
    string ColorHex,
    int OctaveOffset,
    int MinFret,
    int MaxFret,
    int[] LeftFrets,         // length 6 (string 0=6E .. 5=1e), left pentatonic note fret
    int[] RightFrets,        // length 6, right pentatonic note fret
    int?[] TriadFrets);      // length 6, embedded triad shape

public sealed record ThreeNpsBoxInstance(
    int PositionNumber,      // 1 .. 7
    string DegreeStartLabel, // e.g. "1级起", "2级起"
    string ColorHex,
    int MinFret,
    int MaxFret,
    int[] LeftFrets,         // length 6 (0=6E .. 5=1e), 1st note fret on string
    int[] RightFrets,        // length 6, 3rd note fret on string
    int[][] StringFrets);    // length 6, each length 3 exact frets on string

public sealed record DiatonicChordInfo(
    int DegreeNumber,        // 1..7
    string RomanNumeral,     // I, ii, iii, IV, V, vi, vii°
    string RootName,
    string TriadSymbol,
    string SeventhSymbol,
    int RootPitch);

public sealed record ChordStringDecode(
    int StringIndex,         // 0=6E .. 5=1e
    int? Fret,
    string IntervalLabel,    // R, 3, 5, b7 ... or "—"
    string IntervalRole,     // "root", "third", "fifth", "color", "mute"
    string ScaleDegreeLabel, // 1..7 or "—"
    string NoteWithOctave);  // e.g. "C3" or "×"

public sealed record CagedChordVoicing(
    ChordShape Shape,
    string? CagedLetter,     // "C" | "A" | "G" | "E" | "D" | null
    string BadgeText,        // e.g. "C 形" or "原位"
    string PositionHint,     // e.g. "开放" or "8品"
    string ColorHex);        // CAGED signature color or Pine Green

public enum VoicingLensKind
{
    AllPositions = 0,
    Triads123 = 1,
    Triads234 = 2,
    Triads345 = 3,
    ShellVoicings = 4
}

public sealed record VoiceLedStep(
    string ChordName,
    CagedChordVoicing Voicing,
    double FretShiftFromPrev);

public sealed record ProgressionStep(string ChordName, string Roman, int Beats = 4);

public sealed record ProgressionPreset(string Id, string Name, string Category, string KeyName, int Bpm, List<ProgressionStep> Steps);

public sealed record ProgressionSuggestion(string Label, string Reason, List<string> Chords);

public sealed record ChordReharmSuggestion(
    string Label,
    string FormulaBadge,
    string Reason,
    int TargetIndex,
    IReadOnlyList<ProgressionStep> ReplacementSteps,
    IReadOnlyList<ProgressionStep> FullSteps);

public enum TheoryLessonTier
{
    Beginner = 0,     // 🌱 初级 (01-07)
    Intermediate = 1, // 🎸 中级 (08-14)
    Advanced = 2,     // 🔥 进阶 (15-20)
    Master = 3        // ⚡ 高级 (21-28)
}

public sealed record TheoryGlossaryTerm(
    string TermCn,
    string TermEn,
    string PlainMeaning);

public sealed record FretboardLinkArrow(
    int FromStr,
    int FromFret,
    int ToStr,
    int ToFret,
    string Label,
    string ColorHex = "#D97706",
    bool Curved = true);

public sealed record FretboardTeachingOverlay(
    int[]? VisibleStrings = null,
    int? MinVisibleFret = null,
    int? MaxVisibleFret = null,
    int[]? VisibleIntervals = null,
    int[]? VisiblePitchClasses = null,
    IReadOnlyList<FretboardLinkArrow>? Arrows = null,
    int[]? PulseIntervals = null,
    int[]? PulsePitchClasses = null,
    bool ShowCapoDualFretNumbers = false,
    bool HideOutOfFocusNotes = true,
    bool ArrowsMatchAnyTonic = false,
    string? BannerHint = null);

public sealed record LessonCompareOption(
    string Label,
    string Hint,
    string ChordSymbol = "",
    int? TonicPitch = null,
    string ScaleId = "");

public sealed record LessonFretQuiz(
    string Prompt,
    int TargetPitchClass,
    int? RequiredStringIdx = null, // 0=6E .. 5=1e
    int? MinFret = null,
    int? MaxFret = null,
    string SuccessMessage = "精准命中目标音！");

public sealed record TheoryLessonStep(
    string StepTitle,
    string Body,
    int TonicPitch,
    string ScaleId,
    bool ShowCaged,
    string CagedFilter,      // "ALL", "C", "A", "G", "E", "D", or ""
    bool ShowCapsules,
    string HighlightChord = "",
    int Capo = 0,
    string TuningId = "standard",
    string KeyFormula = "",
    bool ShowThreeNps = false,
    int ThreeNpsPos = 0,
    FretboardLabelMode? PreferredLabelMode = null,
    IReadOnlyList<LessonCompareOption>? CompareItems = null,
    LessonFretQuiz? Quiz = null,
    FretboardTeachingOverlay? Overlay = null);

public sealed record TheoryLesson(
    string Id,
    string UnitName,
    string CodeBadge,
    string Title,
    string Summary,
    List<TheoryLessonStep> Steps,
    string PracticeDrillId = "",
    string PracticeChordSymbol = "",
    string PracticeProgressionId = "",
    string CustomProgressionChords = "",
    TheoryLessonTier Tier = TheoryLessonTier.Beginner,
    IReadOnlyList<TheoryGlossaryTerm>? Glossary = null,
    bool OpenTunerPortal = false,
    bool OpenRealSongDeckPortal = false,
    bool OpenEarTrainerPortal = false,
    string PracticeGrooveId = "");

public static partial class MusicTheoryCatalog
{
    private static readonly string[] SharpNotes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    private static readonly string[] FlatNotes = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

    public static readonly string[] TonicLabels = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

    private static readonly string[] DegreeLabels = ["1", "b2", "2", "b3", "3", "4", "#4", "5", "b6", "6", "b7", "7"];
    private static readonly string[] IntervalLabels = ["R", "b2", "2", "b3", "3", "4", "b5", "5", "#5", "6", "b7", "7"];

    public static readonly IReadOnlyList<GuitarTuning> Tunings =
    [
        new("standard", "标准调弦 (EADGBE)", "标准", [40, 45, 50, 55, 59, 64]),
        new("eb", "降半音 (Eb Ab Db Gb Bb Eb)", "降音", [39, 44, 49, 54, 58, 63]),
        new("d_std", "降全音 (DGCFAD)", "降音", [38, 43, 48, 53, 57, 62]),
        new("drop_d", "Drop D (DADGBE)", "Drop", [38, 45, 50, 55, 59, 64]),
        new("drop_c", "Drop C (CGCFAD)", "Drop", [36, 43, 48, 53, 57, 62]),
        new("open_d", "Open D (DADF#AD)", "开放", [38, 45, 50, 54, 57, 62]),
        new("open_g", "Open G (DGDGBD)", "开放", [38, 43, 50, 55, 59, 62]),
        new("dadgad", "DADGAD", "特殊", [38, 45, 50, 55, 57, 62]),
        new("facgce", "FACGCE (中西部情绪)", "特殊", [41, 45, 48, 55, 60, 64])
    ];

    public static readonly IReadOnlyList<ScaleDefinition> Scales =
    [
        // 常用
        new("major", "自然大调 (Major)", "常用", [0, 2, 4, 5, 7, 9, 11], false, [0, 4, 7]),
        new("natural_minor", "自然小调 (Natural Minor)", "常用", [0, 2, 3, 5, 7, 8, 10], true, [0, 3, 7]),
        new("major_pent", "大调五声音阶 (Major Pentatonic)", "常用", [0, 2, 4, 7, 9], false, [0, 4, 7]),
        new("minor_pent", "小调五声音阶 (Minor Pentatonic)", "常用", [0, 3, 5, 7, 10], true, [0, 3, 7]),
        new("major_blues", "大调 Blues", "常用", [0, 2, 3, 4, 7, 9], false, [0, 4, 7]),
        new("minor_blues", "小调 Blues", "常用", [0, 3, 5, 6, 7, 10], true, [0, 3, 7]),
        // 调式
        new("dorian", "多利亚 (Dorian)", "调式", [0, 2, 3, 5, 7, 9, 10], true, [0, 3, 7]),
        new("phrygian", "弗里吉亚 (Phrygian)", "调式", [0, 1, 3, 5, 7, 8, 10], true, [0, 3, 7]),
        new("lydian", "利底亚 (Lydian)", "调式", [0, 2, 4, 6, 7, 9, 11], false, [0, 4, 7]),
        new("mixolydian", "混合利底亚 (Mixolydian)", "调式", [0, 2, 4, 5, 7, 9, 10], false, [0, 4, 7]),
        new("locrian", "洛克里亚 (Locrian)", "调式", [0, 1, 3, 5, 6, 8, 10], true, [0, 3, 6]),
        // 和声与旋律小调
        new("harmonic_minor", "和声小调 (Harmonic Minor)", "和声/旋律小调", [0, 2, 3, 5, 7, 8, 11], true, [0, 3, 7]),
        new("melodic_minor", "爵士旋律小调 (Melodic Minor)", "和声/旋律小调", [0, 2, 3, 5, 7, 9, 11], true, [0, 3, 7]),
        new("phrygian_dom", "弗里吉亚属音阶", "和声/旋律小调", [0, 1, 4, 5, 7, 8, 10], false, [0, 4, 7]),
        new("lydian_dom", "利底亚属音阶", "和声/旋律小调", [0, 2, 4, 6, 7, 9, 10], false, [0, 4, 7]),
        new("altered", "变化属音阶 (Altered)", "和声/旋律小调", [0, 1, 3, 4, 6, 8, 10], false, [0, 4, 10]),
        // 对称与其他
        new("whole_tone", "全音音阶 (Whole Tone)", "对称/其他", [0, 2, 4, 6, 8, 10], false, [0, 4, 8]),
        new("wh_dim", "全半减音阶", "对称/其他", [0, 2, 3, 5, 6, 8, 9, 11], true, [0, 3, 6]),
        new("hw_dim", "半全减音阶", "对称/其他", [0, 1, 3, 4, 6, 7, 9, 10], false, [0, 4, 7]),
        new("chromatic", "半音阶 (Chromatic)", "对称/其他", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], false, [0, 4, 7])
    ];

    // Base C Major CAGED shapes on Standard tuning (string 0 = 6E .. string 5 = 1e)
    // Each shape's RightFrets coincides with the next shape's LeftFrets, creating interlocking C-A-G-E-D puzzle boxes!
    private static readonly (string Letter, string ColorHex, int[] LeftFrets, int[] RightFrets, int?[] TriadFrets)[] BaseCMajorCaged =
    [
        ("C", "#7C9A46", [0, 0, 0, 0, 1, 0], [3, 3, 2, 2, 3, 3], [null, 3, 2, 0, 1, 0]),
        ("A", "#D96B8A", [3, 3, 2, 2, 3, 3], [5, 5, 5, 5, 5, 5], [null, 3, 5, 5, 5, 3]),
        ("G", "#8B74C4", [5, 5, 5, 5, 5, 5], [8, 7, 7, 7, 8, 8], [8, 7, 5, 5, 5, 8]),
        ("E", "#4A8FD2", [8, 7, 7, 7, 8, 8], [10, 10, 10, 9, 10, 10], [8, 10, 10, 9, 8, 8]),
        ("D", "#39A089", [10, 10, 10, 9, 10, 10], [12, 12, 12, 12, 13, 12], [null, null, 10, 12, 13, 12])
    ];

    public static readonly IReadOnlyList<ProgressionPreset> ProgressionPresets =
    [
        new("pop_1564", "I–V–vi–IV · 流行万能", "常用循环", "C", 90, [new("C", "I"), new("G", "V"), new("Am", "vi"), new("F", "IV")]),
        new("ballad_4536251", "IV–V–iii–vi–ii–V–I · 抒情华语", "常用循环", "C", 80, [new("F", "IV"), new("G", "V"), new("Em", "iii"), new("Am", "vi"), new("Dm", "ii"), new("G", "V"), new("C", "I")]),
        new("canon", "I–V–vi–iii–IV–I–IV–V · 卡农走向", "常用循环", "C", 84, [new("C", "I"), new("G", "V"), new("Am", "vi"), new("Em", "iii"), new("F", "IV"), new("C", "I"), new("F", "IV"), new("G", "V")]),
        new("pop_1645", "I–vi–IV–V · 50s 经典", "常用循环", "G", 96, [new("G", "I"), new("Em", "vi"), new("C", "IV"), new("D", "V")]),
        new("minor_6415", "vi–IV–I–V · 燃系副歌", "小调走向", "G", 104, [new("Em", "vi"), new("C", "IV"), new("G", "I"), new("D", "V")]),
        new("andalusian", "i–bVII–bVI–V7 · 西班牙下行", "小调走向", "Am", 92, [new("Am", "i"), new("G", "bVII"), new("F", "bVI"), new("E7", "V7")]),
        new("jazz_251", "ii7–V7–Imaj7 · 爵士 2-5-1", "七和弦", "C", 88, [new("Dm7", "ii7"), new("G7", "V7"), new("Cmaj7", "Imaj7"), new("Cmaj7", "Imaj7")]),
        new("blues_12", "I7–IV7–V7 · 布鲁斯循环", "摇滚蓝调", "A", 96, [new("A7", "I7"), new("D7", "IV7"), new("A7", "I7"), new("E7", "V7"), new("D7", "IV7"), new("A7", "I7")])
    ];

    public static GuitarTuning GetTuning(string? id) =>
        Tunings.FirstOrDefault(t => string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase)) ?? Tunings[0];

    public static ScaleDefinition GetScale(string? id) =>
        Scales.FirstOrDefault(s => string.Equals(s.Id, id, StringComparison.OrdinalIgnoreCase)) ?? Scales[0];

    public static string NoteName(int pitchClass, bool preferFlats = false)
    {
        var pc = ((pitchClass % 12) + 12) % 12;
        return preferFlats ? FlatNotes[pc] : SharpNotes[pc];
    }

    public static string MidiToNoteWithOctave(int midi, bool preferFlats = false)
    {
        var pc = ((midi % 12) + 12) % 12;
        var octave = (midi / 12) - 1;
        return $"{NoteName(pc, preferFlats)}{octave}";
    }

    public static string GetDegreeLabel(int pitchClass, int tonicPitch) =>
        DegreeLabels[((pitchClass - tonicPitch) % 12 + 12) % 12];

    public static string GetIntervalLabel(int pitchClass, int rootPitch) =>
        IntervalLabels[((pitchClass - rootPitch) % 12 + 12) % 12];

    public static bool PreferFlatsForTonic(int tonicPitch) =>
        tonicPitch is 1 or 3 or 5 or 8 or 10; // Db, Eb, F, Ab, Bb

    public static int ParseCapoNumber(string? capoText)
    {
        if (string.IsNullOrWhiteSpace(capoText)) return 0;
        var match = Regex.Match(capoText, @"(\d{1,2})");
        return match.Success && int.TryParse(match.Groups[1].Value, out var n) ? Math.Clamp(n, 0, 11) : 0;
    }

    public static List<CagedBoxInstance> ComputeCagedBoxes(
        int tonicPitch,
        bool isMinorScale,
        GuitarTuning tuning,
        int maxFret = 17)
    {
        // CAGED 5 interlocking shapes are defined for standard-interval relative tunings (Standard, Eb, D)
        // Compute relative major tonic for minor scales so Am shares C Major's exact 5 interlocking shapes!
        var majorTonic = isMinorScale ? (tonicPitch + 3) % 12 : ((tonicPitch % 12) + 12) % 12;
        var tuningShift = 40 - tuning.OpenMidi[0]; // e.g. Eb standard shifts frets +1
        var isUniformStandardIntervals =
            tuning.OpenMidi[1] - tuning.OpenMidi[0] == 5 &&
            tuning.OpenMidi[2] - tuning.OpenMidi[1] == 5 &&
            tuning.OpenMidi[3] - tuning.OpenMidi[2] == 5 &&
            tuning.OpenMidi[4] - tuning.OpenMidi[3] == 4 &&
            tuning.OpenMidi[5] - tuning.OpenMidi[4] == 5;

        if (!isUniformStandardIntervals)
            return [];

        var baseShift = (majorTonic + tuningShift + 24) % 12;
        var result = new List<CagedBoxInstance>();

        for (var octaveShift = -12; octaveShift <= 12; octaveShift += 12)
        {
            var delta = baseShift + octaveShift;
            foreach (var (letter, color, lefts, rights, triad) in BaseCMajorCaged)
            {
                var shiftedLeft = new int[6];
                var shiftedRight = new int[6];
                var shiftedTriad = new int?[6];
                var minF = 99;
                var maxF = -99;

                for (var s = 0; s < 6; s++)
                {
                    shiftedLeft[s] = lefts[s] + delta;
                    shiftedRight[s] = rights[s] + delta;
                    shiftedTriad[s] = triad[s].HasValue ? triad[s]!.Value + delta : null;
                    if (shiftedLeft[s] < minF) minF = shiftedLeft[s];
                    if (shiftedRight[s] > maxF) maxF = shiftedRight[s];
                }

                // Include shapes that sit cleanly inside 0..maxFret
                if (minF >= 0 && maxF <= maxFret)
                {
                    result.Add(new CagedBoxInstance(
                        letter,
                        color,
                        octaveShift,
                        minF,
                        maxF,
                        shiftedLeft,
                        shiftedRight,
                        shiftedTriad));
                }
            }
        }

        return result.OrderBy(b => b.MinFret).ThenBy(b => b.MaxFret).ToList();
    }

    /// <summary>
    /// Resolves per-string [LeftFrets, RightFrets] for a CAGED box under the active scale.
    /// Pentatonic scales preserve the exact interlocking 2-notes-per-string CAGED puzzle span;
    /// 6/7/8-note scales expand inside the box window without duplicating adjacent strings' pitches
    /// and bridge any missing scale degrees across adjacent strings with minimal fret stretch
    /// (e.g. C Major A-shape includes 5A fret 2 [B] and 2B fret 6 [F]; G-shape includes 5A fret 8 [F] and 3G fret 4 [B]).
    /// </summary>
    public static (int[] LeftFrets, int[] RightFrets, int MinFret, int MaxFret) ComputeScaleAwareCagedSpan(
        CagedBoxInstance box,
        int tonicPitch,
        ScaleDefinition scale,
        GuitarTuning tuning,
        int capo = 0,
        int maxFret = 17)
    {
        if (scale.Intervals.Length <= 5)
            return ([.. box.LeftFrets], [.. box.RightFrets], box.MinFret, box.MaxFret);

        var scaleSet = new HashSet<int>(scale.Intervals.Select(iv => ((tonicPitch + iv) % 12 + 12) % 12));
        bool IsInScale(int s, int f) =>
            f >= capo && f <= maxFret && scaleSet.Contains(((tuning.OpenMidi[s] + f) % 12 + 12) % 12);

        var left = new int[6];
        var right = new int[6];
        var boxMin = Math.Max(capo, box.MinFret);
        var boxMax = Math.Min(maxFret, box.MaxFret);

        for (var s = 0; s < 6; s++)
        {
            left[s] = Math.Clamp(box.LeftFrets[s], capo, maxFret);
            right[s] = Math.Clamp(box.RightFrets[s], capo, maxFret);
            if (right[s] < left[s]) right[s] = left[s];
        }

        // Helper: actual lowest / highest in-scale MIDI pitch currently inside [left[s]..right[s]]
        int? MinMidiOn(int s)
        {
            for (var f = left[s]; f <= right[s]; f++)
                if (IsInScale(s, f)) return tuning.OpenMidi[s] + f;
            return null;
        }

        int? MaxMidiOn(int s)
        {
            for (var f = right[s]; f >= left[s]; f--)
                if (IsInScale(s, f)) return tuning.OpenMidi[s] + f;
            return null;
        }

        // Step 1: Include in-scale frets already inside [boxMin..boxMax] without duplicating adjacent strings' MIDI pitches.
        for (var s = 0; s < 6; s++)
        {
            var prevMaxMidi = s > 0 ? MaxMidiOn(s - 1) : null;
            for (var f = left[s] - 1; f >= boxMin; f--)
            {
                if (!IsInScale(s, f)) continue;
                var midi = tuning.OpenMidi[s] + f;
                if (prevMaxMidi.HasValue && midi <= prevMaxMidi.Value) break;
                left[s] = f;
            }

            var nextMinMidi = s < 5 ? MinMidiOn(s + 1) : null;
            for (var f = right[s] + 1; f <= boxMax; f++)
            {
                if (!IsInScale(s, f)) continue;
                var midi = tuning.OpenMidi[s] + f;
                if (nextMinMidi.HasValue && midi >= nextMinMidi.Value) break;
                right[s] = f;
            }
        }

        // Step 2: For 6/7/8-note scales (skip Chromatic), bridge any remaining missing scale degree(s)
        // between adjacent strings (s, s+1) using the optimal monotonic split with minimal fret stretch.
        if (scale.Intervals.Length < 10)
        {
            var curBoxMin = left.Min();
            var curBoxMax = right.Max();

            for (var s = 0; s < 5; s++)
            {
                var lowMax = MaxMidiOn(s);
                var highMin = MinMidiOn(s + 1);
                if (!lowMax.HasValue || !highMin.HasValue || highMin.Value - lowMax.Value <= 1)
                    continue;

                var missing = new List<int>(4);
                for (var m = lowMax.Value + 1; m < highMin.Value; m++)
                {
                    if (scaleSet.Contains(((m % 12) + 12) % 12))
                        missing.Add(m);
                }
                if (missing.Count == 0) continue;

                var bestScore = int.MaxValue;
                var bestRightS = right[s];
                var bestLeftNext = left[s + 1];

                for (var split = 0; split <= missing.Count; split++)
                {
                    var candRightS = split > 0 ? missing[split - 1] - tuning.OpenMidi[s] : right[s];
                    var candLeftNext = split < missing.Count ? missing[split] - tuning.OpenMidi[s + 1] : left[s + 1];

                    if (candRightS < left[s] || candRightS > maxFret) continue;
                    if (candLeftNext < capo || candLeftNext > right[s + 1]) continue;

                    var newMin = Math.Min(curBoxMin, candLeftNext);
                    var newMax = Math.Max(curBoxMax, candRightS);
                    var width = newMax - newMin;
                    var extraStretch = Math.Max(0, candRightS - right[s]) + Math.Max(0, left[s + 1] - candLeftNext);
                    var maxStringSpan = Math.Max(candRightS - left[s], right[s + 1] - candLeftNext);
                    var score = width * 100 + extraStretch * 15 + maxStringSpan * 5;

                    if (score < bestScore)
                    {
                        bestScore = score;
                        bestRightS = candRightS;
                        bestLeftNext = candLeftNext;
                    }
                }

                if (bestScore < int.MaxValue)
                {
                    right[s] = bestRightS;
                    left[s + 1] = bestLeftNext;
                    if (bestRightS > curBoxMax) curBoxMax = bestRightS;
                    if (bestLeftNext < curBoxMin) curBoxMin = bestLeftNext;
                }
            }
        }

        // Trim non-scale outer frets (important for altered/harmonic-minor/locrian scales whose
        // tonic-relative pentatonic endpoints may fall outside the scale) so outlines hug actual notes.
        for (var s = 0; s < 6; s++)
        {
            var firstIn = -1;
            var lastIn = -1;
            for (var f = left[s]; f <= right[s]; f++)
            {
                if (!IsInScale(s, f)) continue;
                if (firstIn < 0) firstIn = f;
                lastIn = f;
            }
            if (firstIn >= 0)
            {
                left[s] = firstIn;
                right[s] = lastIn;
            }
        }

        return (left, right, left.Min(), right.Max());
    }

    private static readonly string[] ThreeNpsColors =
    [
        "#2F6B48", "#3B82F6", "#8B5CF6", "#D97706", "#DB2777", "#0891B2", "#65A30D"
    ];

    /// <summary>
    /// Computes the 7 diagonal 3-Notes-Per-String (3NPS) positions across the neck for any 7-note scale
    /// (automatically promotes 5/6-note scales to their parent 7-note major/natural-minor scale).
    /// </summary>
    public static List<ThreeNpsBoxInstance> ComputeThreeNpsBoxes(
        int tonicPitch,
        ScaleDefinition scale,
        GuitarTuning tuning,
        int maxFret = 17)
    {
        var effScale = scale.Intervals.Length == 7
            ? scale
            : GetScale(scale.IsMinorFamily ? "natural_minor" : "major");

        var pcs = effScale.Intervals.Select(iv => ((tonicPitch + iv) % 12 + 12) % 12).ToArray();
        var pcSet = new HashSet<int>(pcs);
        var results = new List<ThreeNpsBoxInstance>(7);

        for (var posIdx = 0; posIdx < 7; posIdx++)
        {
            var startPc = pcs[posIdx];
            var baseFret6 = -1;
            for (var f = 0; f < 12; f++)
            {
                if (((tuning.OpenMidi[0] + f) % 12 + 12) % 12 == startPc)
                {
                    baseFret6 = f;
                    break;
                }
            }
            if (baseFret6 < 0) continue;

            // Build strictly 3 ascending scale notes per string from string 0 (6E) to string 5 (1e)
            var lefts = new int[6];
            var rights = new int[6];
            var strFrets = new int[6][];
            var valid = true;
            var lastMidi = tuning.OpenMidi[0] + baseFret6 - 1;
            var minF = 99;
            var maxF = -99;

            for (var s = 0; s < 6; s++)
            {
                var three = new List<int>(3);
                for (var f = 0; f <= maxFret + 4; f++)
                {
                    var midi = tuning.OpenMidi[s] + f;
                    if (midi <= lastMidi) continue;
                    if (!pcSet.Contains(((midi % 12) + 12) % 12)) continue;
                    three.Add(f);
                    lastMidi = midi;
                    if (three.Count == 3) break;
                }
                if (three.Count < 3 || three[2] > maxFret)
                {
                    valid = false;
                    break;
                }
                strFrets[s] = [three[0], three[1], three[2]];
                lefts[s] = three[0];
                rights[s] = three[2];
                if (three[0] < minF) minF = three[0];
                if (three[2] > maxF) maxF = three[2];
            }

            if (!valid) continue;

            var degLbl = GetDegreeLabel(startPc, tonicPitch);
            results.Add(new ThreeNpsBoxInstance(
                PositionNumber: posIdx + 1,
                DegreeStartLabel: $"{degLbl}级起",
                ColorHex: ThreeNpsColors[posIdx % ThreeNpsColors.Length],
                MinFret: minF,
                MaxFret: maxF,
                LeftFrets: lefts,
                RightFrets: rights,
                StringFrets: strFrets));
        }

        return results.OrderBy(x => x.MinFret).ToList();
    }

    public static List<DiatonicChordInfo> GetDiatonicChords(int tonicPitch, bool isMinor, bool preferFlats)
    {
        int[] intervals = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
        string[] romans = isMinor
            ? ["i", "ii°", "III", "iv", "v", "VI", "VII"]
            : ["I", "ii", "iii", "IV", "V", "vi", "vii°"];
        string[] triadQual = isMinor
            ? ["m", "dim", "", "m", "m", "", ""]
            : ["", "m", "m", "", "", "m", "dim"];
        string[] sevQual = isMinor
            ? ["m7", "m7-5", "maj7", "m7", "m7", "maj7", "7"]
            : ["maj7", "m7", "m7", "maj7", "7", "m7", "m7-5"];

        var list = new List<DiatonicChordInfo>(7);
        for (var i = 0; i < 7; i++)
        {
            var pc = (tonicPitch + intervals[i]) % 12;
            var root = NoteName(pc, preferFlats);
            list.Add(new DiatonicChordInfo(
                i + 1,
                romans[i],
                root,
                root + triadQual[i],
                root + sevQual[i],
                pc));
        }
        return list;
    }

    public static List<ChordStringDecode> DecodeChordStrings(
        ChordShape shape,
        int tonicPitch,
        GuitarTuning tuning,
        int capo,
        bool preferFlats)
    {
        var hasParsed = ChordVoicingEngine.TryParseChord(shape.Name, out var parsed);
        var chordRoot = hasParsed ? parsed.RootPitch : tonicPitch;
        var rows = new List<ChordStringDecode>(6);

        for (var s = 0; s < 6; s++)
        {
            var fret = s < shape.Frets.Length ? shape.Frets[s] : null;
            if (fret is null)
            {
                rows.Add(new ChordStringDecode(s, null, "—", "mute", "—", "×"));
                continue;
            }

            var midi = tuning.OpenMidi[s] + capo + fret.Value;
            var pc = ((midi % 12) + 12) % 12;
            var ivSemi = ((pc - chordRoot) % 12 + 12) % 12;
            var ivLabel = IntervalLabels[ivSemi];
            var role = ivSemi switch
            {
                0 => "root",
                3 or 4 => "third",
                7 => "fifth",
                _ => "color"
            };
            var degLabel = GetDegreeLabel(pc, tonicPitch);
            var noteLabel = MidiToNoteWithOctave(midi, preferFlats);
            rows.Add(new ChordStringDecode(s, fret, ivLabel, role, degLabel, noteLabel));
        }

        return rows;
    }

    public static List<int> GetChordMidiNotes(ChordShape shape, GuitarTuning tuning, int capo = 0)
    {
        var notes = new List<int>(6);
        for (var s = 0; s < 6; s++)
        {
            if (s < shape.Frets.Length && shape.Frets[s] is { } f)
                notes.Add(tuning.OpenMidi[s] + capo + f);
        }
        return notes;
    }

    public static List<ProgressionStep> ExtractSongProgression(SongModel? song, int maxChords = 8)
    {
        if (song is null) return [];
        var chords = new List<string>();
        foreach (var line in song.Lines)
        {
            if (line.IsReferenceLine) continue;
            foreach (var c in line.Chords)
            {
                var norm = ChordCatalog.NormalizeChordName(c.Name);
                if (string.IsNullOrWhiteSpace(norm)) continue;
                if (chords.Count == 0 || !string.Equals(chords[^1], norm, StringComparison.OrdinalIgnoreCase))
                    chords.Add(norm);
                if (chords.Count >= maxChords) break;
            }
            if (chords.Count >= maxChords) break;
        }

        if (chords.Count == 0) return [];
        var effectiveKey = string.IsNullOrWhiteSpace(song.SelectedKey) ? song.OriginalKey : song.SelectedKey;
        return chords.Select(c => new ProgressionStep(c, ChordTranspose.ToDegree(c, effectiveKey), 4)).ToList();
    }

    public static List<ProgressionSuggestion> SuggestSmootherProgressions(IReadOnlyList<string> chords, bool preferFlats)
    {
        if (chords.Count < 2) return [];

        // Strategy A: Smooth bass voice-leading using first/second inversion slash chords to keep bass steps <= 3 semitones
        var smoothA = new List<string>(chords);
        var changedA = 0;
        for (var i = 1; i < chords.Count; i++)
        {
            if (!ChordVoicingEngine.TryParseChord(smoothA[i - 1], out var prev)) continue;
            if (!ChordVoicingEngine.TryParseChord(smoothA[i], out var curr)) continue;
            if (curr.HasSlashBass) continue;

            var dist = CircularDist(prev.BassPitch, curr.BassPitch);
            if (dist <= 2) continue;

            // Try 3rd or 5th of curr as bass if it steps closer (1–2 semitones) to prev bass
            var bestAltBass = -1;
            var bestDist = dist;
            foreach (var pc in curr.AllPitches)
            {
                if (pc == curr.RootPitch) continue;
                var d = CircularDist(prev.BassPitch, pc);
                if (d < bestDist && d <= 2)
                {
                    bestDist = d;
                    bestAltBass = pc;
                }
            }

            if (bestAltBass >= 0)
            {
                smoothA[i] = $"{curr.DisplayName}/{NoteName(bestAltBass, preferFlats)}";
                changedA++;
            }
        }

        // Strategy B: Bass pedal / walking descent on chord #2 or #3
        var smoothB = new List<string>(chords);
        var changedB = 0;
        for (var i = 0; i < chords.Count - 1; i++)
        {
            if (!ChordVoicingEngine.TryParseChord(smoothB[i], out var curr)) continue;
            if (!ChordVoicingEngine.TryParseChord(smoothB[i + 1], out var next)) continue;
            if (curr.HasSlashBass) continue;

            // If curr -> next jumps by 4–5 semitones, invert curr on its 3rd closer to next bass
            int? third = curr.ThirdInterval is 3 or 4 ? (curr.RootPitch + curr.ThirdInterval.Value) % 12 : null;
            if (third is { } tPc && tPc != curr.RootPitch && CircularDist(tPc, next.BassPitch) is 1 or 2 && CircularDist(curr.BassPitch, next.BassPitch) > 2)
            {
                smoothB[i] = $"{curr.DisplayName}/{NoteName(tPc, preferFlats)}";
                changedB++;
                break;
            }
        }

        var suggestions = new List<ProgressionSuggestion>();
        if (changedA > 0)
            suggestions.Add(new ProgressionSuggestion("方案 A · 级进低音转位", "利用和弦三音/五音作斜杠低音，让根音走向变成半音/全音平滑衔接", smoothA));
        if (changedB > 0 && !smoothB.SequenceEqual(smoothA, StringComparer.OrdinalIgnoreCase))
            suggestions.Add(new ProgressionSuggestion("方案 B · 过渡转位连接", "在跳进和弦前使用第一转位牵引至下一个根音，听感更自然", smoothB));

        if (suggestions.Count == 0 && chords.Count >= 2 && ChordVoicingEngine.TryParseChord(chords[0], out var first))
        {
            // Fallback pedal bass suggestion
            var pedal = new List<string>(chords);
            var bassName = NoteName(first.RootPitch, preferFlats);
            if (pedal.Count > 1 && !pedal[1].Contains('/'))
                pedal[1] = $"{pedal[1]}/{bassName}";
            suggestions.Add(new ProgressionSuggestion("方案 A · 主音持续低音 (Pedal)", $"在第二和弦保留 {bassName} 低音形成平稳铺底感", pedal));
        }

        return suggestions;
    }

    public static List<ProgressionSuggestion> SuggestRicherProgressions(IReadOnlyList<string> chords, int tonicPitch, bool isMinor)
    {
        if (chords.Count == 0) return [];
        var diatonic = GetDiatonicChords(tonicPitch, isMinor, PreferFlatsForTonic(tonicPitch));

        string EnrichColor(string raw, bool addNinthStyle)
        {
            if (!ChordVoicingEngine.TryParseChord(raw, out var parsed) || parsed.HasSlashBass)
                return raw;

            var matchedDiatonic = diatonic.FirstOrDefault(d => d.RootPitch == parsed.RootPitch);
            if (parsed.CanonicalQuality == "")
            {
                if (matchedDiatonic is not null)
                {
                    if (matchedDiatonic.DegreeNumber == 5 || (isMinor && matchedDiatonic.DegreeNumber == 7))
                        return addNinthStyle ? $"{matchedDiatonic.RootName}9" : $"{matchedDiatonic.RootName}7";
                    if (matchedDiatonic.DegreeNumber is 1 or 4)
                        return addNinthStyle ? $"{matchedDiatonic.RootName}add9" : $"{matchedDiatonic.RootName}maj7";
                }
                // Secondary dominants in major keys (II / III / VI major triads) take dominant 7th rather than maj7
                var semi = ((parsed.RootPitch - tonicPitch) % 12 + 12) % 12;
                if (!isMinor && semi is 2 or 4 or 9)
                    return addNinthStyle ? $"{raw}9" : $"{raw}7";
                return addNinthStyle ? $"{raw}add9" : $"{raw}maj7";
            }
            if (parsed.CanonicalQuality == "m")
            {
                return addNinthStyle ? $"{raw}9" : $"{raw}7";
            }
            return raw;
        }

        var seventhVer = chords.Select(c => EnrichColor(c, addNinthStyle: false)).ToList();
        var folkAdd9Ver = chords.Select((c, idx) => EnrichColor(c, addNinthStyle: idx % 2 == 0)).ToList();
        var lushVer = chords.Select(c => EnrichColor(c, addNinthStyle: true)).ToList();

        var list = new List<ProgressionSuggestion>
        {
            new("方案 A · 流行七和弦色彩", "将主/下属大三和弦升级为 maj7、小三和弦升级为 m7，瞬间更有温暖氛围感", seventhVer),
            new("方案 B · 民谣 add9 / 6 混合", "交替加入 add9 与 6 和弦，保留清澈木吉他共鸣同时更有层次", folkAdd9Ver),
            new("方案 C · 现代九和弦延伸", "大量融入 add9 / m9 / 6 色彩音，适合 R&B / 抒情流行分解伴奏", lushVer)
        };
        return list;
    }

    /// <summary>
    /// Picks the most musical default temporary tonic for reharmonizing <paramref name="targetIndex"/>:
    /// prefers the following chord (wrapping around to bar 0 on the final turnaround bar) so players
    /// immediately get secondary II–V–I / V7 / Tritone Sub options resolving into the next chord.
    /// </summary>
    public static (int TempTonicPitch, bool TempIsMinor, string TargetChordLabel) ResolveDefaultTemporaryKey(
        IReadOnlyList<ProgressionStep> steps,
        int targetIndex,
        int songTonicPitch,
        bool songIsMinor)
    {
        if (steps.Count == 0 || targetIndex < 0 || targetIndex >= steps.Count)
            return (((songTonicPitch % 12) + 12) % 12, songIsMinor, "");

        var curStep = steps[targetIndex];
        ChordVoicingEngine.TryParseChord(curStep.ChordName, out var curParsed);

        if (steps.Count >= 2)
        {
            var nextIdx = (targetIndex + 1) % steps.Count;
            var nextStep = steps[nextIdx];
            if (ChordVoicingEngine.TryParseChord(nextStep.ChordName, out var nextParsed) &&
                (curParsed is null || nextParsed.RootPitch != curParsed.RootPitch))
            {
                var nextMinor = IsMinorQuality(nextParsed.CanonicalQuality);
                return (nextParsed.RootPitch, nextMinor, nextStep.ChordName);
            }
        }

        if (curParsed is not null)
            return (curParsed.RootPitch, IsMinorQuality(curParsed.CanonicalQuality), curStep.ChordName);

        return (((songTonicPitch % 12) + 12) % 12, songIsMinor, curStep.ChordName);
    }

    /// <summary>
    /// Generates non-destructive single-chord reharmonization &amp; temporary-key (tonicization) options
    /// for <paramref name="targetIndex"/> using <paramref name="tempTonicPitch"/> / <paramref name="tempIsMinor"/>
    /// as the temporary home key (e.g. reharmonizing C before F as Gm7 -> C7 in temporary F major).
    /// </summary>
    public static List<ChordReharmSuggestion> SuggestChordReharmonizations(
        IReadOnlyList<ProgressionStep> steps,
        int targetIndex,
        int songTonicPitch,
        bool songIsMinor,
        int tempTonicPitch,
        bool tempIsMinor)
    {
        if (steps.Count == 0 || targetIndex < 0 || targetIndex >= steps.Count)
            return [];

        var cur = steps[targetIndex];
        var beats = Math.Clamp(cur.Beats, 1, 8);
        var halfA = Math.Max(1, (beats + 1) / 2);
        var halfB = Math.Max(1, beats - halfA);

        var tPc = ((tempTonicPitch % 12) + 12) % 12;
        var preferFlatsTemp = PreferFlatsForTonic(tPc) || tPc is 5 or 10 or 3 or 8 or 1;
        var tempRootName = NoteName(tPc, preferFlatsTemp);
        var tempKeyTag = tempIsMinor ? $"{tempRootName}m" : tempRootName;

        var iiPc = (tPc + 2) % 12;
        var vPc = (tPc + 7) % 12;
        var bIIPc = (tPc + 1) % 12;
        var viiPc = (tPc + 11) % 12;
        var ivPc = (tPc + 5) % 12;
        var bVIIPc = (tPc + 10) % 12;

        var iiName = NoteName(iiPc, preferFlatsTemp) + (tempIsMinor ? "m7b5" : "m7");
        var v7Name = NoteName(vPc, preferFlatsTemp) + "7";
        var bII7Name = NoteName(bIIPc, preferFlats: true) + "7";
        var viiDim7Name = NoteName(viiPc, preferFlatsTemp) + "dim7";
        var ivm7Name = NoteName(ivPc, preferFlats: true) + "m7";
        var bVII7Name = NoteName(bVIIPc, preferFlats: true) + "7";

        var songKeyName = NoteName(((songTonicPitch % 12) + 12) % 12, PreferFlatsForTonic(songTonicPitch)) + (songIsMinor ? "m" : "");
        var curNormalized = ChordCatalog.NormalizeChordName(cur.ChordName);
        ChordVoicingEngine.TryParseChord(curNormalized, out var curParsed);

        var results = new List<ChordReharmSuggestion>();
        var seenSignatures = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddOption(string label, string formula, string reason, List<ProgressionStep> replacement)
        {
            var sig = string.Join("|", replacement.Select(s => $"{s.ChordName}:{s.Beats}"));
            if (!seenSignatures.Add(sig)) return;

            var full = new List<ProgressionStep>(steps.Count - 1 + replacement.Count);
            for (var i = 0; i < steps.Count; i++)
            {
                if (i == targetIndex) full.AddRange(replacement);
                else full.Add(steps[i]);
            }
            results.Add(new ChordReharmSuggestion(label, formula, reason, targetIndex, replacement, full));
        }

        // 1. Classic Secondary II–V–I (Tonicization): e.g. C (4b) -> Gm7 (2b) -> C7 (2b) resolving into F
        if (beats >= 2)
        {
            var iiRoman = tempIsMinor ? $"iiø7/{tempKeyTag}" : $"ii7/{tempKeyTag}";
            var vRoman = $"V7/{tempKeyTag}";
            AddOption(
                tempIsMinor ? $"小调离调 2–5–1（向 {tempKeyTag} 解决）" : $"离调 2–5–1 拆拍（以 {tempKeyTag} 为临时首调）",
                $"{iiRoman} → {vRoman} → {tempKeyTag}",
                tempIsMinor
                    ? $"把 {curNormalized} 拆成半减七 {iiName} + 属七 {v7Name}，强烈牵引并优雅落入小调目标 {tempKeyTag}。"
                    : $"将 {tempKeyTag} 视作临时 1 级，把 {curNormalized} 拆成 {iiName} ({halfA}拍) → {v7Name} ({halfB}拍)，流行与爵士最经典的丝滑离调推进。",
                [
                    new ProgressionStep(iiName, iiRoman, halfA),
                    new ProgressionStep(v7Name, vRoman, halfB)
                ]);
        }

        // 2. Secondary Dominant Push: Current (2b) -> V7/Target (2b), or V7/Target full bar
        if (beats >= 2 && !string.Equals(curNormalized, v7Name, StringComparison.OrdinalIgnoreCase))
        {
            AddOption(
                $"副属属七推进（保留原和弦 + 牵引 {tempKeyTag}）",
                $"{cur.Roman} → V7/{tempKeyTag}",
                $"前半小节保留 {curNormalized} 稳定听感，后半小节挂入 {v7Name}（含导音与七音三全音张力），立刻拉出指向 {tempKeyTag} 的强烈推进感。",
                [
                    new ProgressionStep(curNormalized, cur.Roman, halfA),
                    new ProgressionStep(v7Name, $"V7/{tempKeyTag}", halfB)
                ]);
        }

        // 3. Jazz Tritone Substitution (ii7 -> bII7 -> I chromatic bass walkdown!)
        if (beats >= 2)
        {
            var iiRoman = tempIsMinor ? $"iiø7/{tempKeyTag}" : $"ii7/{tempKeyTag}";
            AddOption(
                $"爵士三全音代理（半音低音滑落至 {tempKeyTag}）",
                $"{iiRoman} → bII7/{tempKeyTag} → {tempKeyTag}",
                $"用 {bII7Name} 替代 {v7Name}（两者共享核心三全音），低音形成 {NoteName(iiPc, preferFlatsTemp)} → {NoteName(bIIPc, true)} → {tempRootName} 的高级半音下行。",
                [
                    new ProgressionStep(iiName, iiRoman, halfA),
                    new ProgressionStep(bII7Name, $"bII7/{tempKeyTag}", halfB)
                ]);
        }

        // 4. Chromatic Passing Diminished 7th (Current -> vii°7/Target -> Target)
        if (beats >= 2)
        {
            AddOption(
                $"经过减七半音爬升（指向 {tempKeyTag}）",
                $"{cur.Roman} → vii°7/{tempKeyTag} → {tempKeyTag}",
                $"在后半小节插入半音低音减七和弦 {viiDim7Name}，低音贴着半音 {NoteName(viiPc, preferFlatsTemp)} → {tempRootName} 丝滑爬进目标和弦，常见于日系流行与港台金曲。",
                [
                    new ProgressionStep(curNormalized, cur.Roman, halfA),
                    new ProgressionStep(viiDim7Name, $"vii°7/{tempKeyTag}", halfB)
                ]);
        }

        // 5. Smooth Slash-Bass Inversion leading by 1-2 semitones into tempTonicPitch
        if (curParsed is not null && !curParsed.HasSlashBass)
        {
            var thirdSemi = IsMinorQuality(curParsed.CanonicalQuality) ? 3 : 4;
            var thirdPc = (curParsed.RootPitch + thirdSemi) % 12;
            var fifthPc = (curParsed.RootPitch + 7) % 12;
            var curDist = CircularDist(curParsed.RootPitch, tPc);
            var thirdDist = CircularDist(thirdPc, tPc);
            var fifthDist = CircularDist(fifthPc, tPc);

            int? bestBass = null;
            if (thirdDist is 1 or 2 && thirdDist < curDist) bestBass = thirdPc;
            else if (fifthDist is 1 or 2 && fifthDist < curDist) bestBass = fifthPc;

            if (bestBass is { } bassPc)
            {
                var bassName = NoteName(bassPc, preferFlatsTemp);
                var slashName = $"{curNormalized}/{bassName}";
                AddOption(
                    $"斜杠转位低音衔接（{bassName} → {tempRootName}）",
                    $"{cur.Roman} (转位) → {tempKeyTag}",
                    $"不改变和声功能，仅把 {curNormalized} 的低音改由 {bassName} 担当，让贝斯线与目标 {tempRootName} 仅差 {CircularDist(bassPc, tPc)} 个半音。",
                    [new ProgressionStep(slashName, cur.Roman, beats)]);
            }
        }

        // 6. Backdoor II–V (iv7 -> bVII7 -> I) for Major temporary tonics (soulful R&B / Neo-Soul)
        if (!tempIsMinor && beats >= 2)
        {
            AddOption(
                $"后门进行 Backdoor（柔情 R&B 落回 {tempKeyTag}）",
                $"iv7/{tempKeyTag} → bVII7/{tempKeyTag} → {tempKeyTag}",
                $"从 {tempKeyTag} 同主音小调借用 {ivm7Name} → {bVII7Name} 温柔滑回 {tempKeyTag}，避开直白属七味，极具都会 R&B / 抒情电影感。",
                [
                    new ProgressionStep(ivm7Name, $"iv7/{tempKeyTag}", halfA),
                    new ProgressionStep(bVII7Name, $"bVII7/{tempKeyTag}", halfB)
                ]);
        }

        // 7. Minor Subdominant Borrow (Major IV -> iv, e.g. F -> Fm) when current chord is Major
        if (curParsed is not null && curParsed.CanonicalQuality is "" or "maj7" or "add9" && beats >= 2)
        {
            var curRoot = NoteName(curParsed.RootPitch, PreferFlatsForTonic(songTonicPitch));
            var minorBorrow = $"{curRoot}m";
            AddOption(
                $"同主音小调借用（{curNormalized} → {minorBorrow} 催泪色彩）",
                $"{cur.Roman} → {ChordTranspose.ToDegree(minorBorrow, songKeyName)}",
                $"前半小节保持明亮大三 {curNormalized}，后半小节降三音切入 {minorBorrow}，瞬间带出华语抒情与英伦摇滚经典的淡淡忧伤感。",
                [
                    new ProgressionStep(curNormalized, cur.Roman, halfA),
                    new ProgressionStep(minorBorrow, ChordTranspose.ToDegree(minorBorrow, songKeyName), halfB)
                ]);
        }

        return results;
    }

    /// <summary>
    /// Builds a custom user-entered single-bar reharmonization (e.g. "Gm7, C7" or "Gm9 Gb7")
    /// splitting the target bar's beats automatically without altering total progression length.
    /// </summary>
    public static ChordReharmSuggestion? BuildCustomChordReharm(
        IReadOnlyList<ProgressionStep> steps,
        int targetIndex,
        string rawInput,
        int songTonicPitch,
        bool songIsMinor,
        int tempTonicPitch,
        bool tempIsMinor)
    {
        if (steps.Count == 0 || targetIndex < 0 || targetIndex >= steps.Count || string.IsNullOrWhiteSpace(rawInput))
            return null;

        var tokens = rawInput
            .Split([',', '，', ' ', '→', '-', ';', '；'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(ChordCatalog.NormalizeChordName)
            .Where(t => !string.IsNullOrWhiteSpace(t) && ChordVoicingEngine.TryParseChord(t, out _))
            .Take(4)
            .ToList();
        if (tokens.Count == 0)
            return null;

        var totalBeats = Math.Clamp(steps[targetIndex].Beats, 1, 8);
        var songKeyName = NoteName(((songTonicPitch % 12) + 12) % 12, PreferFlatsForTonic(songTonicPitch)) + (songIsMinor ? "m" : "");
        var tPc = ((tempTonicPitch % 12) + 12) % 12;
        var tempRoot = NoteName(tPc, PreferFlatsForTonic(tPc));
        var tempKeyTag = tempIsMinor ? $"{tempRoot}m" : tempRoot;

        var replacement = new List<ProgressionStep>(tokens.Count);
        var baseBeats = Math.Max(1, totalBeats / tokens.Count);
        var remainder = Math.Max(0, totalBeats - baseBeats * tokens.Count);
        for (var i = 0; i < tokens.Count; i++)
        {
            var b = baseBeats + (i < remainder ? 1 : 0);
            var degSong = ChordTranspose.ToDegree(tokens[i], songKeyName);
            var degTemp = ChordTranspose.ToDegree(tokens[i], tempKeyTag);
            // If non-diatonic to song key, annotate relative to temporary key for clarity
            var roman = degSong.Contains('#') || degSong.Contains('b')
                ? $"{degTemp}/{tempKeyTag}"
                : degSong;
            replacement.Add(new ProgressionStep(tokens[i], roman, b));
        }

        var full = new List<ProgressionStep>(steps.Count - 1 + replacement.Count);
        for (var i = 0; i < steps.Count; i++)
        {
            if (i == targetIndex) full.AddRange(replacement);
            else full.Add(steps[i]);
        }

        return new ChordReharmSuggestion(
            Label: $"自定义离调编配（以 {tempKeyTag} 为参照）",
            FormulaBadge: string.Join(" → ", replacement.Select(r => $"{r.ChordName}({r.Beats}拍)")),
            Reason: "自定义替换/拆拍方案，可先点「试听衔接」听效果再决定是否应用到上方主走向。",
            TargetIndex: targetIndex,
            ReplacementSteps: replacement,
            FullSteps: full);
    }

    private static bool IsMinorQuality(string canonicalQuality) =>
        canonicalQuality.StartsWith('m') && !canonicalQuality.StartsWith("maj", StringComparison.OrdinalIgnoreCase);

    private static int CircularDist(int a, int b)
    {
        var d = Math.Abs(a - b) % 12;
        return Math.Min(d, 12 - d);
    }

    public static IReadOnlyList<TheoryLesson> Lessons { get; } = BuildLessons();


    /// <summary>
    /// Returns all playable neck positions for a chord, prioritizing the 5 textbook CAGED hand shapes
    /// (C / A / G / E / D) ordered smoothly from the nut up the neck for major/minor/7/maj7/m7 chords,
    /// plus ergonomic derived voicings for extended, altered, or slash chords.
    /// </summary>
    public static List<CagedChordVoicing> GetCagedChordVoicings(string chordSymbol)
    {
        var normalized = ChordCatalog.NormalizeChordName(chordSymbol);
        if (string.IsNullOrWhiteSpace(normalized))
            return [];

        var results = new List<CagedChordVoicing>();
        var seenKeys = new HashSet<string>(StringComparer.Ordinal);

        if (ChordVoicingEngine.TryParseChord(normalized, out var parsed) &&
            !parsed.HasSlashBass &&
            parsed.CanonicalQuality is "" or "m" or "7" or "maj7" or "m7")
        {
            var cagedDefs = BuildCagedFiveTemplates(parsed.RootPitch, parsed.CanonicalQuality, normalized);
            foreach (var item in cagedDefs.OrderBy(x => GetMinFretSortKey(x.Shape.Frets)))
            {
                var fp = string.Join(",", item.Shape.Frets.Select(f => f?.ToString() ?? "x"));
                if (seenKeys.Add(fp))
                    results.Add(item);
            }
        }

        // Supplement with ChordCatalog candidates (or use them exclusively for slash / extended chords)
        var candidates = ChordCatalog.GetCandidates(normalized, maxResults: 8);
        var extraIndex = 1;
        foreach (var cand in candidates)
        {
            var fp = string.Join(",", cand.Frets.Select(f => f?.ToString() ?? "x"));
            if (!seenKeys.Add(fp))
                continue;
            if (results.Count >= 8)
                break;

            var posHint = FormatPositionHint(cand.Frets);
            results.Add(new CagedChordVoicing(
                cand,
                CagedLetter: null,
                BadgeText: results.Count < 5 && !string.IsNullOrWhiteSpace(cand.Label) ? cand.Label : $"把位 {extraIndex}",
                PositionHint: posHint,
                ColorHex: "#2F6B48"));
            extraIndex++;
        }

        // Promote user custom voicing or primary curated shape to index 0 while retaining CAGED badge if frets match
        var primary = ChordCatalog.ByName(normalized);
        if (primary is not null)
        {
            var primaryFp = string.Join(",", primary.Frets.Select(f => f?.ToString() ?? "x"));
            var matchIdx = results.FindIndex(r =>
                string.Equals(string.Join(",", r.Shape.Frets.Select(f => f?.ToString() ?? "x")), primaryFp, StringComparison.Ordinal));
            if (matchIdx > 0)
            {
                var matched = results[matchIdx];
                if (string.Equals(primary.Type, "custom", StringComparison.OrdinalIgnoreCase))
                {
                    matched = matched with
                    {
                        Shape = primary,
                        BadgeText = string.IsNullOrWhiteSpace(matched.CagedLetter) ? "自定义" : $"{matched.CagedLetter}形 · 自定义"
                    };
                }
                results.RemoveAt(matchIdx);
                results.Insert(0, matched);
            }
            else if (matchIdx == 0 && string.Equals(primary.Type, "custom", StringComparison.OrdinalIgnoreCase))
            {
                var first = results[0];
                results[0] = first with
                {
                    Shape = primary,
                    BadgeText = string.IsNullOrWhiteSpace(first.CagedLetter) ? "自定义" : $"{first.CagedLetter}形 · 自定义"
                };
            }
            else if (matchIdx < 0)
            {
                var isCustom = string.Equals(primary.Type, "custom", StringComparison.OrdinalIgnoreCase);
                results.Insert(0, new CagedChordVoicing(
                    primary,
                    CagedLetter: null,
                    BadgeText: isCustom ? "自定义" : (!string.IsNullOrWhiteSpace(primary.Label) ? primary.Label : "常用指法"),
                    PositionHint: FormatPositionHint(primary.Frets),
                    ColorHex: "#2F6B48"));
                if (results.Count > 8)
                    results.RemoveAt(results.Count - 1);
            }
        }

        return results;
    }

    private static List<CagedChordVoicing> BuildCagedFiveTemplates(int rootPitch, string quality, string displayName)
    {
        // Base open root pitches for CAGED: C=0, A=9, G=7, E=4, D=2
        (string Letter, string ColorHex, int BaseRoot)[] shapes =
        [
            ("C", "#7C9A46", 0),
            ("A", "#D96B8A", 9),
            ("G", "#8B74C4", 7),
            ("E", "#4A8FD2", 4),
            ("D", "#39A089", 2)
        ];

        var list = new List<CagedChordVoicing>(5);
        foreach (var (letter, colorHex, baseRoot) in shapes)
        {
            var d = (rootPitch - baseRoot + 12) % 12;
            int?[]? frets = null;
            int[]? fingers = null;
            BarreShape? barre = null;

            switch (quality)
            {
                case "":
                    switch (letter)
                    {
                        case "C":
                            frets = [null, d + 3, d + 2, d, d + 1, d];
                            fingers = d == 0 ? [0, 3, 2, 0, 1, 0] : [0, 4, 3, 1, 2, 1];
                            barre = d > 0 ? new(d, 3, 5) : null;
                            break;
                        case "A":
                            frets = [null, d, d + 2, d + 2, d + 2, d];
                            fingers = d == 0 ? [0, 0, 1, 2, 3, 0] : [0, 1, 3, 3, 3, 1];
                            barre = d > 0 ? new(d, 1, 5) : null;
                            break;
                        case "G":
                            frets = [d + 3, d + 2, d, d, d, d + 3];
                            fingers = d == 0 ? [2, 1, 0, 0, 0, 3] : [3, 2, 1, 1, 1, 4];
                            barre = d > 0 ? new(d, 2, 4) : null;
                            break;
                        case "E":
                            frets = [d, d + 2, d + 2, d + 1, d, d];
                            fingers = d == 0 ? [0, 2, 3, 1, 0, 0] : [1, 3, 4, 2, 1, 1];
                            barre = d > 0 ? new(d, 0, 5) : null;
                            break;
                        case "D":
                            frets = [null, null, d, d + 2, d + 3, d + 2];
                            fingers = d == 0 ? [0, 0, 0, 1, 3, 2] : [0, 0, 1, 2, 4, 3];
                            break;
                    }
                    break;

                case "m":
                    switch (letter)
                    {
                        case "C":
                            frets = [null, d + 3, d + 1, d, d + 1, null];
                            fingers = d == 0 ? [0, 3, 1, 0, 2, 0] : [0, 4, 2, 1, 3, 0];
                            break;
                        case "A":
                            frets = [null, d, d + 2, d + 2, d + 1, d];
                            fingers = d == 0 ? [0, 0, 2, 3, 1, 0] : [0, 1, 3, 4, 2, 1];
                            barre = d > 0 ? new(d, 1, 5) : null;
                            break;
                        case "G":
                            frets = [d + 3, d + 1, d, d, null, null];
                            fingers = d == 0 ? [3, 1, 0, 0, 0, 0] : [4, 2, 1, 1, 0, 0];
                            barre = d > 0 ? new(d, 2, 3) : null;
                            break;
                        case "E":
                            frets = [d, d + 2, d + 2, d, d, d];
                            fingers = d == 0 ? [0, 2, 3, 0, 0, 0] : [1, 3, 4, 1, 1, 1];
                            barre = d > 0 ? new(d, 0, 5) : null;
                            break;
                        case "D":
                            frets = [null, null, d, d + 2, d + 3, d + 1];
                            fingers = d == 0 ? [0, 0, 0, 2, 3, 1] : [0, 0, 1, 3, 4, 2];
                            break;
                    }
                    break;

                case "7":
                    switch (letter)
                    {
                        case "C":
                            frets = d == 0 ? [null, 3, 2, 3, 1, 0] : [null, d + 3, d + 2, d + 3, d + 1, null];
                            fingers = [0, 3, 2, 4, 1, 0];
                            break;
                        case "A":
                            frets = [null, d, d + 2, d, d + 2, d];
                            fingers = d == 0 ? [0, 0, 2, 0, 3, 0] : [0, 1, 3, 1, 4, 1];
                            barre = d > 0 ? new(d, 1, 5) : null;
                            break;
                        case "G":
                            frets = d == 0 ? [3, 2, 0, 0, 0, 1] : [d + 3, null, d + 3, d + 4, d + 3, null];
                            fingers = d == 0 ? [3, 2, 0, 0, 0, 1] : [1, 0, 2, 4, 3, 0];
                            break;
                        case "E":
                            frets = [d, d + 2, d, d + 1, d, d];
                            fingers = d == 0 ? [0, 2, 0, 1, 0, 0] : [1, 3, 1, 2, 1, 1];
                            barre = d > 0 ? new(d, 0, 5) : null;
                            break;
                        case "D":
                            frets = [null, null, d, d + 2, d + 1, d + 2];
                            fingers = d == 0 ? [0, 0, 0, 2, 1, 3] : [0, 0, 1, 3, 2, 4];
                            break;
                    }
                    break;

                case "maj7":
                    switch (letter)
                    {
                        case "C":
                            frets = [null, d + 3, d + 2, d, d, d];
                            fingers = d == 0 ? [0, 3, 2, 0, 0, 0] : [0, 4, 3, 1, 1, 1];
                            barre = d > 0 ? new(d, 3, 5) : null;
                            break;
                        case "A":
                            frets = [null, d, d + 2, d + 1, d + 2, d];
                            fingers = d == 0 ? [0, 0, 2, 1, 3, 0] : [0, 1, 3, 2, 4, 1];
                            barre = d > 0 ? new(d, 1, 5) : null;
                            break;
                        case "G":
                            frets = d == 0 ? [3, 2, 0, 0, 0, 2] : [d + 3, d + 2, d, d, d, d + 2];
                            fingers = d == 0 ? [2, 1, 0, 0, 0, 3] : [4, 2, 1, 1, 1, 3];
                            barre = d > 0 ? new(d, 2, 4) : null;
                            break;
                        case "E":
                            frets = d == 0 ? [0, 2, 1, 1, 0, 0] : [d, null, d + 1, d + 1, d, null];
                            fingers = d == 0 ? [0, 3, 1, 2, 0, 0] : [1, 0, 3, 4, 2, 0];
                            break;
                        case "D":
                            frets = [null, null, d, d + 2, d + 2, d + 2];
                            fingers = d == 0 ? [0, 0, 0, 1, 2, 3] : [0, 0, 1, 2, 3, 4];
                            break;
                    }
                    break;

                case "m7":
                    switch (letter)
                    {
                        case "C":
                            frets = [null, d + 3, d + 1, d + 3, d + 1, d + 3];
                            fingers = [0, 2, 1, 3, 1, 4];
                            barre = new(d + 1, 2, 4);
                            break;
                        case "A":
                            frets = [null, d, d + 2, d, d + 1, d];
                            fingers = d == 0 ? [0, 0, 2, 0, 1, 0] : [0, 1, 3, 1, 2, 1];
                            barre = d > 0 ? new(d, 1, 5) : null;
                            break;
                        case "G":
                            frets = [d + 3, null, d + 3, d + 3, d + 3, null];
                            fingers = [1, 0, 2, 3, 4, 0];
                            break;
                        case "E":
                            frets = [d, d + 2, d, d, d, d];
                            fingers = d == 0 ? [0, 2, 0, 0, 0, 0] : [1, 3, 1, 1, 1, 1];
                            barre = d > 0 ? new(d, 0, 5) : null;
                            break;
                        case "D":
                            frets = [null, null, d, d + 2, d + 1, d + 1];
                            fingers = d == 0 ? [0, 0, 0, 2, 1, 1] : [0, 0, 1, 4, 2, 3];
                            barre = d == 0 ? new(1, 4, 5) : null;
                            break;
                    }
                    break;
            }

            if (frets is null || fingers is null)
                continue;

            var posFrets = frets.Where(f => f is > 0).Select(f => f!.Value).ToArray();
            var hasOpen = frets.Any(f => f == 0);
            var minPos = posFrets.Length > 0 ? posFrets.Min() : 1;
            var maxPos = posFrets.Length > 0 ? posFrets.Max() : 1;
            if (maxPos > 16)
                continue;

            var baseFret = (hasOpen && maxPos <= 4) || maxPos <= 4 ? 1 : minPos;
            var posHint = hasOpen && baseFret == 1 ? "开放" : $"{minPos}品";
            var shapeLabel = $"{letter} 形 · {(barre is not null ? $"{minPos}品横按" : posHint)}";

            var shape = new ChordShape
            {
                Id = $"caged:{displayName}:{letter}:{string.Join("-", frets.Select(f => f?.ToString() ?? "x"))}",
                Name = displayName,
                Type = barre is not null ? "barre" : "open",
                Frets = frets,
                Fingers = fingers,
                BaseFret = baseFret,
                Barre = barre,
                Label = shapeLabel
            };

            list.Add(new CagedChordVoicing(shape, letter, $"{letter} 形", posHint, colorHex));
        }

        return list;
    }

    private static int GetMinFretSortKey(int?[] frets)
    {
        if (frets.Any(f => f == 0)) return 0;
        var pos = frets.Where(f => f is > 0).Select(f => f!.Value).ToArray();
        return pos.Length > 0 ? pos.Min() : 0;
    }

    private static string FormatPositionHint(int?[] frets)
    {
        var hasOpen = frets.Any(f => f == 0);
        var pos = frets.Where(f => f is > 0).Select(f => f!.Value).ToArray();
        if (hasOpen && (pos.Length == 0 || pos.Max() <= 4)) return "开放";
        return pos.Length > 0 ? $"{pos.Min()}品" : "开放";
    }

    public static List<(string Label, string Symbol)> GetChordColorVariations(string chordSymbol, bool preferFlats)
    {
        if (!ChordVoicingEngine.TryParseChord(chordSymbol, out var parsed))
            return [];

        var root = NoteName(parsed.RootPitch, preferFlats);
        var third = NoteName((parsed.RootPitch + (parsed.CanonicalQuality.StartsWith("m") && !parsed.CanonicalQuality.StartsWith("maj") ? 3 : 4)) % 12, preferFlats);
        var fifth = NoteName((parsed.RootPitch + 7) % 12, preferFlats);
        var isMin = parsed.CanonicalQuality is "m" or "m7" or "m9" or "m6" or "m7b5";

        var list = isMin
            ? new List<(string, string)>
            {
                ("小三", root + "m"),
                ("小七", root + "m7"),
                ("小九", root + "m9"),
                ("挂二", root + "sus2"),
                ("挂四", root + "sus4"),
                ("第一转位", $"{root}m/{third}"),
                ("五音低音", $"{root}m/{fifth}")
            }
            : new List<(string, string)>
            {
                ("大三", root),
                ("大七", root + "maj7"),
                ("加九", root + "add9"),
                ("挂四", root + "sus4"),
                ("属七", root + "7"),
                ("大六", root + "6"),
                ("第一转位", $"{root}/{third}"),
                ("五音低音", $"{root}/{fifth}")
            };

        return list.Where(x => !string.Equals(x.Item2, chordSymbol, StringComparison.OrdinalIgnoreCase)).Take(7).ToList();
    }

    public static List<CagedChordVoicing> GetVoicingsByLens(
        string chordSymbol,
        GuitarTuning tuning,
        int capo,
        VoicingLensKind lens)
    {
        var normalized = ChordCatalog.NormalizeChordName(chordSymbol);
        if (string.IsNullOrWhiteSpace(normalized))
            return [];

        if (lens == VoicingLensKind.AllPositions)
        {
            if (capo == 0 && string.Equals(tuning.Id, "standard", StringComparison.OrdinalIgnoreCase))
                return GetCagedChordVoicings(normalized);

            var customList = ChordVoicingEngine.DeriveCandidatesForTuning(normalized, tuning, capo, maxResults: 8);
            return customList.Select((cand, idx) => new CagedChordVoicing(
                cand,
                CagedLetter: null,
                BadgeText: cand.Barre is not null ? "横按把位" : $"把位 {idx + 1}",
                PositionHint: FormatPositionHint(cand.Frets),
                ColorHex: "#2F6B48")).ToList();
        }

        if (!ChordVoicingEngine.TryParseChord(normalized, out var parsed))
            return [];

        if (lens is VoicingLensKind.Triads123 or VoicingLensKind.Triads234 or VoicingLensKind.Triads345)
        {
            var (sLow, sMid, sHigh, setLabel) = lens switch
            {
                VoicingLensKind.Triads123 => (3, 4, 5, "1-2-3弦"),
                VoicingLensKind.Triads234 => (2, 3, 4, "2-3-4弦"),
                _ => (1, 2, 3, "3-4-5弦")
            };
            return ComputeCloseVoiceTriads(parsed, normalized, tuning, capo, sLow, sMid, sHigh, setLabel);
        }

        return ComputeShellVoicings(parsed, normalized, tuning, capo);
    }

    private static List<CagedChordVoicing> ComputeCloseVoiceTriads(
        ParsedChord parsed,
        string displayName,
        GuitarTuning tuning,
        int capo,
        int sLow,
        int sMid,
        int sHigh,
        string setLabel)
    {
        var rPc = parsed.RootPitch;
        if (parsed.IsPowerChord || parsed.ThirdInterval is null)
            return [];
        var thirdOffset = parsed.ThirdInterval.Value;
        var fifthOffset = parsed.FifthInterval ?? 7;

        var tPc = (rPc + thirdOffset) % 12;
        var fPc = (rPc + fifthOffset) % 12;
        var maxRelFret = Math.Max(4, Math.Min(15, FretboardCanvas.TotalFrets - capo));
        var maxLowFret = Math.Min(13, maxRelFret);

        (string Badge, string Sub, string Hex, int[] Order)[] inversions =
        [
            ("原位 (1-3-5)", "根音在底", "#E26224", [rPc, tPc, fPc]),
            ("第一转位", "3音在底", "#7C4DE0", [tPc, fPc, rPc]),
            ("第二转位", "5音在底", "#267E55", [fPc, rPc, tPc])
        ];

        var list = new List<(CagedChordVoicing Voicing, int SortKey)>();
        var seen = new HashSet<string>(StringComparer.Ordinal);

        foreach (var (badge, sub, hex, pcs) in inversions)
        {
            for (var f0 = 0; f0 <= maxLowFret; f0++)
            {
                var m0 = tuning.OpenMidi[sLow] + capo + f0;
                if (((m0 % 12) + 12) % 12 != pcs[0]) continue;

                for (var f1 = 0; f1 <= maxRelFret; f1++)
                {
                    var m1 = tuning.OpenMidi[sMid] + capo + f1;
                    if (m1 <= m0 || m1 - m0 > 6 || ((m1 % 12) + 12) % 12 != pcs[1]) continue;

                    for (var f2 = 0; f2 <= maxRelFret; f2++)
                    {
                        var m2 = tuning.OpenMidi[sHigh] + capo + f2;
                        if (m2 <= m1 || m2 - m1 > 6 || ((m2 % 12) + 12) % 12 != pcs[2]) continue;

                        int[] triadFrets = [f0, f1, f2];
                        var pos = triadFrets.Where(x => x > 0).ToArray();
                        if (pos.Length > 0)
                        {
                            var hasOpen = triadFrets.Any(x => x == 0);
                            if (hasOpen && pos.Max() > 4) continue;
                            if (pos.Max() - pos.Min() > 3) continue;
                        }

                        var frets = new int?[6];
                        frets[sLow] = f0;
                        frets[sMid] = f1;
                        frets[sHigh] = f2;
                        var fp = string.Join(",", frets.Select(x => x?.ToString() ?? "x"));
                        if (!seen.Add(fp)) continue;

                        var shape = BuildCompactTriadOrShellShape(displayName, frets, $"{setLabel} · {badge} ({sub})");
                        var posHint = FormatPositionHint(frets);
                        list.Add((new CagedChordVoicing(shape, null, badge, posHint, hex), pos.Length > 0 ? pos.Min() : 0));
                    }
                }
            }
        }

        return list.OrderBy(x => x.SortKey).Select(x => x.Voicing).ToList();
    }

    private static List<CagedChordVoicing> ComputeShellVoicings(
        ParsedChord parsed,
        string displayName,
        GuitarTuning tuning,
        int capo)
    {
        var rPc = parsed.RootPitch;
        if (parsed.IsPowerChord || parsed.ThirdInterval is null)
            return [];
        var thirdIv = parsed.ThirdInterval.Value;
        var guide3 = (rPc + thirdIv) % 12;
        var g3Label = thirdIv switch
        {
            3 => "b3",
            4 => "3",
            5 => "4",
            2 => "2",
            _ => "3"
        };

        var guide7 = parsed.AllPitches.Contains((rPc + 10) % 12) ? (rPc + 10) % 12
            : parsed.AllPitches.Contains((rPc + 11) % 12) ? (rPc + 11) % 12
            : parsed.AllPitches.Contains((rPc + 9) % 12) ? (rPc + 9) % 12
            : (rPc + (parsed.FifthInterval ?? 7)) % 12;

        var g7Label = ((guide7 - rPc + 12) % 12) switch
        {
            10 => "b7",
            11 => "7",
            9 => "6",
            _ => "5"
        };

        var maxRelFret = Math.Max(4, Math.Min(14, FretboardCanvas.TotalFrets - capo));
        (int sRoot, int sA, int sB, string SetName)[] sets =
        [
            (0, 2, 3, "6弦根音壳和弦"),
            (1, 2, 3, "5弦根音壳和弦")
        ];

        var list = new List<(CagedChordVoicing Voicing, int SortKey)>();
        var seen = new HashSet<string>(StringComparer.Ordinal);

        foreach (var (sR, sA, sB, setName) in sets)
        {
            (string Tag, string Hex, int pA, int pB)[] orders =
            [
                ($"R-{g3Label}-{g7Label}", "#2563EB", guide3, guide7),
                ($"R-{g7Label}-{g3Label}", "#0891B2", guide7, guide3)
            ];

            foreach (var (tag, hex, pA, pB) in orders)
            {
                for (var fR = 0; fR <= Math.Min(12, maxRelFret); fR++)
                {
                    var mR = tuning.OpenMidi[sR] + capo + fR;
                    if (((mR % 12) + 12) % 12 != rPc) continue;

                    for (var fA = 0; fA <= Math.Min(13, maxRelFret); fA++)
                    {
                        var mA = tuning.OpenMidi[sA] + capo + fA;
                        if (mA <= mR || ((mA % 12) + 12) % 12 != pA) continue;

                        for (var fB = 0; fB <= maxRelFret; fB++)
                        {
                            var mB = tuning.OpenMidi[sB] + capo + fB;
                            if (mB <= mA || ((mB % 12) + 12) % 12 != pB) continue;

                            int[] shellFrets = [fR, fA, fB];
                            var pos = shellFrets.Where(x => x > 0).ToArray();
                            if (pos.Length > 0)
                            {
                                var hasOpen = shellFrets.Any(x => x == 0);
                                if (hasOpen && pos.Max() > 4) continue;
                                if (pos.Max() - pos.Min() > 3) continue;
                            }

                            var frets = new int?[6];
                            frets[sR] = fR;
                            frets[sA] = fA;
                            frets[sB] = fB;
                            var fp = string.Join(",", frets.Select(x => x?.ToString() ?? "x"));
                            if (!seen.Add(fp)) continue;

                            var shape = BuildCompactTriadOrShellShape(displayName, frets, $"{setName} ({tag})");
                            list.Add((new CagedChordVoicing(shape, null, tag, FormatPositionHint(frets), hex), pos.Length > 0 ? pos.Min() : 0));
                        }
                    }
                }
            }
        }

        return list.OrderBy(x => x.SortKey).Select(x => x.Voicing).ToList();
    }

    private static ChordShape BuildCompactTriadOrShellShape(string displayName, int?[] frets, string label)
    {
        var pos = frets.Where(f => f is > 0).Select(f => f!.Value).ToArray();
        var hasOpen = frets.Any(f => f == 0);
        var minF = pos.Length > 0 ? pos.Min() : 1;
        var maxF = pos.Length > 0 ? pos.Max() : 1;
        var baseFret = (hasOpen && maxF <= 4) || maxF <= 4 ? 1 : minF;

        var fingers = new int[6];
        BarreShape? barre = null;

        // Check neat 3-string index mini-barre when all 3 sounding strings share exact same positive fret
        var activeIndices = Enumerable.Range(0, 6).Where(s => frets[s].HasValue).ToArray();
        if (activeIndices.Length == 3 &&
            activeIndices[2] - activeIndices[0] == 2 &&
            frets[activeIndices[0]] is > 0 and var sameF &&
            frets[activeIndices[1]] == sameF &&
            frets[activeIndices[2]] == sameF)
        {
            fingers[activeIndices[0]] = 1;
            fingers[activeIndices[1]] = 1;
            fingers[activeIndices[2]] = 1;
            barre = new BarreShape(sameF, activeIndices[0], activeIndices[2]);
        }
        else
        {
            var ordered = Enumerable.Range(0, 6)
                .Where(s => frets[s] is > 0)
                .OrderBy(s => frets[s]!.Value)
                .ThenBy(s => s)
                .ToList();
            for (var i = 0; i < ordered.Count; i++)
                fingers[ordered[i]] = Math.Min(4, i + 1);
        }

        return new ChordShape
        {
            Id = $"lens:{displayName}:{string.Join("-", frets.Select(f => f?.ToString() ?? "x"))}",
            Name = displayName,
            Type = barre is not null ? "barre" : "auto",
            Frets = frets,
            Fingers = fingers,
            BaseFret = baseFret,
            Barre = barre,
            Label = label
        };
    }

    public static List<VoiceLedStep> ComputeVoiceLedProgression(
        IReadOnlyList<string> chords,
        GuitarTuning tuning,
        int capo,
        int anchorFret = 5,
        VoicingLensKind lens = VoicingLensKind.Triads234)
    {
        var steps = new List<VoiceLedStep>(chords.Count);
        double prevCenter = anchorFret;

        for (var i = 0; i < chords.Count; i++)
        {
            var sym = ChordCatalog.NormalizeChordName(chords[i]);
            if (string.IsNullOrWhiteSpace(sym)) continue;

            var pool = GetVoicingsByLens(sym, tuning, capo, lens);
            if (pool.Count == 0)
                pool = GetVoicingsByLens(sym, tuning, capo, VoicingLensKind.AllPositions);
            if (pool.Count == 0) continue;

            CagedChordVoicing best = pool[0];
            var bestCost = double.MaxValue;
            var bestCenter = prevCenter;

            foreach (var cand in pool)
            {
                var sounding = cand.Shape.Frets.Where(f => f.HasValue).Select(f => (double)f!.Value).ToArray();
                if (sounding.Length == 0) continue;
                var center = sounding.Average();
                var cost = i == 0
                    ? Math.Abs(center - anchorFret)
                    : Math.Abs(center - prevCenter) + 0.28 * Math.Abs(center - anchorFret);
                if (cost < bestCost)
                {
                    bestCost = cost;
                    best = cand;
                    bestCenter = center;
                }
            }

            var shift = i == 0 ? 0.0 : Math.Round(Math.Abs(bestCenter - prevCenter), 1);
            steps.Add(new VoiceLedStep(sym, best, shift));
            prevCenter = bestCenter;
        }

        return steps;
    }

    public static string DescribeDiatonicFunction(string chordSymbol, int tonicPitch, bool isMinorScale) =>
        SongHarmonyAnalyzer.ClassifyChordInKey(chordSymbol, tonicPitch, isMinorScale).Explanation;

    public static (List<int> RootPcs, List<int> ChordPcs, List<int> ColorPcs) GetJamTargetPitchClasses(
        string chordSymbol,
        int tonicPitch,
        ScaleDefinition scale)
    {
        if (!ChordVoicingEngine.TryParseChord(chordSymbol, out var parsed))
            return ([tonicPitch], [], []);

        var scaleSet = new HashSet<int>(scale.Intervals.Select(iv => (tonicPitch + iv) % 12));
        var roots = new List<int> { parsed.RootPitch };
        var chordTones = parsed.AllPitches.Where(p => p != parsed.RootPitch).Distinct().ToList();
        var colorTones = new List<int>();
        foreach (var pc in scaleSet)
        {
            if (pc == parsed.RootPitch || parsed.AllPitches.Contains(pc)) continue;
            var iv = ((pc - parsed.RootPitch) % 12 + 12) % 12;
            if (iv is 2 or 9 or 10 or 11)
                colorTones.Add(pc);
        }
        return (roots, chordTones, colorTones);
    }
}
