using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace Xianpu.Desktop;

public sealed record TabPlayheadState(
    int ActiveBarIndex = -1,
    int ActiveColumn = -1,
    int LoopStartBar = -1,
    int LoopEndBar = -1,
    double StepProgress = -1.0,
    int NextSameBarColumn = -1);

public readonly record struct TabPlaybackNote(
    int Midi,
    int StringIndex,
    TabNoteTechnique Technique = TabNoteTechnique.None,
    int? GraceFromMidi = null,
    TabLinkKind GraceLink = TabLinkKind.None,
    TabLinkKind LinkToNext = TabLinkKind.None,
    int? SlideTargetMidi = null,
    bool IsLegatoArrival = false,
    bool IsSlideArrival = false,
    bool IsTiedToNext = false,
    TabBendPoint[]? BendCurve = null);

public sealed record TabPlaybackStep(
    int BarIndex,
    int Column,
    List<int> MidiNotes,
    bool IsStrum,
    bool IsSlap,
    bool IsRest,
    bool IsAccent,
    double StepColumns,
    TabNoteTechnique LeadTechnique = TabNoteTechnique.None,
    bool IsPalmMute = false,
    bool IsLetRing = false,
    IReadOnlyList<TabPlaybackNote>? DetailedNotes = null)
{
    internal List<(int StringIndex, TabBendPoint[] Curve)>? TiedBends { get; init; }
}

public static class TabPainter
{
    public const double ClefWidth = 32;
    public const double TimeSigExtraWidth = 18;
    public const double HeaderHeight = 26;
    public const double ChordRowHeight = 46;
    internal const double BarHeadingRowHeight = 13;
    public const double StringSpacing = 11.0;
    public const double StaffHeight = StringSpacing * 5; // 55.0
    public const double RhythmRowHeight = 26;
    public const double RowBottomGap = 12;
    public const double SectionBottomGap = 12;

    private static readonly Typeface TabTitleTypeface = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface TabItalicTypeface = new(new FontFamily("Segoe UI, Microsoft YaHei"), FontStyles.Italic, FontWeights.SemiBold, FontStretches.Normal);
    private static readonly Typeface ClefTypeface = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface TimeSigTypeface = new(new FontFamily("Segoe UI, Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface FretTypeface = new(new FontFamily("Consolas, Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Typeface MetaTypeface = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);

    private static readonly Brush Ink = Freeze(new SolidColorBrush(Color.FromRgb(42, 47, 41)));
    private static readonly Brush Green = Freeze(new SolidColorBrush(Color.FromRgb(49, 92, 57)));
    private static readonly Brush PillBg = Freeze(new SolidColorBrush(Color.FromRgb(234, 243, 237)));
    private static readonly Brush PillBorder = Freeze(new SolidColorBrush(Color.FromRgb(148, 191, 164)));
    private static readonly Brush Quiet = Freeze(new SolidColorBrush(Color.FromRgb(115, 124, 114)));
    private static readonly Brush StringBrush = Freeze(new SolidColorBrush(Color.FromRgb(175, 184, 175)));
    private static readonly Brush BarlineBrush = Freeze(new SolidColorBrush(Color.FromRgb(108, 118, 108)));
    private static readonly Brush TickBrush = Freeze(new SolidColorBrush(Color.FromRgb(203, 213, 225)));

    private static readonly Pen StringPen = FreezePen(new Pen(StringBrush, 0.85));
    private static readonly Pen BarlinePen = FreezePen(new Pen(BarlineBrush, 1.1));
    private static readonly Pen HeavyBarlinePen = FreezePen(new Pen(Ink, 2.1));
    private static readonly Pen TickPen = FreezePen(new Pen(TickBrush, 0.85));
    private static readonly Pen PillPen = FreezePen(new Pen(PillBorder, 0.9));
    private static readonly Pen StemPen = FreezePen(new Pen(Ink, 1.15));
    private static readonly Pen BeamPen = FreezePen(new Pen(Ink, 2.2));
    private static readonly Pen SubBeamPen = FreezePen(new Pen(Ink, 1.8));
    private static readonly Pen LinkPen = FreezePen(new Pen(Green, 1.15));
    private static readonly Pen StrumPen = FreezePen(new Pen(Ink, 1.25));
    private static readonly Pen QuietPen = FreezePen(new Pen(Quiet, 0.95));
    private static readonly Pen VoltaPen = FreezePen(new Pen(Ink, 1.1));
    private static readonly Pen DashedPmPen = CreateDashedPen(Quiet, 0.95);
    private static readonly Pen DashedRingPen = CreateDashedPen(Green, 0.95);
    private static readonly Brush PlayheadColFill = Freeze(new SolidColorBrush(Color.FromArgb(42, 47, 107, 72)));
    private static readonly Brush PlayheadAccentFill = Freeze(new SolidColorBrush(Color.FromArgb(56, 226, 98, 36)));
    private static readonly Brush PlayheadCursorBrush = Freeze(new SolidColorBrush(Color.FromRgb(35, 107, 70)));
    private static readonly Pen PlayheadCursorPen = FreezePen(new Pen(PlayheadCursorBrush, 2.0) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
    private static readonly Pen PlayheadAccentCursorPen = FreezePen(new Pen(AccentOrangeBrush, 2.0) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
    private static readonly Brush PlayheadHaloBrush = Freeze(new SolidColorBrush(Color.FromArgb(34, 35, 107, 70)));
    private static readonly Brush PlayheadAccentHaloBrush = Freeze(new SolidColorBrush(Color.FromArgb(42, 217, 102, 31)));
    private static readonly Brush LoopBarFill = Freeze(new SolidColorBrush(Color.FromArgb(20, 37, 99, 235)));
    private static readonly Pen PracticeSelectionPen = FreezePen(new Pen(AppDialogs.AccentBrush, 1));
    private static readonly Pen LoopBarPen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromArgb(140, 37, 99, 235))), 1.2) { DashStyle = DashStyles.Dash });
    private static readonly Brush AccentOrangeBrush = Freeze(new SolidColorBrush(Color.FromRgb(217, 102, 31)));
    private static readonly Pen AccentMarkPen = FreezePen(new Pen(AccentOrangeBrush, 1.55));

    private static Brush Freeze(SolidColorBrush brush)
    {
        brush.Freeze();
        return brush;
    }

    private static Pen FreezePen(Pen pen)
    {
        pen.Freeze();
        return pen;
    }

    private static Pen CreateDashedPen(Brush brush, double thickness)
    {
        var pen = new Pen(brush, thickness) { DashStyle = DashStyles.Dash };
        pen.Freeze();
        return pen;
    }

    public sealed class TabBarColumnLayout
    {
        public double BarLeft { get; }
        public double BarRight { get; }
        public double InnerLeft { get; }
        public double InnerRight { get; }
        public int ColumnCount { get; }
        public double[] Lefts { get; }
        public double[] Centers { get; }
        public double[] Widths { get; }
        public double AverageColWidth { get; }

        internal TabBarColumnLayout(
            double barLeft,
            double barRight,
            double innerLeft,
            double innerRight,
            double[] lefts,
            double[] centers,
            double[] widths)
        {
            BarLeft = barLeft;
            BarRight = barRight;
            InnerLeft = innerLeft;
            InnerRight = innerRight;
            Lefts = lefts;
            Centers = centers;
            Widths = widths;
            ColumnCount = centers.Length;
            AverageColWidth = ColumnCount > 0 ? Math.Max(1.0, (innerRight - innerLeft) / ColumnCount) : 1.0;
        }

        public double GetCenter(int col)
        {
            if (ColumnCount == 0) return (InnerLeft + InnerRight) / 2;
            return Centers[Math.Clamp(col, 0, ColumnCount - 1)];
        }

        public double GetLeft(int col)
        {
            if (ColumnCount == 0) return InnerLeft;
            return Lefts[Math.Clamp(col, 0, ColumnCount - 1)];
        }

        public double GetWidth(int col)
        {
            if (ColumnCount == 0) return Math.Max(1.0, InnerRight - InnerLeft);
            return Widths[Math.Clamp(col, 0, ColumnCount - 1)];
        }

        public double GetRight(int col) => GetLeft(col) + GetWidth(col);

        public double GetPos(int col, double frac) => GetLeft(col) + GetWidth(col) * frac;

        public static TabBarColumnLayout CreateUniform(double barLeft, double barRight, int colCount, double? innerLeftOverride = null, double? colWidthOverride = null)
        {
            var count = Math.Max(1, colCount);
            var innerLeft = innerLeftOverride ?? barLeft;
            var colWidth = colWidthOverride ?? Math.Max(1.0, (barRight - barLeft) / count);
            var lefts = new double[count];
            var centers = new double[count];
            var widths = new double[count];
            for (var c = 0; c < count; c++)
            {
                lefts[c] = innerLeft + c * colWidth;
                centers[c] = innerLeft + (c + 0.5) * colWidth;
                widths[c] = colWidth;
            }
            return new TabBarColumnLayout(barLeft, barRight, innerLeft, innerLeft + count * colWidth, lefts, centers, widths);
        }

        public static TabBarColumnLayout CreateAdaptive(TabBar bar, double barLeft, double barRight, double scale = 1.0)
        {
            ComputeBarColumnNeeds(bar, scale, out var leftNeeds, out var rightNeeds, out var padLeft, out var padRight);
            var count = leftNeeds.Length;
            var totalW = Math.Max(24.0 * scale, barRight - barLeft);
            if (padLeft + padRight > totalW * 0.30)
            {
                var padRatio = (totalW * 0.30) / Math.Max(1.0, padLeft + padRight);
                padLeft *= padRatio;
                padRight *= padRatio;
            }

            var innerLeft = barLeft + padLeft;
            var innerWidth = Math.Max(12.0 * scale, totalW - padLeft - padRight);
            var totalNeed = 0.0;
            for (var c = 0; c < count; c++)
                totalNeed += leftNeeds[c] + rightNeeds[c];
            totalNeed = Math.Max(1.0, totalNeed);

            var lefts = new double[count];
            var centers = new double[count];
            var widths = new double[count];
            var cursor = innerLeft;

            if (innerWidth >= totalNeed)
            {
                var extraPerCol = (innerWidth - totalNeed) / count;
                for (var c = 0; c < count; c++)
                {
                    var leftPart = leftNeeds[c] + extraPerCol * 0.5;
                    var rightPart = rightNeeds[c] + extraPerCol * 0.5;
                    var w = leftPart + rightPart;
                    lefts[c] = cursor;
                    centers[c] = cursor + leftPart;
                    widths[c] = w;
                    cursor += w;
                }
            }
            else
            {
                var ratio = innerWidth / totalNeed;
                for (var c = 0; c < count; c++)
                {
                    var leftPart = leftNeeds[c] * ratio;
                    var rightPart = rightNeeds[c] * ratio;
                    var w = leftPart + rightPart;
                    lefts[c] = cursor;
                    centers[c] = cursor + leftPart;
                    widths[c] = w;
                    cursor += w;
                }
            }

            return new TabBarColumnLayout(barLeft, barRight, innerLeft, innerLeft + innerWidth, lefts, centers, widths);
        }
    }

    public sealed record TabRowBarLayout(int BarIndex, double BarLeft, double BarWidth, double MinWidth, TabBarColumnLayout ColumnLayout);

    public sealed record TabRowLayout(int RowIndex, double PrefixWidth, double ContentWidth, IReadOnlyList<TabRowBarLayout> Bars);

    private static int GetDisplayFretLength(TabNote note)
    {
        var rawLen = note.Fret?.Trim().Length ?? 0;
        if (rawLen == 0) return 0;
        return note.Technique switch
        {
            TabNoteTechnique.GhostNote or TabNoteTechnique.NaturalHarmonic or
            TabNoteTechnique.ArtificialHarmonic or TabNoteTechnique.PinchHarmonic => rawLen + 2,
            _ => rawLen
        };
    }

    private static void ComputeBarColumnNeeds(
        TabBar bar,
        double scale,
        out double[] leftNeeds,
        out double[] rightNeeds,
        out double padLeft,
        out double padRight)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        leftNeeds = new double[colCount];
        rightNeeds = new double[colCount];

        var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
        var metaByCol = BuildMetaMap(bar);

        var notesByCol = new List<TabNote>[colCount];
        for (var c = 0; c < colCount; c++)
            notesByCol[c] = [];

        foreach (var note in bar.Notes)
        {
            if (note.Column >= 0 && note.Column < colCount && note.StringIndex is >= 0 and <= 5 &&
                !string.IsNullOrWhiteSpace(note.Fret) && !restCols.Contains(note.Column))
            {
                notesByCol[note.Column].Add(note);
            }
        }

        // Precompute which (string, col) pairs have an adjacent note on the same string at col + 1
        var sameStringCols = new HashSet<(int Str, int Col)>();
        for (var c = 0; c < colCount; c++)
        {
            foreach (var n in notesByCol[c])
                sameStringCols.Add((n.StringIndex, c));
        }

        var consecutiveEmpty = 0;
        for (var c = 0; c < colCount; c++)
        {
            var colNotes = notesByCol[c];
            var isRest = restCols.Contains(c);
            metaByCol.TryGetValue(c, out var meta);

            if (colNotes.Count == 0)
            {
                if (isRest)
                {
                    consecutiveEmpty = 0;
                    var restHalf = 6.2 * scale;
                    leftNeeds[c] = restHalf;
                    rightNeeds[c] = restHalf;
                }
                else
                {
                    // Guitar-Pro-style nonlinear sustain spacing: avoid blowing up dense 16/32/64-grid bars
                    // with linear empty columns while keeping long notes visually readable.
                    consecutiveEmpty++;
                    var emptyHalf = colCount <= 8
                        ? 4.2
                        : consecutiveEmpty switch
                        {
                            1 => 3.2,
                            2 => 2.1,
                            _ => 1.35
                        };
                    leftNeeds[c] = emptyHalf * scale;
                    rightNeeds[c] = emptyHalf * scale;
                }
                continue;
            }
            consecutiveEmpty = 0;

            var maxDispLen = 1;
            var maxGraceLen = 0;
            var hasSlideIn = false;
            var hasSlideOut = false;
            var hasBend = false;
            var hasWideBend = false;
            var hasAdjLinkToNext = false;

            foreach (var n in colNotes)
            {
                var dispLen = GetDisplayFretLength(n);
                if (dispLen > maxDispLen) maxDispLen = dispLen;

                var gLen = n.GraceFret?.Trim().Length ?? 0;
                if (gLen > maxGraceLen) maxGraceLen = gLen;

                if (n.Technique == TabNoteTechnique.SlideIn && gLen == 0)
                    hasSlideIn = true;
                if (n.Technique == TabNoteTechnique.SlideOut)
                    hasSlideOut = true;
                if (n.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
                    TabNoteTechnique.PreBend)
                    hasBend = true;
                if (n.Technique is TabNoteTechnique.BendFullVibrato or TabNoteTechnique.BendRelease or
                    TabNoteTechnique.BendHalfRelease or TabNoteTechnique.PreBendRelease)
                    hasWideBend = true;
                if (n.LinkToNext is TabLinkKind.Tie or TabLinkKind.Slide or TabLinkKind.HammerOn or TabLinkKind.PullOff &&
                    c + 1 < colCount && sameStringCols.Contains((n.StringIndex, c + 1)))
                    hasAdjLinkToNext = true;
            }

            var baseHalf = maxDispLen >= 3 ? 9.5 : (maxDispLen == 2 ? 7.8 : 5.6);
            var left = baseHalf;
            var right = baseHalf;

            if (maxGraceLen > 0)
                left += maxGraceLen >= 2 ? 15.0 : 12.0;
            else if (hasSlideIn)
                left += 9.5;

            if (meta is not null && meta.Strum != TabStrumKind.None)
                left += 5.5;

            if (hasSlideOut)
                right += 9.5;
            if (hasWideBend)
                right += 9.5;
            else if (hasBend)
                right += 7.0;
            if (hasAdjLinkToNext)
                right += 5.0;

            leftNeeds[c] = left * scale;
            rightNeeds[c] = right * scale;
        }

        padLeft = (bar.RepeatStart ? 12.0 : 5.5) * scale;
        padRight = (bar.RepeatEnd ? 12.0 : 5.5) * scale;
    }

    public static double EstimateBarMinWidth(TabBar bar, double scale = 1.0)
    {
        ComputeBarColumnNeeds(bar, scale, out var leftNeeds, out var rightNeeds, out var padLeft, out var padRight);
        var colCount = leftNeeds.Length;
        var raw = padLeft + padRight;
        for (var c = 0; c < colCount; c++)
            raw += leftNeeds[c] + rightNeeds[c];

        var floorWidth = (colCount <= 4 ? 96.0 : colCount <= 8 ? 132.0 : 156.0) * scale;
        var chordCount = bar.ChordMarks.Count(m => !string.IsNullOrWhiteSpace(m.Text));
        if (chordCount >= 2)
            floorWidth = Math.Max(floorWidth, chordCount * 48.0 * scale);

        return Math.Max(floorWidth, raw);
    }

    public static IReadOnlyList<TabRowLayout> ComputeSectionRows(double availableWidth, TabSection section, double left = 0.0)
    {
        var bars = section?.Bars;
        if (section is null || bars is null || bars.Count == 0)
            return [];

        const int maxBarsPerRow = 4;
        var n = bars.Count;
        var hasTimeSig = TryParseTimeSignature(GetBarTimeSignature(section, 0), out _, out _);
        var minWidths = new double[n];
        for (var i = 0; i < n; i++)
            minWidths[i] = EstimateBarMinWidth(bars[i], scale: 1.0);

        double GetPrefixWidth(bool isFirstRow) => isFirstRow && hasTimeSig ? ClefWidth + TimeSigExtraWidth : ClefWidth;
        double GetRowCap(bool isFirstRow) => Math.Max(180.0, availableWidth - GetPrefixWidth(isFirstRow));

        // Knuth-Plass-style DP: minimize total row count first, then minimize raggedness/orphans
        var dpRows = new int[n + 1];
        var dpCost = new double[n + 1];
        var dpChoice = new int[n];
        dpRows[n] = 0;
        dpCost[n] = 0.0;

        for (var i = n - 1; i >= 0; i--)
        {
            var rowCap = GetRowCap(isFirstRow: i == 0);
            var bestRows = int.MaxValue;
            var bestCost = double.PositiveInfinity;
            var bestCount = 1;

            var maxK = Math.Min(maxBarsPerRow, n - i);
            // Precompute prefix sums for k = 1..maxK
            var sums = new double[maxK + 1];
            for (var k = 1; k <= maxK; k++)
                sums[k] = sums[k - 1] + minWidths[i + k - 1];

            // Try k descending so equal-cost ties prefer fuller earlier rows (e.g., 4+3 over 3+4)
            for (var k = maxK; k >= 1; k--)
            {
                var sumMin = sums[k];
                if (k > 1 && sumMin > rowCap + 0.5)
                    continue;

                var totalRows = 1 + dpRows[i + k];
                var fill = Math.Min(1.0, sumMin / rowCap);
                var slack = Math.Max(0.0, 1.0 - fill);
                var rowBadness = slack * slack * 4.0;

                // Heavily penalize a 1-bar row when section has > 1 bar and more bars could potentially be balanced
                if (k == 1 && n > 1)
                    rowBadness += 10.0;

                var totalCost = rowBadness + dpCost[i + k];
                if (totalRows < bestRows || (totalRows == bestRows && totalCost < bestCost - 1e-6))
                {
                    bestRows = totalRows;
                    bestCost = totalCost;
                    bestCount = k;
                }
            }

            dpRows[i] = bestRows;
            dpCost[i] = bestCost;
            dpChoice[i] = bestCount;
        }

        // Reconstruct raw row slices
        var slices = new List<(int Start, int Count, double PrefixWidth, double RowCap, double SumMin)>();
        var cursor = 0;
        while (cursor < n)
        {
            var count = Math.Clamp(dpChoice[cursor], 1, n - cursor);
            var isFirst = cursor == 0;
            var prefix = GetPrefixWidth(isFirst);
            var cap = GetRowCap(isFirst);
            var sumMin = 0.0;
            for (var j = 0; j < count; j++)
                sumMin += minWidths[cursor + j];
            slices.Add((cursor, count, prefix, cap, sumMin));
            cursor += count;
        }

        // Compute proportional bar widths and adaptive column layouts for each row
        var result = new List<TabRowLayout>(slices.Count);
        var avgPrevCount = slices.Count > 1
            ? slices.Take(slices.Count - 1).Average(s => (double)s.Count)
            : slices[0].Count;
        var avgPrevStretch = slices.Count > 1
            ? Math.Clamp(slices.Take(slices.Count - 1).Average(s => s.RowCap / Math.Max(1.0, s.SumMin)), 1.0, 1.45)
            : 1.0;

        for (var r = 0; r < slices.Count; r++)
        {
            var slice = slices[r];
            var isLastRow = r == slices.Count - 1;
            double targetWidth;
            if (slices.Count == 1 || !isLastRow || slice.Count >= avgPrevCount - 0.5 || slice.SumMin >= slice.RowCap * 0.60)
            {
                targetWidth = slice.RowCap;
            }
            else
            {
                // Avoid stretching an unavoidable short trailing row across the full page width
                var naturalWidth = Math.Max(slice.SumMin * avgPrevStretch, slice.RowCap * (slice.Count / Math.Max(2.0, avgPrevCount)));
                targetWidth = Math.Min(slice.RowCap, naturalWidth);
            }

            var barLayouts = new List<TabRowBarLayout>(slice.Count);
            var barX = left + slice.PrefixWidth;
            var safeSumMin = Math.Max(1.0, slice.SumMin);

            for (var j = 0; j < slice.Count; j++)
            {
                var barIdx = slice.Start + j;
                var bw = j == slice.Count - 1
                    ? Math.Max(24.0, left + slice.PrefixWidth + targetWidth - barX)
                    : targetWidth * (minWidths[barIdx] / safeSumMin);
                var colLayout = TabBarColumnLayout.CreateAdaptive(bars[barIdx], barX, barX + bw, scale: 1.0);
                barLayouts.Add(new TabRowBarLayout(barIdx, barX, bw, minWidths[barIdx], colLayout));
                barX += bw;
            }

            result.Add(new TabRowLayout(r, slice.PrefixWidth, targetWidth, barLayouts));
        }

        return result;
    }

    public static int ComputeBarsPerRow(double availableWidth, int totalBars)
    {
        var maxFit = Math.Clamp((int)Math.Floor((availableWidth - ClefWidth - TimeSigExtraWidth) / 215.0), 1, 4);
        if (totalBars <= 0) return maxFit;
        var capped = Math.Min(maxFit, totalBars);
        var rowsNeeded = (int)Math.Ceiling(totalBars / (double)capped);
        return Math.Clamp((int)Math.Ceiling(totalBars / (double)rowsNeeded), 1, capped);
    }

    public static int ComputeBarsPerRow(double availableWidth, TabSection section)
    {
        var totalBars = section?.Bars.Count ?? 0;
        if (section is null || totalBars == 0)
            return ComputeBarsPerRow(availableWidth, 0);

        var rows = ComputeSectionRows(availableWidth, section);
        return rows.Count > 0 ? rows[0].Bars.Count : 1;
    }

    internal static void GetBarColumnMetrics(
        TabBar bar,
        double barLeft,
        double barRight,
        double scale,
        out double innerLeft,
        out double colWidth)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        var hasFirstColGrace = bar.Notes.Any(n =>
            n.Column == 0 && (!string.IsNullOrWhiteSpace(n.GraceFret) || n.Technique == TabNoteTechnique.SlideIn));
        var hasLastColBend = bar.Notes.Any(n =>
            n.Column == colCount - 1 &&
            n.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or TabNoteTechnique.BendRelease or
                TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or
                TabNoteTechnique.PreBendRelease);

        var padLeft = (bar.RepeatStart ? 12.0 : 8.0) * scale + (hasFirstColGrace ? 8.5 * scale : 0.0);
        var padRight = (bar.RepeatEnd ? 12.0 : 7.0) * scale + (hasLastColBend ? 6.0 * scale : 0.0);
        var totalW = Math.Max(24.0 * scale, barRight - barLeft);
        if (padLeft + padRight > totalW * 0.35)
        {
            var ratio = (totalW * 0.35) / Math.Max(1.0, padLeft + padRight);
            padLeft *= ratio;
            padRight *= ratio;
        }
        innerLeft = barLeft + padLeft;
        colWidth = Math.Max(6.0 * scale, (totalW - padLeft - padRight) / colCount);
    }

    internal static double ComputeRowTopHeight(TabSection section, TabRowLayout row)
    {
        var hasChords = false;
        var hasTopMarks = false;

        foreach (var barLayout in row.Bars)
        {
            if (barLayout.BarIndex < 0 || barLayout.BarIndex >= section.Bars.Count)
                continue;
            var bar = section.Bars[barLayout.BarIndex];
            if (bar.ChordMarks.Any(m => !string.IsNullOrWhiteSpace(m.Text)))
            {
                hasChords = true;
                break;
            }
            if (bar.AlternateEnding > 0 ||
                bar.ColumnMetas.Any(m => m.PalmMute || m.LetRing || m.Strum != TabStrumKind.None) ||
                bar.Notes.Any(n => n.Technique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato
                    or TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or TabNoteTechnique.BendRelease
                    or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato
                    or TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease
                    or TabNoteTechnique.Tap))
            {
                hasTopMarks = true;
            }
        }

        if (hasChords) return ChordRowHeight;
        return hasTopMarks ? 28.0 : 16.0;
    }

    public static double MeasureSectionHeight(TabSection section, double availableWidth)
    {
        var rhythmHeight = section.ShowRhythmStems ? RhythmRowHeight : 8.0;
        var bars = section.Bars;
        if (bars.Count == 0)
            return HeaderHeight + ChordRowHeight + StaffHeight + rhythmHeight + RowBottomGap + SectionBottomGap;

        var rows = ComputeSectionRows(availableWidth, section);
        var total = HeaderHeight + SectionBottomGap;
        foreach (var row in rows)
        {
            var topHeight = ComputeRowTopHeight(section, row);
            total += BarHeadingRowHeight + topHeight + StaffHeight + rhythmHeight + RowBottomGap;
        }
        return total;
    }

    public static bool TryGetBarRowVerticalBand(
        TabSection section,
        double availableWidth,
        int barIndex,
        out int rowIndex,
        out double rowTopOffset,
        out double rowHeight)
    {
        rowIndex = -1;
        rowTopOffset = 0;
        rowHeight = 0;
        if (barIndex < 0 || barIndex >= section.Bars.Count)
            return false;

        var rhythmHeight = section.ShowRhythmStems ? RhythmRowHeight : 8.0;
        var rows = ComputeSectionRows(availableWidth, section);
        var curY = HeaderHeight;
        for (var r = 0; r < rows.Count; r++)
        {
            var row = rows[r];
            var topHeight = ComputeRowTopHeight(section, row);
            var h = BarHeadingRowHeight + topHeight + StaffHeight + rhythmHeight + RowBottomGap;
            if (row.Bars.Any(b => b.BarIndex == barIndex))
            {
                rowIndex = r;
                rowTopOffset = curY;
                rowHeight = h;
                return true;
            }
            curY += h;
        }
        return false;
    }

    public static void DrawSection(
        DrawingContext dc,
        TabSection section,
        double left,
        double top,
        double availableWidth,
        Brush paperBackground,
        double pixelsPerDip,
        TabPlayheadState? playhead = null,
        List<(int BarIndex, Rect Bounds)>? outBarBounds = null,
        (int First, int Last)? practiceSelection = null,
        (double Top, double Bottom)? visibleBand = null)
    {
        var bars = section.Bars;
        var rhythmHeight = section.ShowRhythmStems ? RhythmRowHeight : 8.0;
        var titleText = string.IsNullOrWhiteSpace(section.Title)
            ? section.Kind switch
            {
                TabSectionKind.Intro => "前奏",
                TabSectionKind.Outro => "尾奏",
                _ => "间奏"
            }
            : section.Title.Trim();

        var badgeText = CreateText(titleText, 11.5, TabTitleTypeface, Green, pixelsPerDip);
        var badgeRect = new Rect(left, top + 1, badgeText.Width + 16, 20);
        dc.DrawRoundedRectangle(PillBg, PillPen, badgeRect, 5, 5);
        dc.DrawText(badgeText, new Point(badgeRect.Left + 8, badgeRect.Top + (badgeRect.Height - badgeText.Height) / 2));

        var metaParts = new List<string>();
        var initialMeter = GetBarTimeSignature(section, 0);
        if (!string.IsNullOrWhiteSpace(initialMeter))
            metaParts.Add(initialMeter);
        if (bars.Count > 0)
            metaParts.Add($"{bars.Count} 小节");
        if (section.OpenStringMidi is { } tuning)
            metaParts.Add(string.Join(" ", tuning.Select(note => MusicTheoryCatalog.NoteName(note % 12))));
        var metaText = CreateText(string.Join(" · ", metaParts), 10.5, MetaTypeface, Quiet, pixelsPerDip);
        dc.DrawText(metaText, new Point(badgeRect.Right + 8, badgeRect.Top + (badgeRect.Height - metaText.Height) / 2));

        var y = top + HeaderHeight;
        if (bars.Count == 0)
        {
            DrawEmptyRow(dc, left, y, availableWidth, pixelsPerDip);
            return;
        }

        var rows = ComputeSectionRows(availableWidth, section, left);
        var hasTimeSig = TryParseTimeSignature(initialMeter, out var tsTop, out var tsBot);

        for (var rowIdx = 0; rowIdx < rows.Count; rowIdx++)
        {
            var row = rows[rowIdx];
            y += BarHeadingRowHeight;
            var rowTopHeight = ComputeRowTopHeight(section, row);
            var rowHeight = rowTopHeight + StaffHeight + rhythmHeight;
            if (visibleBand is { } band && (y + rowHeight < band.Top || y - BarHeadingRowHeight > band.Bottom))
            {
                if (outBarBounds is not null)
                    foreach (var bar in row.Bars)
                        outBarBounds.Add((bar.BarIndex, new Rect(bar.BarLeft, y, bar.BarWidth, rowHeight)));
                y += rowHeight + RowBottomGap;
                continue;
            }
            var rowCount = row.Bars.Count;
            var rowPrefixWidth = row.PrefixWidth;
            var staffTop = y + rowTopHeight;
            var staffBottom = staffTop + StaffHeight;
            var rowEndX = left + rowPrefixWidth + row.ContentWidth;

            // 6 horizontal string lines (1弦 top .. 6弦 bottom)
            for (var s = 0; s < 6; s++)
            {
                var sy = staffTop + s * StringSpacing;
                dc.DrawLine(StringPen, new Point(left, sy), new Point(rowEndX, sy));
            }

            // TAB vertical clef letters + first-row stacked Time Signature (e.g. 4/4)
            DrawClef(dc, left, staffTop, pixelsPerDip);
            if (rowIdx == 0 && hasTimeSig)
                DrawTimeSignature(dc, tsTop, tsBot, left + ClefWidth - 1, staffTop, StringSpacing, paperBackground, pixelsPerDip, scale: 1.0);

            // Opening barline of row
            dc.DrawLine(BarlinePen, new Point(left + rowPrefixWidth, staffTop), new Point(left + rowPrefixWidth, staffBottom));

            for (var i = 0; i < rowCount; i++)
            {
                var barSlot = row.Bars[i];
                var barIndex = barSlot.BarIndex;
                var bar = bars[barIndex];
                var barLeft = barSlot.BarLeft;
                var barWidth = barSlot.BarWidth;
                var barRight = barLeft + barWidth;
                var colCount = Math.Max(1, bar.ColumnCount);
                var colLayout = barSlot.ColumnLayout;
                var nextBarLayout = i + 1 < rowCount ? row.Bars[i + 1].ColumnLayout : null;

                var heading = string.Join("  ·  ", new[]
                {
                    i == 0 ? (barIndex + 1).ToString(CultureInfo.InvariantCulture) : null,
                    bar.PickupTicks.HasValue ? "弱起" : null,
                    bar.Marker,
                    HasMeterChange(section, barIndex) ? GetBarTimeSignature(section, barIndex) : null
                }.Where(text => !string.IsNullOrWhiteSpace(text)));
                if (heading.Length > 0)
                {
                    var label = CreateText(heading, 10.5, MetaTypeface, bar.Marker is null ? Quiet : Green, pixelsPerDip);
                    label.MaxTextWidth = Math.Max(1, barWidth - 4);
                    label.MaxLineCount = 1;
                    label.Trimming = TextTrimming.CharacterEllipsis;
                    dc.DrawText(label, new Point(barLeft + 2, y - BarHeadingRowHeight));
                }

                outBarBounds?.Add((barIndex, new Rect(barLeft, y, barWidth, rowTopHeight + StaffHeight + rhythmHeight)));

                if (practiceSelection is { } selection && barIndex >= selection.First && barIndex <= selection.Last)
                {
                    var selectionRect = new Rect(barLeft + 1, staffTop - 5, barWidth - 2, StaffHeight + 10);
                    dc.PushOpacity(0.13);
                    dc.DrawRoundedRectangle(AppDialogs.AccentBrush, null, selectionRect, 4, 4);
                    dc.Pop();
                    dc.DrawRoundedRectangle(null, PracticeSelectionPen, selectionRect, 4, 4);
                }
                else if (playhead is not null && playhead.LoopStartBar >= 0 &&
                    barIndex >= playhead.LoopStartBar && barIndex <= Math.Max(playhead.LoopStartBar, playhead.LoopEndBar))
                {
                    var loopRect = new Rect(barLeft + 1, staffTop - 5, barWidth - 2, StaffHeight + 10);
                    dc.DrawRoundedRectangle(LoopBarFill, LoopBarPen, loopRect, 4, 4);
                }

                // Optional active playhead column highlight
                if (playhead is not null && playhead.ActiveBarIndex == barIndex &&
                    playhead.ActiveColumn >= 0 && playhead.ActiveColumn < colCount)
                {
                    var isAccentedCol = bar.ColumnMetas.Any(m => m.Column == playhead.ActiveColumn && m.Accent);
                    var phX = colLayout.GetLeft(playhead.ActiveColumn);
                    var phW = colLayout.GetWidth(playhead.ActiveColumn);
                    var phRect = new Rect(phX + 1, staffTop - 6, Math.Max(6, phW - 2), StaffHeight + 12);
                    dc.DrawRoundedRectangle(isAccentedCol ? PlayheadAccentFill : PlayheadColFill, null, phRect, 4, 4);
                }

                // Subtle beat ticks when rhythm stems are disabled
                if (!section.ShowRhythmStems)
                {
                    for (var c = 0; c < colCount; c++)
                    {
                        var cx = colLayout.GetCenter(c);
                        var isMajorBeat = colCount % 2 == 0 && c % 2 == 0;
                        var tickLen = isMajorBeat ? 5.0 : 3.0;
                        dc.DrawLine(TickPen, new Point(cx, staffBottom + 2), new Point(cx, staffBottom + 2 + tickLen));
                    }
                }

                // Lane 0 (topmost): Chord annotations with horizontal anti-collision push
                var chordY = y + 1.0;
                var prevChordRight = double.NegativeInfinity;
                foreach (var mark in bar.ChordMarks.OrderBy(m => m.Column))
                {
                    if (mark.Column < 0 || mark.Column >= colCount || string.IsNullOrWhiteSpace(mark.Text))
                        continue;
                    var cx = colLayout.GetCenter(mark.Column);
                    var ft = CreateText(mark.Text, 11.2, TabTitleTypeface, Green, pixelsPerDip);
                    var desiredX = mark.Column == 0 ? barLeft + 3.0 : cx - Math.Min(ft.Width * 0.35, 10.0);
                    var markX = Math.Clamp(desiredX, barLeft + 2.0, Math.Max(barLeft + 2.0, barRight - ft.Width - 2.0));
                    if (markX < prevChordRight + 6.0)
                        markX = Math.Min(Math.Max(barLeft + 2.0, barRight - ft.Width - 2.0), prevChordRight + 6.0);
                    dc.DrawText(ft, new Point(markX, chordY));
                    prevChordRight = markX + ft.Width;
                }

                // Strum arrows, percussive slap, and arpeggio waves
                DrawBarPreNotes(dc, bar, barLeft, barRight, staffTop, StringSpacing, scale: 1.0, columnLayoutOverride: colLayout);

                var prevBar = barIndex > 0 ? bars[barIndex - 1] : null;
                var nextBar = barIndex + 1 < bars.Count ? bars[barIndex + 1] : null;
                var prevSameRow = i > 0;
                var nextSameRow = i + 1 < rowCount;

                // Fret numbers (and grace notes) on non-rest columns
                var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                var tiedTargetCells = ComputeTiedTargetCells(bar, prevBar);
                foreach (var note in bar.Notes)
                {
                    if (restCols.Contains(note.Column)) continue;
                    if (note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount || string.IsNullOrWhiteSpace(note.Fret))
                        continue;

                    var cx = colLayout.GetCenter(note.Column);
                    var sy = staffTop + note.StringIndex * StringSpacing;
                    var isTiedTarget = tiedTargetCells.Contains((note.Column, note.StringIndex));
                    DrawNoteCell(dc, note, cx, sy, 10.2, FretTypeface, Ink, paperBackground, pixelsPerDip, scale: 1.0, isTiedTarget: isTiedTarget);
                }

                // On-staff rests, links (including cross-bar ties/slides), repeat/Volta brackets, accents, tuplets, and stems
                DrawBarPostNotes(
                    dc,
                    bar,
                    barLeft,
                    barRight,
                    staffTop,
                    staffBottom,
                    StringSpacing,
                    section.ShowRhythmStems,
                    paperBackground,
                    pixelsPerDip,
                    scale: 1.0,
                    prevBar: prevBar,
                    nextBar: nextBar,
                    prevBarSameRow: prevSameRow,
                    nextBarSameRow: nextSameRow,
                    timeSignature: GetBarTimeSignature(section, barIndex),
                    columnLayoutOverride: colLayout,
                    nextBarLayoutOverride: nextBarLayout);

                // Closing barline (skip if RepeatEnd already drew heavy double repeat)
                if (!bar.RepeatEnd)
                {
                    if (barIndex == bars.Count - 1)
                    {
                        dc.DrawLine(BarlinePen, new Point(barRight - 4, staffTop), new Point(barRight - 4, staffBottom));
                        dc.DrawLine(HeavyBarlinePen, new Point(barRight, staffTop), new Point(barRight, staffBottom));
                    }
                    else
                    {
                        dc.DrawLine(BarlinePen, new Point(barRight, staffTop), new Point(barRight, staffBottom));
                    }
                }

                // Smooth Guitar-Pro-style vertical rhythm cursor needle (drawn on top of notes & stems for clear slow-tempo tracking)
                if (playhead is not null && playhead.ActiveBarIndex == barIndex &&
                    playhead.ActiveColumn >= 0 && playhead.ActiveColumn < colCount)
                {
                    var isAccentedCol = bar.ColumnMetas.Any(m => m.Column == playhead.ActiveColumn && m.Accent);
                    var startX = colLayout.GetCenter(playhead.ActiveColumn);
                    double cursorX;
                    if (playhead.StepProgress >= 0.0)
                    {
                        var endX = playhead.NextSameBarColumn > playhead.ActiveColumn && playhead.NextSameBarColumn < colCount
                            ? colLayout.GetCenter(playhead.NextSameBarColumn)
                            : Math.Max(startX, barRight - 2.0);
                        cursorX = startX + (endX - startX) * Math.Clamp(playhead.StepProgress, 0.0, 1.0);
                    }
                    else
                    {
                        cursorX = startX;
                    }

                    var cursorTop = staffTop - 9.0;
                    var cursorBottom = staffBottom + (section.ShowRhythmStems ? 22.0 : 8.0);
                    DrawPlayheadCursorNeedle(dc, cursorX, cursorTop, cursorBottom, isAccentedCol, scale: 1.0);
                }
            }

            y += rowTopHeight + StaffHeight + rhythmHeight + RowBottomGap;
        }
    }

    internal static void DrawPlayheadCursorNeedle(
        DrawingContext dc,
        double cursorX,
        double topY,
        double bottomY,
        bool isAccented,
        double scale = 1.0)
    {
        var haloBrush = isAccented ? PlayheadAccentHaloBrush : PlayheadHaloBrush;
        var brush = isAccented ? AccentOrangeBrush : PlayheadCursorBrush;
        var pen = Math.Abs(scale - 1.0) < 0.01
            ? (isAccented ? PlayheadAccentCursorPen : PlayheadCursorPen)
            : FreezePen(new Pen(brush, 2.0 * scale) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });

        var haloW = 6.0 * scale;
        dc.DrawRoundedRectangle(haloBrush, null, new Rect(cursorX - haloW / 2, topY, haloW, Math.Max(4.0, bottomY - topY)), 3.0 * scale, 3.0 * scale);
        dc.DrawLine(pen, new Point(cursorX, topY), new Point(cursorX, bottomY));

        // Crisp downward triangle cap (▼) above string 1 so slow-tempo practice tracking stays effortless
        var triHalfW = 4.2 * scale;
        var triH = 5.4 * scale;
        var tipY = topY + 1.5 * scale;
        var capGeo = new StreamGeometry();
        using (var ctx = capGeo.Open())
        {
            ctx.BeginFigure(new Point(cursorX - triHalfW, tipY - triH), isFilled: true, isClosed: true);
            ctx.LineTo(new Point(cursorX + triHalfW, tipY - triH), isStroked: false, isSmoothJoin: false);
            ctx.LineTo(new Point(cursorX, tipY), isStroked: false, isSmoothJoin: false);
        }
        capGeo.Freeze();
        dc.DrawGeometry(brush, null, capGeo);
    }

    /// <summary>
    /// Evaluates the smooth playhead state at <paramref name="elapsedMs"/> along a pre-rendered timeline.
    /// Automatically coalesces consecutive same-(BarIndex, Column) entries (e.g., note + trailing rest)
    /// so the vertical cursor glides smoothly and monotonically from each note to the next without snapping back.
    /// </summary>
    public static TabPlayheadState? EvaluatePlayheadAt(
        IReadOnlyList<TabScheduledPlayhead> timeline,
        double elapsedMs,
        ref int lastIndex,
        int loopStartBar = -1,
        int loopEndBar = -1)
    {
        if (timeline is null || timeline.Count == 0)
            return null;

        var safeMs = Math.Max(0.0, elapsedMs);
        var idx = Math.Clamp(lastIndex, 0, timeline.Count - 1);
        if (timeline[idx].OffsetMs > safeMs)
            idx = 0;
        while (idx + 1 < timeline.Count && timeline[idx + 1].OffsetMs <= safeMs)
            idx++;

        lastIndex = idx;
        var cur = timeline[idx];

        // Coalesce contiguous entries sharing the same (BarIndex, Column) — e.g. a note followed by a trailing rest at the same col
        var groupStartIdx = idx;
        while (groupStartIdx > 0 &&
               timeline[groupStartIdx - 1].BarIndex == cur.BarIndex &&
               timeline[groupStartIdx - 1].Column == cur.Column)
        {
            groupStartIdx--;
        }

        var groupEndIdx = idx;
        while (groupEndIdx + 1 < timeline.Count &&
               timeline[groupEndIdx + 1].BarIndex == cur.BarIndex &&
               timeline[groupEndIdx + 1].Column == cur.Column)
        {
            groupEndIdx++;
        }

        double groupStartMs = timeline[groupStartIdx].OffsetMs;
        var lastInGroup = timeline[groupEndIdx];
        double groupEndMs = lastInGroup.OffsetMs + Math.Max(1, lastInGroup.DurationMs);
        if (groupEndIdx + 1 < timeline.Count && timeline[groupEndIdx + 1].OffsetMs > groupStartMs)
            groupEndMs = timeline[groupEndIdx + 1].OffsetMs;

        var progress = Math.Clamp((safeMs - groupStartMs) / Math.Max(1.0, groupEndMs - groupStartMs), 0.0, 1.0);
        var nextSameBarCol = groupEndIdx + 1 < timeline.Count &&
                             timeline[groupEndIdx + 1].BarIndex == cur.BarIndex &&
                             timeline[groupEndIdx + 1].Column > cur.Column
            ? timeline[groupEndIdx + 1].Column
            : -1;

        return new TabPlayheadState(
            ActiveBarIndex: cur.BarIndex,
            ActiveColumn: cur.Column,
            LoopStartBar: loopStartBar,
            LoopEndBar: loopEndBar,
            StepProgress: progress,
            NextSameBarColumn: nextSameBarCol);
    }

    public static bool TryParseTimeSignature(string? raw, out string topNum, out string bottomNum)
    {
        topNum = "4";
        bottomNum = "4";
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var parts = raw.Trim().Split('/');
        if (parts.Length != 2) return false;
        var t = parts[0].Trim();
        var b = parts[1].Trim();
        if (!int.TryParse(t, NumberStyles.Integer, CultureInfo.InvariantCulture, out var num) ||
            !int.TryParse(b, NumberStyles.Integer, CultureInfo.InvariantCulture, out var den) ||
            num is < 1 or > 16 ||
            den is not (2 or 4 or 8 or 16))
        {
            return false;
        }
        topNum = num.ToString(CultureInfo.InvariantCulture);
        bottomNum = den.ToString(CultureInfo.InvariantCulture);
        return true;
    }

    private static Dictionary<int, TabColumnMeta> BuildMetaMap(TabBar bar) =>
        bar.ColumnMetas.GroupBy(m => m.Column).ToDictionary(g => g.Key, g => g.Last());

    internal static string GetBarTimeSignature(TabSection section, int barIndex) =>
        barIndex >= 0 && barIndex < section.Bars.Count && section.Bars[barIndex].TimeSignature is { } timeSignature
            ? timeSignature : section.TimeSignature;

    internal static bool HasMeterChange(TabSection section, int barIndex) =>
        barIndex > 0 && GetBarTimeSignature(section, barIndex) != GetBarTimeSignature(section, barIndex - 1);

    internal static double GetQuarterBeatsPerBar(string? timeSignature)
    {
        if (TryParseTimeSignature(timeSignature, out var topS, out var botS) &&
            int.TryParse(topS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var num) &&
            int.TryParse(botS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var den) &&
            num > 0 && den > 0)
        {
            return num * (4.0 / den);
        }
        return 4.0;
    }

    internal static double GetQuarterBeatsPerBar(TabBar bar, string? timeSignature)
    {
        var nominal = GetQuarterBeatsPerBar(timeSignature);
        return bar.PickupTicks is int ticks && ticks > 0 && ticks < nominal * TabBar.TicksPerQuarter
            ? (double)ticks / TabBar.TicksPerQuarter : nominal;
    }

    internal static double GetQuarterBeatsPerBar(TabSection section, int barIndex) =>
        barIndex >= 0 && barIndex < section.Bars.Count
            ? GetQuarterBeatsPerBar(section.Bars[barIndex], GetBarTimeSignature(section, barIndex))
            : GetQuarterBeatsPerBar(section.TimeSignature);

    internal static bool IsValidOpenStringMidi(int[]? notes) =>
        notes is { Length: 6 } && notes.All(note => note is >= 1 and <= 127);

    internal static GuitarTuning GetSectionTuning(TabSection section, GuitarTuning? fallback = null)
    {
        if (section.OpenStringMidi is not { } notes || !IsValidOpenStringMidi(notes))
            return fallback ?? MusicTheoryCatalog.Tunings[0];
        return MusicTheoryCatalog.Tunings.FirstOrDefault(tuning => tuning.OpenMidi.SequenceEqual(notes))
            ?? new GuitarTuning("imported", string.Join(" ", notes.Select(note => MusicTheoryCatalog.NoteName(note % 12))),
                "自定义", notes);
    }

    public static void DrawTimeSignature(
        DrawingContext dc,
        string topNum,
        string bottomNum,
        double leftX,
        double staffTop,
        double stringSpacing,
        Brush paperBackground,
        double pixelsPerDip,
        double scale = 1.0)
    {
        var fontSize = 13.5 * scale;
        var topFt = CreateText(topNum, fontSize, TimeSigTypeface, Ink, pixelsPerDip);
        var botFt = CreateText(bottomNum, fontSize, TimeSigTypeface, Ink, pixelsPerDip);
        var boxW = Math.Max(topFt.Width, botFt.Width) + 4 * scale;
        var cx = leftX + boxW / 2 + 1 * scale;

        var upperCenterY = staffTop + 1.15 * stringSpacing;
        var lowerCenterY = staffTop + 3.85 * stringSpacing;
        dc.DrawRectangle(paperBackground, null, new Rect(cx - boxW / 2, staffTop + 0.15 * stringSpacing, boxW, 4.7 * stringSpacing));
        dc.DrawText(topFt, new Point(cx - topFt.Width / 2, upperCenterY - topFt.Height / 2));
        dc.DrawText(botFt, new Point(cx - botFt.Width / 2, lowerCenterY - botFt.Height / 2));
    }

    public static Dictionary<int, TabDuration> ResolveBarDurations(TabBar bar, string? timeSignature = null)
    {
        var result = new Dictionary<int, TabDuration>();
        var colCount = Math.Max(1, bar.ColumnCount);
        var metaByCol = BuildMetaMap(bar);
        var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();

        var activeCols = new SortedSet<int>();
        foreach (var note in bar.Notes)
        {
            if (!restCols.Contains(note.Column) && note.Column >= 0 && note.Column < colCount && !string.IsNullOrWhiteSpace(note.Fret))
                activeCols.Add(note.Column);
        }
        foreach (var meta in bar.ColumnMetas)
        {
            if (meta.Column >= 0 && meta.Column < colCount &&
                (meta.Strum != TabStrumKind.None || meta.IsRest))
            {
                activeCols.Add(meta.Column);
            }
        }

        if (activeCols.Count == 0) return result;
        var quarterBeatsPerBar = GetQuarterBeatsPerBar(bar, timeSignature);
        var ordered = activeCols.ToList();
        for (var i = 0; i < ordered.Count; i++)
        {
            var col = ordered[i];
            if (metaByCol.TryGetValue(col, out var meta) && meta.Duration != TabDuration.Auto)
            {
                result[col] = meta.Duration;
                continue;
            }

            var nextCol = i + 1 < ordered.Count ? ordered[i + 1] : colCount;
            var span = Math.Max(1, nextCol - col);
            var quarterBeats = (span / (double)colCount) * quarterBeatsPerBar;
            TabDuration inferred;
            if (quarterBeats >= 3.5)
                inferred = TabDuration.Whole;
            else if (quarterBeats >= 1.75)
                inferred = TabDuration.Half;
            else if (quarterBeats >= 0.85)
                inferred = TabDuration.Quarter;
            else if (quarterBeats <= 0.078 && colCount >= 48)
                inferred = TabDuration.SixtyFourth;
            else if (quarterBeats <= 0.155 && colCount >= 28)
                inferred = TabDuration.ThirtySecond;
            else if (quarterBeats <= 0.34 && colCount >= 12)
                inferred = TabDuration.Sixteenth;
            else
                inferred = TabDuration.Eighth;

            result[col] = inferred;
        }
        return result;
    }

    internal static HashSet<(int Col, int Str)> ComputeTiedTargetCells(TabBar bar, TabBar? prevBar)
    {
        var result = new HashSet<(int Col, int Str)>();
        var colCount = Math.Max(1, bar.ColumnCount);
        var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();

        foreach (var note in bar.Notes)
        {
            if (restCols.Contains(note.Column) || note.LinkToNext != TabLinkKind.Tie ||
                note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount)
                continue;

            var nextNote = bar.Notes
                .Where(n => !restCols.Contains(n.Column) && n.StringIndex == note.StringIndex &&
                            n.Column > note.Column && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret))
                .OrderBy(n => n.Column)
                .FirstOrDefault();

            if (nextNote is not null)
                result.Add((nextNote.Column, nextNote.StringIndex));
        }

        if (prevBar is not null)
        {
            var prevRestCols = prevBar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
            for (var str = 0; str < 6; str++)
            {
                var lastPrev = prevBar.Notes
                    .Where(n => !prevRestCols.Contains(n.Column) && n.StringIndex == str && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderByDescending(n => n.Column)
                    .FirstOrDefault();
                if (lastPrev is null || lastPrev.LinkToNext != TabLinkKind.Tie)
                    continue;

                var firstHere = bar.Notes
                    .Where(n => !restCols.Contains(n.Column) && n.StringIndex == str && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderBy(n => n.Column)
                    .FirstOrDefault();
                if (firstHere is not null)
                    result.Add((firstHere.Column, str));
            }
        }

        return result;
    }

    public static void DrawNoteCell(
        DrawingContext dc,
        TabNote note,
        double cx,
        double sy,
        double fretFontSize,
        Typeface fretTypeface,
        Brush inkBrush,
        Brush paperBackground,
        double pixelsPerDip,
        double scale = 1.0,
        bool isTiedTarget = false)
    {
        var displayFret = note.Technique switch
        {
            TabNoteTechnique.GhostNote => $"({note.Fret})",
            TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic or TabNoteTechnique.PinchHarmonic => $"<{note.Fret}>",
            _ => isTiedTarget ? $"({note.Fret})" : note.Fret
        };
        var effectiveInk = isTiedTarget ? Quiet : inkBrush;
        var ft = CreateText(displayFret, fretFontSize, fretTypeface, effectiveInk, pixelsPerDip);
        var mainLeft = cx - ft.Width / 2;
        var mainRight = mainLeft + ft.Width;
        var mainMask = new Rect(mainLeft - 2.5 * scale, sy - ft.Height / 2 + 0.5 * scale, ft.Width + 5.0 * scale, ft.Height - 1.0 * scale);
        dc.DrawRectangle(paperBackground, null, mainMask);
        dc.DrawText(ft, new Point(mainLeft, sy - ft.Height / 2));

        var linkPen = Math.Abs(scale - 1.0) < 0.01 ? LinkPen : FreezePen(new Pen(Green, 1.15 * scale));
        var slidePen = FreezePen(new Pen(Green, 1.32 * scale) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
        if (note.Technique == TabNoteTechnique.SlideIn && string.IsNullOrWhiteSpace(note.GraceFret))
            dc.DrawLine(slidePen, new Point(mainLeft - 10.5 * scale, sy + 3.6 * scale), new Point(mainLeft - 1.8 * scale, sy - 2.6 * scale));

        if (note.Technique == TabNoteTechnique.SlideOut)
            dc.DrawLine(slidePen, new Point(mainRight + 1.8 * scale, sy - 2.6 * scale), new Point(mainRight + 10.5 * scale, sy + 3.6 * scale));

        if (note.Technique == TabNoteTechnique.Tap)
        {
            var tFt = CreateText("T", 7.8 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var tx = cx - tFt.Width / 2;
            var ty = sy - ft.Height / 2 - 7.8 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(tx - 1 * scale, ty + 0.5 * scale, tFt.Width + 2 * scale, tFt.Height - 1 * scale));
            dc.DrawText(tFt, new Point(tx, ty));
        }

        if (string.IsNullOrWhiteSpace(note.GraceFret))
            return;

        var graceSize = Math.Max(6.5, fretFontSize * 0.72);
        var graceFt = CreateText(note.GraceFret.Trim(), graceSize, fretTypeface, inkBrush, pixelsPerDip);
        var linkGap = 7.0 * scale;
        var graceX = mainLeft - linkGap - graceFt.Width;
        var graceY = sy - graceFt.Height / 2 - 1.2 * scale;
        var graceMask = new Rect(graceX - 1.5 * scale, graceY + 0.5 * scale, graceFt.Width + 3.0 * scale, graceFt.Height - 1.0 * scale);
        dc.DrawRectangle(paperBackground, null, graceMask);
        dc.DrawText(graceFt, new Point(graceX, graceY));

        var xStart = graceX + graceFt.Width + 0.8 * scale;
        var xEnd = mainLeft - 1.0 * scale;
        if (xEnd <= xStart + 1.0) return;

        var effLink = note.GraceLink == TabLinkKind.None ? TabLinkKind.Slide : note.GraceLink;
        if (effLink == TabLinkKind.Slide)
        {
            var gNum = TryParseFretNumber(note.GraceFret);
            var tNum = TryParseFretNumber(note.Fret);
            var up = gNum is not null && tNum is not null ? tNum.Value >= gNum.Value : true;
            var dy = (up ? 2.0 : -2.0) * scale;
            dc.DrawLine(linkPen, new Point(xStart, sy + dy), new Point(xEnd, sy - dy));

            var sFt = CreateText("s", 7.2 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var midX = (xStart + xEnd) / 2;
            var sY = sy - 9.2 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(midX - sFt.Width / 2 - 0.8 * scale, sY + 0.5 * scale, sFt.Width + 1.6 * scale, sFt.Height - 1.0 * scale));
            dc.DrawText(sFt, new Point(midX - sFt.Width / 2, sY));
        }
        else
        {
            var startPt = new Point(xStart, sy - 2.2 * scale);
            var endPt = new Point(xEnd, sy - 2.2 * scale);
            var ctrlPt = new Point((xStart + xEnd) / 2, sy - 7.0 * scale);
            DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);

            if (effLink is TabLinkKind.HammerOn or TabLinkKind.PullOff)
            {
                var tok = effLink == TabLinkKind.HammerOn ? "h" : "p";
                var lFt = CreateText(tok, 7.2 * scale, TabTitleTypeface, Green, pixelsPerDip);
                var midX = (xStart + xEnd) / 2;
                var lY = sy - 11.2 * scale;
                dc.DrawRectangle(paperBackground, null, new Rect(midX - lFt.Width / 2 - 0.8 * scale, lY + 0.5 * scale, lFt.Width + 1.6 * scale, lFt.Height - 1.0 * scale));
                dc.DrawText(lFt, new Point(midX - lFt.Width / 2, lY));
            }
        }
    }

    public static void DrawBarDecorations(
        DrawingContext dc,
        TabBar bar,
        double barLeft,
        double barRight,
        double staffTop,
        double staffBottom,
        double stringSpacing,
        bool showRhythmStems,
        Brush paperBackground,
        double pixelsPerDip,
        double scale = 1.0)
    {
        DrawBarPreNotes(dc, bar, barLeft, barRight, staffTop, stringSpacing, scale);
        DrawBarPostNotes(dc, bar, barLeft, barRight, staffTop, staffBottom, stringSpacing, showRhythmStems, paperBackground, pixelsPerDip, scale);
    }

    public static void DrawBarPreNotes(
        DrawingContext dc,
        TabBar bar,
        double barLeft,
        double barRight,
        double staffTop,
        double stringSpacing,
        double scale = 1.0,
        double? innerLeftOverride = null,
        double? colWidthOverride = null,
        TabBarColumnLayout? columnLayoutOverride = null)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        var layout = columnLayoutOverride ?? TabBarColumnLayout.CreateUniform(barLeft, barRight, colCount, innerLeftOverride, colWidthOverride);
        var strumPen = Math.Abs(scale - 1.0) < 0.01 ? StrumPen : FreezePen(new Pen(Ink, 1.25 * scale));

        foreach (var meta in bar.ColumnMetas)
        {
            if (meta.IsRest || meta.Column < 0 || meta.Column >= colCount || meta.Strum == TabStrumKind.None)
                continue;

            var cx = layout.GetCenter(meta.Column);
            var colW = layout.GetWidth(meta.Column);
            var colStrings = bar.Notes
                .Where(n => n.Column == meta.Column && !string.IsNullOrWhiteSpace(n.Fret) && n.StringIndex is >= 0 and <= 5)
                .Select(n => n.StringIndex)
                .ToList();

            var hasFretDigits = colStrings.Count > 0;
            // Offset arrow slightly left of fret numbers so fret masks never cover the strum shaft!
            var arrowX = hasFretDigits
                ? Math.Max(barLeft + 4.5 * scale, cx - Math.Min(8.2 * scale, colW * 0.30))
                : cx;

            var topStr = hasFretDigits ? colStrings.Min() : 0;
            var botStr = hasFretDigits ? colStrings.Max() : 5;
            if (botStr - topStr < 2)
            {
                topStr = 0;
                botStr = 5;
            }
            var yTop = staffTop + topStr * stringSpacing - 3.6 * scale;
            var yBot = staffTop + botStr * stringSpacing + 3.6 * scale;

            switch (meta.Strum)
            {
                case TabStrumKind.Down:
                {
                    dc.DrawLine(strumPen, new Point(arrowX, yBot), new Point(arrowX, yTop));
                    DrawFilledArrowhead(dc, Ink, new Point(arrowX, yTop), pointUp: true, scale);
                    break;
                }
                case TabStrumKind.Up:
                {
                    dc.DrawLine(strumPen, new Point(arrowX, yTop), new Point(arrowX, yBot));
                    DrawFilledArrowhead(dc, Ink, new Point(arrowX, yBot), pointUp: false, scale);
                    break;
                }
                case TabStrumKind.Mute:
                {
                    dc.DrawLine(strumPen, new Point(arrowX, yBot), new Point(arrowX, yTop));
                    DrawFilledArrowhead(dc, Ink, new Point(arrowX, yTop), pointUp: true, scale);
                    var midY = (yTop + yBot) / 2;
                    var r = 4.0 * scale;
                    dc.DrawLine(strumPen, new Point(arrowX - r, midY - r), new Point(arrowX + r, midY + r));
                    dc.DrawLine(strumPen, new Point(arrowX + r, midY - r), new Point(arrowX - r, midY + r));
                    break;
                }
                case TabStrumKind.Slap:
                {
                    // Percussive fingerstyle slap / hit (bold X across bass-mid strings + percussive cap)
                    var midY = staffTop + 2.5 * stringSpacing;
                    var r = 4.6 * scale;
                    var slapPen = FreezePen(new Pen(AccentOrangeBrush, 1.5 * scale));
                    dc.DrawEllipse(Brushes.White, slapPen, new Point(arrowX, midY), r + 1.2 * scale, r + 1.2 * scale);
                    dc.DrawLine(slapPen, new Point(arrowX - r * 0.72, midY - r * 0.72), new Point(arrowX + r * 0.72, midY + r * 0.72));
                    dc.DrawLine(slapPen, new Point(arrowX + r * 0.72, midY - r * 0.72), new Point(arrowX - r * 0.72, midY + r * 0.72));
                    break;
                }
                case TabStrumKind.Arpeggio:
                {
                    var ax = hasFretDigits ? Math.Max(barLeft + 4.0 * scale, cx - 8.8 * scale) : cx;
                    var waveStep = 3.4 * scale;
                    var waveAmp = 2.0 * scale;
                    var geo = new StreamGeometry();
                    using (var ctx = geo.Open())
                    {
                        var curY = yBot;
                        ctx.BeginFigure(new Point(ax, curY), isFilled: false, isClosed: false);
                        var dir = -1;
                        while (curY - waveStep > yTop + 3.0 * scale)
                        {
                            curY -= waveStep;
                            ctx.LineTo(new Point(ax + dir * waveAmp, curY), isStroked: true, isSmoothJoin: true);
                            dir = -dir;
                        }
                        ctx.LineTo(new Point(ax, yTop), isStroked: true, isSmoothJoin: true);
                    }
                    geo.Freeze();
                    dc.DrawGeometry(null, strumPen, geo);
                    DrawFilledArrowhead(dc, Ink, new Point(ax, yTop), pointUp: true, scale * 0.88);
                    break;
                }
            }
        }
    }

    private static void DrawFilledArrowhead(DrawingContext dc, Brush brush, Point tip, bool pointUp, double scale)
    {
        var dy = (pointUp ? 4.8 : -4.8) * scale;
        var dx = 3.1 * scale;
        var geo = new StreamGeometry();
        using (var ctx = geo.Open())
        {
            ctx.BeginFigure(tip, isFilled: true, isClosed: true);
            ctx.LineTo(new Point(tip.X - dx, tip.Y + dy), isStroked: false, isSmoothJoin: false);
            ctx.LineTo(new Point(tip.X + dx, tip.Y + dy), isStroked: false, isSmoothJoin: false);
        }
        geo.Freeze();
        dc.DrawGeometry(brush, null, geo);
    }

    public static void DrawBarPostNotes(
        DrawingContext dc,
        TabBar bar,
        double barLeft,
        double barRight,
        double staffTop,
        double staffBottom,
        double stringSpacing,
        bool showRhythmStems,
        Brush paperBackground,
        double pixelsPerDip,
        double scale = 1.0,
        TabBar? prevBar = null,
        TabBar? nextBar = null,
        bool prevBarSameRow = false,
        bool nextBarSameRow = false,
        string? timeSignature = null,
        double? innerLeftOverride = null,
        double? colWidthOverride = null,
        TabBarColumnLayout? columnLayoutOverride = null,
        TabBarColumnLayout? nextBarLayoutOverride = null)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        var layout = columnLayoutOverride ?? TabBarColumnLayout.CreateUniform(barLeft, barRight, colCount, innerLeftOverride, colWidthOverride);
        var barPen = Math.Abs(scale - 1.0) < 0.01 ? BarlinePen : FreezePen(new Pen(BarlineBrush, 1.1 * scale));
        var heavyPen = Math.Abs(scale - 1.0) < 0.01 ? HeavyBarlinePen : FreezePen(new Pen(Ink, 2.1 * scale));
        var linkPen = Math.Abs(scale - 1.0) < 0.01 ? LinkPen : FreezePen(new Pen(Green, 1.15 * scale));
        var stemPen = Math.Abs(scale - 1.0) < 0.01 ? StemPen : FreezePen(new Pen(Ink, 1.15 * scale));
        var beamPen = Math.Abs(scale - 1.0) < 0.01 ? BeamPen : FreezePen(new Pen(Ink, 2.2 * scale));
        var subBeamPen = Math.Abs(scale - 1.0) < 0.01 ? SubBeamPen : FreezePen(new Pen(Ink, 1.8 * scale));
        var voltaPen = Math.Abs(scale - 1.0) < 0.01 ? VoltaPen : FreezePen(new Pen(Ink, 1.1 * scale));
        var accentPen = Math.Abs(scale - 1.0) < 0.01 ? AccentMarkPen : FreezePen(new Pen(AccentOrangeBrush, 1.5 * scale));

        var durations = ResolveBarDurations(bar, timeSignature);
        var metaByCol = BuildMetaMap(bar);
        var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();

        // 1. Repeat barlines, repeat count (×3), and Volta brackets (1. / 2.)
        if (bar.RepeatStart)
        {
            dc.DrawLine(heavyPen, new Point(barLeft, staffTop), new Point(barLeft, staffBottom));
            dc.DrawLine(barPen, new Point(barLeft + 3.5 * scale, staffTop), new Point(barLeft + 3.5 * scale, staffBottom));
            dc.DrawEllipse(Ink, null, new Point(barLeft + 7.2 * scale, staffTop + 1.5 * stringSpacing), 1.45 * scale, 1.45 * scale);
            dc.DrawEllipse(Ink, null, new Point(barLeft + 7.2 * scale, staffTop + 3.5 * stringSpacing), 1.45 * scale, 1.45 * scale);
        }

        if (bar.RepeatEnd)
        {
            dc.DrawEllipse(Ink, null, new Point(barRight - 7.2 * scale, staffTop + 1.5 * stringSpacing), 1.45 * scale, 1.45 * scale);
            dc.DrawEllipse(Ink, null, new Point(barRight - 7.2 * scale, staffTop + 3.5 * stringSpacing), 1.45 * scale, 1.45 * scale);
            dc.DrawLine(barPen, new Point(barRight - 3.5 * scale, staffTop), new Point(barRight - 3.5 * scale, staffBottom));
            dc.DrawLine(heavyPen, new Point(barRight, staffTop), new Point(barRight, staffBottom));

            if (bar.RepeatCount > 2)
            {
                var repFt = CreateText($"×{bar.RepeatCount}", 8.5 * scale, TabTitleTypeface, Ink, pixelsPerDip);
                dc.DrawText(repFt, new Point(barRight - repFt.Width - 2 * scale, staffTop - 19.0 * scale));
            }
        }

        if (bar.AlternateEnding > 0)
        {
            var vy = staffTop - 27.5 * scale;
            var vh = 6.5 * scale;
            var prevHasSameVolta = prevBar?.AlternateEnding == bar.AlternateEnding;
            var nextHasSameVolta = nextBar?.AlternateEnding == bar.AlternateEnding;
            if (!prevHasSameVolta)
                dc.DrawLine(voltaPen, new Point(barLeft + 1 * scale, vy), new Point(barLeft + 1 * scale, vy + vh));
            dc.DrawLine(voltaPen, new Point(barLeft + 1 * scale, vy), new Point(barRight - 1 * scale, vy));
            if (bar.RepeatEnd && !nextHasSameVolta)
                dc.DrawLine(voltaPen, new Point(barRight - 1 * scale, vy), new Point(barRight - 1 * scale, vy + vh));

            if (!prevHasSameVolta)
            {
                var vFt = CreateText($"{bar.AlternateEnding}.", 8.2 * scale, TabTitleTypeface, Ink, pixelsPerDip);
                dc.DrawText(vFt, new Point(barLeft + 4.5 * scale, vy + 0.6 * scale));
            }
        }

        // 2. ON-STAFF RESTS (Always visible on the strings even when rhythm stems are turned off!)
        foreach (var (col, dur) in durations)
        {
            if (metaByCol.TryGetValue(col, out var meta) && meta.IsRest)
            {
                var cx = layout.GetCenter(col);
                DrawOnStaffRest(dc, dur, meta.Dotted, cx, staffTop, stringSpacing, paperBackground, stemPen, scale);
            }
        }

        // 3. Lane 1: Accent marks (>) cleanly separated above Bend/Vibrato/Slur lanes and below Chords
        foreach (var meta in bar.ColumnMetas)
        {
            if (meta.Column < 0 || meta.Column >= colCount || !meta.Accent) continue;
            var mcx = layout.GetCenter(meta.Column);
            var ay = staffTop - 23.5 * scale;
            dc.DrawLine(accentPen, new Point(mcx - 3.8 * scale, ay - 2.3 * scale), new Point(mcx + 3.8 * scale, ay));
            dc.DrawLine(accentPen, new Point(mcx - 3.8 * scale, ay + 2.3 * scale), new Point(mcx + 3.8 * scale, ay));
        }

        // 4. Note-to-note links (H / P / S / Tie), including cross-bar & row-wrap continuation!
        var tiedTargetCols = new HashSet<(int Col, int Str)>();
        foreach (var note in bar.Notes)
        {
            if (restCols.Contains(note.Column) || note.LinkToNext == TabLinkKind.None ||
                note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount)
                continue;

            var x1 = layout.GetCenter(note.Column);
            var sy = staffTop + note.StringIndex * stringSpacing;

            var nextNote = bar.Notes
                .Where(n => !restCols.Contains(n.Column) && n.StringIndex == note.StringIndex && n.Column > note.Column && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret))
                .OrderBy(n => n.Column)
                .FirstOrDefault();

            if (nextNote is not null)
            {
                var x2 = layout.GetCenter(nextNote.Column);
                if (note.LinkToNext == TabLinkKind.Tie)
                    tiedTargetCols.Add((nextNote.Column, nextNote.StringIndex));
                DrawNoteLinkBetween(dc, note.LinkToNext, note.Fret, nextNote.Fret, x1, x2, sy, linkPen, paperBackground, pixelsPerDip, scale, nextNote.GraceFret);
            }
            else if (nextBar is not null)
            {
                // Cross-bar link to first note on same string in nextBar!
                var nextBarRestCols = nextBar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                var targetInNext = nextBar.Notes
                    .Where(n => !nextBarRestCols.Contains(n.Column) && n.StringIndex == note.StringIndex && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderBy(n => n.Column)
                    .FirstOrDefault();

                if (targetInNext is not null)
                {
                    if (nextBarSameRow)
                    {
                        double x2;
                        if (nextBarLayoutOverride is not null)
                        {
                            x2 = nextBarLayoutOverride.GetCenter(targetInNext.Column);
                        }
                        else if (innerLeftOverride.HasValue)
                        {
                            GetBarColumnMetrics(nextBar, barRight, barRight + (barRight - barLeft), scale, out var nextInnerLeft, out var nextColWidth);
                            x2 = nextInnerLeft + (targetInNext.Column + 0.5) * nextColWidth;
                        }
                        else
                        {
                            var nextColWidth = (barRight - barLeft) / Math.Max(1, nextBar.ColumnCount);
                            x2 = barRight + (targetInNext.Column + 0.5) * nextColWidth;
                        }
                        DrawNoteLinkBetween(dc, note.LinkToNext, note.Fret, targetInNext.Fret, x1, x2, sy, linkPen, paperBackground, pixelsPerDip, scale, targetInNext.GraceFret);
                    }
                    else
                    {
                        // Outgoing half-arc to row right edge
                        var startPt = new Point(x1 + 5.0 * scale, sy - 3.5 * scale);
                        var endPt = new Point(barRight + 3.0 * scale, sy - 5.5 * scale);
                        var ctrlPt = new Point((startPt.X + endPt.X) / 2, sy - 8.5 * scale);
                        DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);
                    }
                }
            }
        }

        // Incoming cross-bar link when previous bar wrapped from previous row (or track tied targets from prevBar)
        if (prevBar is not null)
        {
            var prevRestCols = prevBar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
            for (var s = 0; s < 6; s++)
            {
                var str = s;
                var lastPrev = prevBar.Notes
                    .Where(n => !prevRestCols.Contains(n.Column) && n.StringIndex == str && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderByDescending(n => n.Column)
                    .FirstOrDefault();
                if (lastPrev is null || lastPrev.LinkToNext == TabLinkKind.None) continue;

                var firstHere = bar.Notes
                    .Where(n => !restCols.Contains(n.Column) && n.StringIndex == str && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderBy(n => n.Column)
                    .FirstOrDefault();
                if (firstHere is null) continue;

                if (lastPrev.LinkToNext == TabLinkKind.Tie)
                    tiedTargetCols.Add((firstHere.Column, str));

                if (!prevBarSameRow)
                {
                    var sy = staffTop + str * stringSpacing;
                    var x2 = layout.GetCenter(firstHere.Column) - 5.0 * scale - GetGraceLeftExtent(firstHere.GraceFret, scale);
                    var startPt = new Point(barLeft - 3.0 * scale, sy - 5.5 * scale);
                    var endPt = new Point(Math.Max(barLeft + 1.0 * scale, x2), sy - 3.5 * scale);
                    var ctrlPt = new Point((startPt.X + endPt.X) / 2, sy - 8.5 * scale);
                    DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);
                }
            }
        }

        // 5. Lanes 2 & 3: Note & column expression techniques (Bend, Harmonics, Vibrato, Palm Mute, Let Ring)
        DrawBarTechniques(dc, bar, restCols, barLeft, barRight, layout, colCount, staffTop, stringSpacing, linkPen, paperBackground, pixelsPerDip, scale);

        // 6. Tuplet brackets (└─ 3 ─┘) & Rhythm stems/beams/dots
        var stemTop = staffBottom + 3.5 * scale;
        var stemBottom = staffBottom + 16.0 * scale;
        var halfStemTop = staffBottom + 9.2 * scale;

        if (showRhythmStems && durations.Count > 0)
        {
            var beatCols = ResolveBeatColumns(colCount, timeSignature);
            var tupletGroupByCol = BuildTupletGroupMap(bar, colCount);

            foreach (var (col, dur) in durations.OrderBy(kv => kv.Key))
            {
                var meta = metaByCol.GetValueOrDefault(col);
                if (meta?.IsRest == true)
                    continue; // Rests are already drawn cleanly on the staff!

                var cx = layout.GetCenter(col);
                var colNotes = bar.Notes.Where(n => n.Column == col && !string.IsNullOrWhiteSpace(n.Fret)).ToList();
                var isPureTiedContinuation = colNotes.Count > 0 && colNotes.All(n => tiedTargetCols.Contains((col, n.StringIndex)));
                var curStemPen = isPureTiedContinuation ? QuietPen : stemPen;

                if (dur == TabDuration.Whole)
                {
                    // Standard whole-note rhythm indicator: small open circle at stem bottom (no vertical stem)
                    dc.DrawEllipse(paperBackground, curStemPen, new Point(cx, stemBottom - 2.2 * scale), 3.0 * scale, 2.0 * scale);
                }
                else if (dur == TabDuration.Half)
                {
                    dc.DrawLine(curStemPen, new Point(cx, halfStemTop), new Point(cx, stemBottom));
                }
                else if (dur is TabDuration.Quarter or TabDuration.Eighth or TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)
                {
                    dc.DrawLine(curStemPen, new Point(cx, stemTop), new Point(cx, stemBottom));
                }

                if (meta?.Dotted == true)
                    dc.DrawEllipse(Ink, null, new Point(cx + 4.4 * scale, stemBottom - 3.2 * scale), 1.35 * scale, 1.35 * scale);
            }

            // Beam consecutive Eighth / Sixteenth / ThirtySecond non-rest columns within each beat group (or tuplet group)
            var orderedSub = durations
                .Where(kv => metaByCol.GetValueOrDefault(kv.Key)?.IsRest != true && kv.Value is TabDuration.Eighth or TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)
                .OrderBy(kv => kv.Key)
                .ToList();

            var run = new List<(int Col, TabDuration Dur)>();
            void DrawSubBeamLevel(double beamY, Func<TabDuration, bool> predicate)
            {
                var idx = 0;
                while (idx < run.Count)
                {
                    if (!predicate(run[idx].Dur))
                    {
                        idx++;
                        continue;
                    }
                    var endIdx = idx;
                    while (endIdx + 1 < run.Count && predicate(run[endIdx + 1].Dur))
                        endIdx++;

                    var sx1 = layout.GetCenter(run[idx].Col);
                    if (endIdx > idx)
                    {
                        var sx2 = layout.GetCenter(run[endIdx].Col);
                        dc.DrawLine(subBeamPen, new Point(sx1, beamY), new Point(sx2, beamY));
                    }
                    else
                    {
                        var hookDir = idx == 0 ? 1 : -1;
                        var colW = layout.GetWidth(run[idx].Col);
                        dc.DrawLine(subBeamPen, new Point(sx1, beamY), new Point(sx1 + hookDir * Math.Min(6.5 * scale, colW * 0.45), beamY));
                    }
                    idx = endIdx + 1;
                }
            }

            void FlushRun()
            {
                if (run.Count == 0) return;
                if (run.Count == 1)
                {
                    var cx = layout.GetCenter(run[0].Col);
                    dc.DrawLine(subBeamPen, new Point(cx, stemBottom), new Point(cx + 5.2 * scale, stemBottom - 3.0 * scale));
                    if (run[0].Dur is TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)
                        dc.DrawLine(subBeamPen, new Point(cx, stemBottom - 2.9 * scale), new Point(cx + 5.2 * scale, stemBottom - 5.9 * scale));
                    if (run[0].Dur is TabDuration.ThirtySecond or TabDuration.SixtyFourth)
                        dc.DrawLine(subBeamPen, new Point(cx, stemBottom - 5.8 * scale), new Point(cx + 5.2 * scale, stemBottom - 8.8 * scale));
                    if (run[0].Dur == TabDuration.SixtyFourth)
                        dc.DrawLine(subBeamPen, new Point(cx, stemBottom - 8.7 * scale), new Point(cx + 5.2 * scale, stemBottom - 11.7 * scale));
                }
                else
                {
                    var xStart = layout.GetCenter(run[0].Col);
                    var xEnd = layout.GetCenter(run[^1].Col);
                    dc.DrawLine(beamPen, new Point(xStart, stemBottom), new Point(xEnd, stemBottom));

                    DrawSubBeamLevel(stemBottom - 3.2 * scale, d => d is TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth);
                    DrawSubBeamLevel(stemBottom - 6.4 * scale, d => d is TabDuration.ThirtySecond or TabDuration.SixtyFourth);
                    DrawSubBeamLevel(stemBottom - 9.6 * scale, d => d == TabDuration.SixtyFourth);
                }
                run.Clear();
            }

            var prevGroupKey = -1;
            var prevCol = -99;
            foreach (var item in orderedSub)
            {
                var groupKey = tupletGroupByCol.TryGetValue(item.Key, out var tGrp)
                    ? 1000 + tGrp
                    : (item.Key / beatCols);
                // Break beam if beat group changes OR if a rest/quarter note intervened between columns
                var hasInterveningBreak = durations.Keys.Any(k => k > prevCol && k < item.Key &&
                    (metaByCol.GetValueOrDefault(k)?.IsRest == true || durations[k] is not (TabDuration.Eighth or TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)));
                if (run.Count > 0 && (groupKey != prevGroupKey || hasInterveningBreak))
                    FlushRun();
                run.Add((item.Key, item.Value));
                prevGroupKey = groupKey;
                prevCol = item.Key;
            }
            FlushRun();
        }

        // Draw Tuplet Brackets (└─ 3 ─┘ / └─ 6 ─┘) cleanly below stems (or right below staff if stems hidden)
        DrawTupletBrackets(dc, bar, layout, colCount, showRhythmStems ? stemBottom + 5.5 * scale : staffBottom + 5.5 * scale, paperBackground, pixelsPerDip, scale);
    }

    private static int ResolveBeatColumns(int colCount, string? timeSignature)
    {
        if (TryParseTimeSignature(timeSignature, out var topS, out var botS) &&
            int.TryParse(topS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var num) &&
            int.TryParse(botS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var den) &&
            num > 0 && den > 0)
        {
            if (den == 8 && num % 3 == 0)
            {
                var groups = Math.Max(1, num / 3);
                if (colCount % groups == 0)
                    return Math.Max(1, colCount / groups);
            }
            else if (colCount % num == 0)
            {
                return Math.Max(1, colCount / num);
            }
        }
        return colCount >= 32 ? 8 : colCount == 24 ? 6 : colCount == 16 ? 4 : (colCount is 6 or 12 ? 3 : 2);
    }

    public static double GetTupletDurationScale(int tupletGroup) => tupletGroup switch
    {
        2 => 3.0 / 2.0,
        3 => 2.0 / 3.0,
        4 => 3.0 / 4.0,
        5 => 4.0 / 5.0,
        6 => 4.0 / 6.0,
        7 => 4.0 / 7.0,
        _ => 1.0
    };

    private static List<(int StartCol, int EndCol, int TupletValue)> CollectTupletSpans(TabBar bar, int colCount)
    {
        var spans = new List<(int StartCol, int EndCol, int TupletValue)>();
        var tupletCols = bar.ColumnMetas
            .Where(m => m.TupletGroup is >= 2 and <= 7 && m.Column >= 0 && m.Column < colCount)
            .GroupBy(m => m.Column)
            .Select(g => (Col: g.Key, Tuplet: g.Last().TupletGroup))
            .OrderBy(t => t.Col)
            .ToList();

        var idx = 0;
        while (idx < tupletCols.Count)
        {
            var startCol = tupletCols[idx].Col;
            var tupletN = tupletCols[idx].Tuplet;
            var endCol = startCol;
            var count = 1;
            while (idx + 1 < tupletCols.Count &&
                   tupletCols[idx + 1].Col == endCol + 1 &&
                   tupletCols[idx + 1].Tuplet == tupletN &&
                   count < tupletN)
            {
                idx++;
                endCol = tupletCols[idx].Col;
                count++;
            }
            spans.Add((startCol, endCol, tupletN));
            idx++;
        }

        return spans;
    }

    private static Dictionary<int, int> BuildTupletGroupMap(TabBar bar, int colCount)
    {
        var map = new Dictionary<int, int>();
        var spans = CollectTupletSpans(bar, colCount);
        for (var groupId = 0; groupId < spans.Count; groupId++)
        {
            var (startCol, endCol, _) = spans[groupId];
            for (var c = startCol; c <= endCol; c++)
                map[c] = groupId;
        }
        return map;
    }

    private static double GetGraceLeftExtent(string? graceFret, double scale)
    {
        var trimmed = graceFret?.Trim();
        if (string.IsNullOrEmpty(trimmed)) return 0.0;
        // Mirrors DrawNoteCell grace positioning: linkGap (7.0) + grace digit width + left mask pad (2.5)
        var graceWidth = (trimmed.Length >= 2 ? 11.0 : 6.5) * scale;
        return 7.0 * scale + graceWidth + 2.5 * scale;
    }

    private static void DrawNoteLinkBetween(
        DrawingContext dc,
        TabLinkKind kind,
        string fret1,
        string fret2,
        double x1,
        double x2,
        double sy,
        Pen linkPen,
        Brush paperBackground,
        double pixelsPerDip,
        double scale,
        string? nextGraceFret = null)
    {
        var leftEdgeOffset = ((fret1?.Trim().Length ?? 1) >= 2 ? 6.8 : 5.2) * scale;
        var graceExtent = GetGraceLeftExtent(nextGraceFret, scale);
        var rightEdgeOffset = ((fret2?.Trim().Length ?? 1) >= 2 ? 6.8 : 5.2) * scale + graceExtent;

        if (kind == TabLinkKind.Slide)
        {
            if (x2 - rightEdgeOffset <= x1 + leftEdgeOffset + 2.0 * scale) return;
            var p1 = TryParseFretNumber(fret1);
            var p2 = TryParseFretNumber(fret2);
            var up = p1 is not null && p2 is not null ? p2.Value >= p1.Value : true;
            var dy = (up ? 2.6 : -2.6) * scale;
            dc.DrawLine(linkPen, new Point(x1 + leftEdgeOffset, sy + dy), new Point(x2 - rightEdgeOffset, sy - dy));
            var sFt = CreateText("S", 7.6 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var midX = (x1 + leftEdgeOffset + x2 - rightEdgeOffset) / 2;
            dc.DrawRectangle(paperBackground, null, new Rect(midX - sFt.Width / 2 - 1, sy - 9.8 * scale, sFt.Width + 2, sFt.Height - 1));
            dc.DrawText(sFt, new Point(midX - sFt.Width / 2, sy - 10.2 * scale));
        }
        else
        {
            var startX = x1 + leftEdgeOffset * 0.88;
            var endX = x2 - rightEdgeOffset * 0.88;
            // Arcs (Tie / HammerOn / PullOff) sit above the fret digits, so tighten anchors gracefully on dense adjacent columns instead of dropping the arc
            if (endX - startX < 4.0 * scale && graceExtent <= 0.01 && x2 - x1 >= 6.0 * scale)
            {
                var inset = Math.Min(2.4 * scale, (x2 - x1) * 0.18);
                startX = x1 + inset;
                endX = x2 - inset;
            }
            if (endX - startX < 3.5 * scale) return;

            var span = Math.Max(8.0, endX - startX);
            var arcLift = Math.Min(6.8 * scale, Math.Max(4.2 * scale, span * 0.14));
            var startPt = new Point(startX, sy - 3.8 * scale);
            var endPt = new Point(endX, sy - 3.8 * scale);
            var ctrlPt = new Point((startPt.X + endPt.X) / 2, startPt.Y - arcLift);
            DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);

            if (kind is TabLinkKind.HammerOn or TabLinkKind.PullOff)
            {
                var label = kind == TabLinkKind.HammerOn ? "H" : "P";
                var ft = CreateText(label, 7.6 * scale, TabTitleTypeface, Green, pixelsPerDip);
                var labelX = (startPt.X + endPt.X) / 2 - ft.Width / 2;
                var labelY = startPt.Y - arcLift * 0.55 - ft.Height + 1.4 * scale;
                dc.DrawRectangle(paperBackground, null, new Rect(labelX - 1, labelY + 1, ft.Width + 2, ft.Height - 2));
                dc.DrawText(ft, new Point(labelX, labelY));
            }
        }
    }

    private static void DrawQuadCurve(DrawingContext dc, Pen pen, Point startPt, Point ctrlPt, Point endPt)
    {
        var geo = new StreamGeometry();
        using (var ctx = geo.Open())
        {
            ctx.BeginFigure(startPt, isFilled: false, isClosed: false);
            ctx.QuadraticBezierTo(ctrlPt, endPt, isStroked: true, isSmoothJoin: true);
        }
        geo.Freeze();
        dc.DrawGeometry(null, pen, geo);
    }

    private static void DrawTupletBrackets(
        DrawingContext dc,
        TabBar bar,
        TabBarColumnLayout layout,
        int colCount,
        double bracketY,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        var spans = CollectTupletSpans(bar, colCount);
        if (spans.Count == 0) return;

        var bracketPen = Math.Abs(scale - 1.0) < 0.01 ? QuietPen : FreezePen(new Pen(Quiet, 0.95 * scale));
        foreach (var (startCol, endCol, tupletValue) in spans)
        {
            var tFt = CreateText(tupletValue.ToString(CultureInfo.InvariantCulture), 8.2 * scale, TabTitleTypeface, Quiet, pixelsPerDip);
            if (endCol > startCol)
            {
                var x1 = Math.Max(layout.GetLeft(startCol) + 1.0 * scale, layout.GetCenter(startCol) - Math.Min(4.5 * scale, layout.GetWidth(startCol) * 0.28));
                var x2 = Math.Min(layout.GetRight(endCol) - 1.0 * scale, layout.GetCenter(endCol) + Math.Min(4.5 * scale, layout.GetWidth(endCol) * 0.28));
                var midX = (x1 + x2) / 2;
                var tickH = 3.2 * scale;
                dc.DrawLine(bracketPen, new Point(x1, bracketY - tickH), new Point(x1, bracketY));
                dc.DrawLine(bracketPen, new Point(x2, bracketY - tickH), new Point(x2, bracketY));
                var gapHalf = tFt.Width / 2 + 2.5 * scale;
                if (midX - gapHalf > x1 + 2)
                    dc.DrawLine(bracketPen, new Point(x1, bracketY), new Point(midX - gapHalf, bracketY));
                if (x2 > midX + gapHalf + 2)
                    dc.DrawLine(bracketPen, new Point(midX + gapHalf, bracketY), new Point(x2, bracketY));
                dc.DrawText(tFt, new Point(midX - tFt.Width / 2, bracketY - tFt.Height / 2));
            }
            else
            {
                var cx = layout.GetCenter(startCol);
                dc.DrawRectangle(paperBackground, null, new Rect(cx - tFt.Width / 2 - 1, bracketY - tFt.Height / 2, tFt.Width + 2, tFt.Height));
                dc.DrawText(tFt, new Point(cx - tFt.Width / 2, bracketY - tFt.Height / 2));
            }
        }
    }

    private static void DrawOnStaffRest(
        DrawingContext dc,
        TabDuration dur,
        bool dotted,
        double cx,
        double staffTop,
        double stringSpacing,
        Brush paperBackground,
        Pen pen,
        double scale)
    {
        var yString3 = staffTop + 2.0 * stringSpacing; // 3弦 (G)
        var yString4 = staffTop + 3.0 * stringSpacing; // 4弦 (D)
        var midY = staffTop + 2.5 * stringSpacing;     // 正中央（3~4弦间）

        if (dur == TabDuration.Whole)
        {
            // 全休止符：标准悬挂在第 3 弦正下方 ("全挂三线下")
            var w = 9.0 * scale;
            var h = Math.Max(3.4 * scale, stringSpacing * 0.44);
            dc.DrawRectangle(paperBackground, null, new Rect(cx - w / 2 - 1.5 * scale, yString3 + 0.6 * scale, w + 3.0 * scale, h + 1.0 * scale));
            dc.DrawRectangle(Ink, null, new Rect(cx - w / 2, yString3 + 0.3 * scale, w, h));
        }
        else if (dur == TabDuration.Half)
        {
            // 二分休止符：标准坐落在第 4 弦正上方 ("二坐四线上")
            var w = 9.0 * scale;
            var h = Math.Max(3.4 * scale, stringSpacing * 0.44);
            dc.DrawRectangle(paperBackground, null, new Rect(cx - w / 2 - 1.5 * scale, yString4 - h - 1.4 * scale, w + 3.0 * scale, h + 1.0 * scale));
            dc.DrawRectangle(Ink, null, new Rect(cx - w / 2, yString4 - h - 0.3 * scale, w, h));
        }
        else if (dur is TabDuration.Eighth or TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)
        {
            var maskH = (dur == TabDuration.SixtyFourth ? 2.9 : dur == TabDuration.ThirtySecond ? 2.5 : dur == TabDuration.Sixteenth ? 2.1 : 1.7) * stringSpacing;
            dc.DrawRoundedRectangle(paperBackground, null, new Rect(cx - 5.4 * scale, midY - maskH / 2, 10.8 * scale, maskH), 2 * scale, 2 * scale);

            var topY = midY - (dur == TabDuration.SixtyFourth ? 8.0 : dur == TabDuration.ThirtySecond ? 6.4 : 4.8) * scale;
            var botY = midY + (dur == TabDuration.SixtyFourth ? 9.0 : dur == TabDuration.ThirtySecond ? 7.4 : dur == TabDuration.Sixteenth ? 6.2 : 5.0) * scale;
            var slashPen = FreezePen(new Pen(Ink, 1.35 * scale));
            dc.DrawEllipse(Ink, null, new Point(cx - 2.2 * scale, topY + 1.0 * scale), 1.65 * scale, 1.55 * scale);
            dc.DrawLine(slashPen, new Point(cx - 1.8 * scale, topY + 1.4 * scale), new Point(cx + 2.8 * scale, topY - 0.3 * scale));
            dc.DrawLine(slashPen, new Point(cx + 2.8 * scale, topY - 0.3 * scale), new Point(cx - 1.0 * scale, botY));

            if (dur is TabDuration.Sixteenth or TabDuration.ThirtySecond or TabDuration.SixtyFourth)
            {
                dc.DrawEllipse(Ink, null, new Point(cx - 2.8 * scale, topY + 4.4 * scale), 1.55 * scale, 1.45 * scale);
                dc.DrawLine(slashPen, new Point(cx - 2.4 * scale, topY + 4.7 * scale), new Point(cx + 1.6 * scale, topY + 3.2 * scale));
            }
            if (dur is TabDuration.ThirtySecond or TabDuration.SixtyFourth)
            {
                dc.DrawEllipse(Ink, null, new Point(cx - 3.4 * scale, topY + 7.8 * scale), 1.45 * scale, 1.35 * scale);
                dc.DrawLine(slashPen, new Point(cx - 3.0 * scale, topY + 8.1 * scale), new Point(cx + 0.6 * scale, topY + 6.7 * scale));
            }
            if (dur == TabDuration.SixtyFourth)
            {
                dc.DrawEllipse(Ink, null, new Point(cx - 4.0 * scale, topY + 11.2 * scale), 1.45 * scale, 1.35 * scale);
                dc.DrawLine(slashPen, new Point(cx - 3.6 * scale, topY + 11.5 * scale), new Point(cx, topY + 10.1 * scale));
            }
        }
        else
        {
            // 四分休止符：居中跨 2~5 弦的经典闪电折钩记号 + 白底断弦遮罩
            var maskH = 2.1 * stringSpacing;
            dc.DrawRoundedRectangle(paperBackground, null, new Rect(cx - 4.8 * scale, midY - maskH / 2, 9.6 * scale, maskH), 2 * scale, 2 * scale);

            var qPen = FreezePen(new Pen(Ink, 1.55 * scale) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round });
            var geo = new StreamGeometry();
            using (var ctx = geo.Open())
            {
                ctx.BeginFigure(new Point(cx - 1.8 * scale, midY - 6.6 * scale), isFilled: false, isClosed: false);
                ctx.LineTo(new Point(cx + 2.3 * scale, midY - 2.4 * scale), isStroked: true, isSmoothJoin: true);
                ctx.LineTo(new Point(cx - 2.0 * scale, midY + 1.4 * scale), isStroked: true, isSmoothJoin: true);
                ctx.LineTo(new Point(cx + 1.8 * scale, midY + 4.4 * scale), isStroked: true, isSmoothJoin: true);
                ctx.QuadraticBezierTo(new Point(cx - 2.4 * scale, midY + 5.2 * scale), new Point(cx - 0.6 * scale, midY + 7.2 * scale), isStroked: true, isSmoothJoin: true);
            }
            geo.Freeze();
            dc.DrawGeometry(null, qPen, geo);
        }

        if (dotted)
        {
            var dotY = staffTop + 1.5 * stringSpacing; // 2~3弦空白间，绝不被弦线压住
            dc.DrawEllipse(Ink, null, new Point(cx + 6.4 * scale, dotY), 1.55 * scale, 1.55 * scale);
        }
    }

    private static void DrawBarTechniques(
        DrawingContext dc,
        TabBar bar,
        HashSet<int> restCols,
        double barLeft,
        double barRight,
        TabBarColumnLayout layout,
        int colCount,
        double staffTop,
        double stringSpacing,
        Pen linkPen,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        // 1. Lane 2: Bend / Pre-Bend / Bend+Vibrato arrows — cleanly below Accent (Lane 1) and Chords (Lane 0)
        var dashedBendPen = Math.Abs(scale - 1.0) < 0.01 ? DashedRingPen : CreateDashedPen(Green, 1.05 * scale);
        foreach (var note in bar.Notes)
        {
            if (restCols.Contains(note.Column) || note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount || string.IsNullOrWhiteSpace(note.Fret))
                continue;

            var isPreBend = note.Technique is TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease;
            var isRegularBend = note.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
                TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato;
            if (note.BendCurve is { Length: > 0 } curve)
            {
                var center = layout.GetCenter(note.Column);
                var left = Math.Clamp(center - 1 * scale, barLeft + 2 * scale, barRight - 4 * scale);
                var right = Math.Min(barRight - 2 * scale, left + Math.Clamp(layout.GetWidth(note.Column) * 0.85, 10 * scale, 25 * scale));
                var baseline = staffTop - 8 * scale;
                var peak = Math.Max(1, curve.Max(point => Math.Abs(point.Semitones)));
                Point At(TabBendPoint point) => new(left + (right - left) * point.Position,
                    baseline - 10 * scale * point.Semitones / peak);
                for (var point = 1; point < curve.Length; point++)
                    dc.DrawLine(linkPen, At(curve[point - 1]), At(curve[point]));
                if (curve.Length == 1)
                    dc.DrawLine(linkPen, new Point(left, At(curve[0]).Y), new Point(right, At(curve[0]).Y));
                var amount = curve.MaxBy(point => Math.Abs(point.Semitones)).Semitones;
                var label = amount switch { 2 => "Full", 1 => "½", _ => amount.ToString("0.#", CultureInfo.InvariantCulture) + " st" };
                if (curve[0].Semitones > 0)
                    label = "pb " + label;
                var curveLabel = CreateText(label, 7 * scale, TabTitleTypeface, Green, pixelsPerDip);
                dc.DrawText(curveLabel, new Point(Math.Clamp(left, barLeft, Math.Max(barLeft, barRight - curveLabel.Width)), baseline - 19 * scale));
                if (note.Technique == TabNoteTechnique.BendFullVibrato && barRight - right > 8 * scale)
                    DrawVibratoWave(dc, linkPen, right, Math.Min(barRight - 1, right + 12 * scale), At(curve[^1]).Y,
                        step: 2.8 * scale, amp: 1.6 * scale);
                continue;
            }
            if (!isPreBend && !isRegularBend)
                continue;

            var cx = layout.GetCenter(note.Column);
            var colW = layout.GetWidth(note.Column);
            var sy = staffTop + note.StringIndex * stringSpacing;
            var bendDx = Math.Min(10.0 * scale, Math.Max(5.8 * scale, colW * 0.32));
            var tipY = staffTop - 7.5 * scale;
            double tipX;

            if (isPreBend)
            {
                // Pre-Bend: straight vertical upward dashed shaft right next to the note + arrowhead
                tipX = Math.Min(barRight - 4.0 * scale, cx + 6.8 * scale);
                dc.DrawLine(dashedBendPen, new Point(tipX, sy - 1.0 * scale), new Point(tipX, tipY));
            }
            else
            {
                var startPt = new Point(cx + 5.6 * scale, sy);
                tipX = Math.Min(barRight - 3.5 * scale, startPt.X + bendDx);
                var ctrlPt = new Point(tipX, sy);
                DrawQuadCurve(dc, linkPen, startPt, ctrlPt, new Point(tipX, tipY));
            }

            dc.DrawLine(linkPen, new Point(tipX, tipY), new Point(tipX - 2.2 * scale, tipY + 3.2 * scale));
            dc.DrawLine(linkPen, new Point(tipX, tipY), new Point(tipX + 2.2 * scale, tipY + 3.2 * scale));

            var labelText = note.Technique switch
            {
                TabNoteTechnique.BendHalf or TabNoteTechnique.BendHalfRelease => "½",
                TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease => "pb",
                _ => "Full"
            };
            var labelFt = CreateText(labelText, 7.0 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var labelX = Math.Clamp(tipX - labelFt.Width / 2, barLeft + 1, Math.Max(barLeft + 1, barRight - labelFt.Width - 1));
            var labelY = tipY - 9.8 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(labelX - 0.8 * scale, labelY + 0.5 * scale, labelFt.Width + 1.6 * scale, labelFt.Height - 1.0 * scale));
            dc.DrawText(labelFt, new Point(labelX, labelY));

            if (note.Technique == TabNoteTechnique.BendFullVibrato)
            {
                // Draw crisp trailing vibrato wave right from the top of the bend peak
                var vibStart = tipX + 3.5 * scale;
                var vibEnd = Math.Min(barRight - 3.0 * scale, vibStart + Math.Max(14.0 * scale, colW * 0.95));
                if (vibEnd > vibStart + 5.0 * scale)
                    DrawVibratoWave(dc, linkPen, vibStart, vibEnd, tipY - 0.5 * scale, step: 2.8 * scale, amp: 1.6 * scale);
            }
            else if (note.Technique is TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.PreBendRelease)
            {
                var relDx = Math.Min(6.5 * scale, Math.Max(4.2 * scale, bendDx * 0.65));
                var relEndX = Math.Min(barRight - 2.0 * scale, tipX + relDx);
                var relEndY = Math.Min(sy, staffTop + 3.0 * scale);
                DrawQuadCurve(dc, linkPen, new Point(tipX, tipY), new Point(relEndX, tipY), new Point(relEndX, relEndY));
                dc.DrawLine(linkPen, new Point(relEndX, relEndY), new Point(relEndX - 2.0 * scale, relEndY - 3.0 * scale));
                dc.DrawLine(linkPen, new Point(relEndX, relEndY), new Point(relEndX + 2.0 * scale, relEndY - 3.0 * scale));
            }
        }

        // 2. Lane 2: Harmonics (N.H. / A.H. / P.H.)
        var harmonicGroups = bar.Notes
            .Where(n => !restCols.Contains(n.Column) && n.Column >= 0 && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret) &&
                        n.Technique is TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic or TabNoteTechnique.PinchHarmonic)
            .GroupBy(n => n.Column);
        foreach (var group in harmonicGroups)
        {
            var label = group.Any(n => n.Technique == TabNoteTechnique.PinchHarmonic)
                ? "P.H."
                : group.Any(n => n.Technique == TabNoteTechnique.ArtificialHarmonic)
                    ? "A.H."
                    : "N.H.";
            var cx = layout.GetCenter(group.Key);
            var ft = CreateText(label, 7.2 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var lx = Math.Clamp(cx - ft.Width / 2, barLeft + 1, Math.Max(barLeft + 1, barRight - ft.Width - 1));
            var ly = staffTop - 17.5 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(lx - 0.8 * scale, ly + 0.5 * scale, ft.Width + 1.6 * scale, ft.Height - 1.0 * scale));
            dc.DrawText(ft, new Point(lx, ly));
        }

        // 3. Lane 3: Sustain-spanning Vibrato & Wide Vibrato waves (extends naturally across sustained empty beats like Guitar Pro!)
        var occupiedCols = bar.Notes
            .Where(n => !restCols.Contains(n.Column) && n.Column >= 0 && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret))
            .Select(n => n.Column)
            .Concat(restCols)
            .Distinct()
            .OrderBy(c => c)
            .ToList();

        var vibNotes = bar.Notes
            .Where(n => !restCols.Contains(n.Column) && n.Column >= 0 && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret) &&
                        n.Technique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato)
            .GroupBy(n => n.Column)
            .OrderBy(g => g.Key)
            .Select(g => (Col: g.Key, IsWide: g.Any(n => n.Technique == TabNoteTechnique.WideVibrato)))
            .ToList();

        var wideVibPen = FreezePen(new Pen(Green, 1.5 * scale) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
        var vibIdx = 0;
        while (vibIdx < vibNotes.Count)
        {
            var startCol = vibNotes[vibIdx].Col;
            var isWide = vibNotes[vibIdx].IsWide;
            var endCol = startCol;
            while (vibIdx + 1 < vibNotes.Count && vibNotes[vibIdx + 1].Col == endCol + 1 && vibNotes[vibIdx + 1].IsWide == isWide)
            {
                vibIdx++;
                endCol = vibNotes[vibIdx].Col;
            }
            vibIdx++;

            // Extend vibrato wave naturally across trailing sustain columns until next note/rest (max 4 cols so it stays crisp)
            var nextEventCol = occupiedCols.FirstOrDefault(c => c > endCol);
            var sustainEndCol = nextEventCol > endCol ? nextEventCol - 1 : (colCount - 1);
            var visualEndCol = Math.Min(Math.Max(endCol, sustainEndCol), Math.Min(colCount - 1, startCol + 5));

            var x1 = layout.GetCenter(startCol) - Math.Min(layout.GetWidth(startCol) * 0.34, 6.0 * scale);
            var x2 = visualEndCol > endCol
                ? layout.GetPos(visualEndCol, 0.72)
                : layout.GetCenter(endCol) + Math.Min(layout.GetWidth(endCol) * 0.42, 8.5 * scale);
            x2 = Math.Min(barRight - 3.5 * scale, Math.Max(x1 + 10.0 * scale, x2));

            var vibY = staffTop - 8.5 * scale;
            DrawVibratoWave(
                dc,
                isWide ? wideVibPen : linkPen,
                x1,
                x2,
                vibY,
                step: (isWide ? 3.2 : 2.7) * scale,
                amp: (isWide ? 2.4 : 1.55) * scale);
        }

        // 4. Lane 2: Palm Mute (P.M. - - -) & Let Ring (let ring - - -)
        DrawColumnSpanLine(
            dc,
            bar.ColumnMetas.Where(m => m.PalmMute && m.Column >= 0 && m.Column < colCount).Select(m => m.Column),
            "P.M.",
            TabTitleTypeface,
            Quiet,
            Math.Abs(scale - 1.0) < 0.01 ? DashedPmPen : CreateDashedPen(Quiet, 0.95 * scale),
            Math.Abs(scale - 1.0) < 0.01 ? QuietPen : FreezePen(new Pen(Quiet, 0.95 * scale)),
            layout,
            staffTop - 18.0 * scale,
            paperBackground,
            pixelsPerDip,
            scale);

        DrawColumnSpanLine(
            dc,
            bar.ColumnMetas.Where(m => m.LetRing && !m.PalmMute && m.Column >= 0 && m.Column < colCount).Select(m => m.Column),
            "let ring",
            TabItalicTypeface,
            Green,
            Math.Abs(scale - 1.0) < 0.01 ? DashedRingPen : CreateDashedPen(Green, 0.95 * scale),
            Math.Abs(scale - 1.0) < 0.01 ? LinkPen : FreezePen(new Pen(Green, 0.95 * scale)),
            layout,
            staffTop - 18.4 * scale,
            paperBackground,
            pixelsPerDip,
            scale);
    }

    private static void DrawVibratoWave(DrawingContext dc, Pen pen, double x1, double x2, double vibY, double step, double amp)
    {
        if (x2 <= x1 + 2.0) return;
        var vibGeo = new StreamGeometry();
        using (var ctx = vibGeo.Open())
        {
            var x = x1;
            var dir = -1;
            ctx.BeginFigure(new Point(x, vibY), isFilled: false, isClosed: false);
            while (x + step <= x2)
            {
                x += step;
                ctx.LineTo(new Point(x, vibY + dir * amp), isStroked: true, isSmoothJoin: true);
                dir = -dir;
            }
            if (x < x2)
                ctx.LineTo(new Point(x2, vibY), isStroked: true, isSmoothJoin: true);
        }
        vibGeo.Freeze();
        dc.DrawGeometry(null, pen, vibGeo);
    }

    private static void DrawColumnSpanLine(
        DrawingContext dc,
        IEnumerable<int> cols,
        string label,
        Typeface typeface,
        Brush textBrush,
        Pen dashedPen,
        Pen endCapPen,
        TabBarColumnLayout layout,
        double yPos,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        var runs = GroupConsecutiveRuns(cols);
        if (runs.Count == 0) return;

        foreach (var (startCol, endCol) in runs)
        {
            var xStart = layout.GetPos(startCol, 0.15);
            var ft = CreateText(label, 7.4 * scale, typeface, textBrush, pixelsPerDip);
            dc.DrawRectangle(paperBackground, null, new Rect(xStart - 0.8 * scale, yPos + 0.5 * scale, ft.Width + 1.6 * scale, ft.Height - 1.0 * scale));
            dc.DrawText(ft, new Point(xStart, yPos));

            if (endCol > startCol)
            {
                var lineX1 = xStart + ft.Width + 2.5 * scale;
                var lineX2 = layout.GetPos(endCol, 0.85);
                var lineY = yPos + ft.Height * 0.55;
                if (lineX2 > lineX1 + 2)
                {
                    dc.DrawLine(dashedPen, new Point(lineX1, lineY), new Point(lineX2, lineY));
                    dc.DrawLine(endCapPen, new Point(lineX2, lineY), new Point(lineX2, lineY + 3.0 * scale));
                }
            }
        }
    }

    private static List<(int Start, int End)> GroupConsecutiveRuns(IEnumerable<int> columns)
    {
        var runs = new List<(int Start, int End)>();
        var sorted = columns.Distinct().OrderBy(c => c).ToList();
        if (sorted.Count == 0) return runs;

        var start = sorted[0];
        var prev = sorted[0];
        for (var i = 1; i < sorted.Count; i++)
        {
            if (sorted[i] == prev + 1)
            {
                prev = sorted[i];
            }
            else
            {
                runs.Add((start, prev));
                start = sorted[i];
                prev = sorted[i];
            }
        }
        runs.Add((start, prev));
        return runs;
    }

    /// <summary>
    /// Builds playable step events from a TabSection (supporting repeat signs, Volta 1./2. endings, rests, chord marks, and fret notes)
    /// for live audio preview inside TabEditorWindow and ScoreSurface.
    /// </summary>
    public static List<TabPlaybackStep> BuildPlaybackSteps(TabSection section, GuitarTuning tuning, int capo = 0,
        List<int>? barStartSteps = null)
    {
        var steps = new List<TabPlaybackStep>();
        if (section.Bars.Count == 0) return steps;

        tuning = GetSectionTuning(section, tuning);
        var barOrder = ExpandBarPlaybackOrder(section.Bars);
        var isStandardZeroCapo = capo == 0 && string.Equals(tuning.Id, "standard", StringComparison.OrdinalIgnoreCase);

        // Track tied / legato / slide arrivals per-string across steps & carry active chord mark across barlines
        var tiedStrings = new HashSet<int>();
        var legatoArrivalStrings = new HashSet<int>();
        var slideArrivalStrings = new HashSet<int>();
        string? activeChordName = null;

        int? FindNextNoteMidiOnString(int currentOrderPos, int currentCol, int stringIndex)
        {
            var curBar = section.Bars[barOrder[currentOrderPos]];
            var curRestCols = curBar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
            var inCur = curBar.Notes
                .Where(n => !curRestCols.Contains(n.Column) && n.StringIndex == stringIndex && n.Column > currentCol && !string.IsNullOrWhiteSpace(n.Fret))
                .OrderBy(n => n.Column)
                .FirstOrDefault();
            if (inCur is not null && TryParseFretNumber(inCur.Fret) is { } f1)
                return tuning.OpenMidi[5 - stringIndex] + capo + f1;

            if (currentOrderPos + 1 < barOrder.Count)
            {
                var nextBar = section.Bars[barOrder[currentOrderPos + 1]];
                var nextRestCols = nextBar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                var inNext = nextBar.Notes
                    .Where(n => !nextRestCols.Contains(n.Column) && n.StringIndex == stringIndex && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderBy(n => n.Column)
                    .FirstOrDefault();
                if (inNext is not null && TryParseFretNumber(inNext.Fret) is { } f2)
                    return tuning.OpenMidi[5 - stringIndex] + capo + f2;
            }
            return null;
        }

        for (var orderPos = 0; orderPos < barOrder.Count; orderPos++)
        {
            barStartSteps?.Add(steps.Count);
            var barIdx = barOrder[orderPos];
            var bar = section.Bars[barIdx];
            var timeSignature = GetBarTimeSignature(section, barIdx);
            var quarterBeatsPerBar = GetQuarterBeatsPerBar(bar, timeSignature);
            var colCount = Math.Max(1, bar.ColumnCount);
            var durations = ResolveBarDurations(bar, timeSignature);
            var metaByCol = BuildMetaMap(bar);
            var chordByCol = bar.ChordMarks.GroupBy(m => m.Column).ToDictionary(g => g.Key, g => g.Last().Text);

            if (durations.Count == 0)
            {
                if (chordByCol.Count > 0)
                {
                    var lastMark = chordByCol.OrderBy(kv => kv.Key).Last().Value;
                    if (!string.IsNullOrWhiteSpace(lastMark))
                        activeChordName = lastMark;
                }
                steps.Add(new TabPlaybackStep(barIdx, 0, [], false, false, true, false, colCount));
                tiedStrings.Clear();
                legatoArrivalStrings.Clear();
                slideArrivalStrings.Clear();
                continue;
            }

            var activeCols = durations.Keys.OrderBy(k => k).ToList();
            var colsPerQuarterBeat = colCount / quarterBeatsPerBar;

            // Precompute explicit musical quarter-beat durations per active event
            var explicitQuarterBeats = new double?[activeCols.Count];
            var allExplicit = activeCols.Count > 0;
            var sumExplicitQb = 0.0;
            for (var i = 0; i < activeCols.Count; i++)
            {
                var col = activeCols[i];
                var meta = metaByCol.GetValueOrDefault(col);
                if (meta is not null && (meta.Duration != TabDuration.Auto || meta.Dotted || meta.TupletGroup is >= 2 and <= 7))
                {
                    var effDur = meta.Duration != TabDuration.Auto
                        ? meta.Duration
                        : durations.GetValueOrDefault(col, TabDuration.Eighth);
                    var baseQb = effDur switch
                    {
                        TabDuration.Whole => 4.0,
                        TabDuration.Half => 2.0,
                        TabDuration.Quarter => 1.0,
                        TabDuration.Eighth => 0.5,
                        TabDuration.Sixteenth => 0.25,
                        TabDuration.ThirtySecond => 0.125,
                        TabDuration.SixtyFourth => 0.0625,
                        _ => 0.5
                    };
                    if (meta.Dotted)
                        baseQb *= 1.5;
                    if (meta.TupletGroup is >= 2 and <= 7)
                        baseQb *= GetTupletDurationScale(meta.TupletGroup);
                    explicitQuarterBeats[i] = baseQb;
                    sumExplicitQb += baseQb;
                }
                else
                {
                    allExplicit = false;
                }
            }

            // When every event in the bar carries explicit musical durations summing to ~1 full bar
            // (e.g., packed triplet bars like Bar 5 or 8th-triplet Bar 8), use true musical rhythm directly
            // without truncating beat 1-2 to grid spacing or inserting choppy rests inside triplets!
            var useExplicitTimeline = allExplicit
                && activeCols[0] == 0
                && sumExplicitQb >= quarterBeatsPerBar * 0.85
                && sumExplicitQb <= quarterBeatsPerBar * 1.15;
            var explicitScale = useExplicitTimeline
                && (bar.PickupTicks.HasValue || Math.Abs(sumExplicitQb - quarterBeatsPerBar) > 0.03)
                ? quarterBeatsPerBar / sumExplicitQb
                : 1.0;

            // Emit leading rest when bar begins with empty pickup columns (e.g., anacrusis or off-beat entry)
            if (activeCols[0] > 0)
            {
                foreach (var kv in chordByCol.Where(kv => kv.Key < activeCols[0]).OrderBy(kv => kv.Key))
                {
                    if (!string.IsNullOrWhiteSpace(kv.Value))
                        activeChordName = kv.Value;
                }
                steps.Add(new TabPlaybackStep(barIdx, 0, [], false, false, true, false, activeCols[0]));
            }

            for (var i = 0; i < activeCols.Count; i++)
            {
                var col = activeCols[i];
                var nextCol = i + 1 < activeCols.Count ? activeCols[i + 1] : colCount;
                var gridSpanCols = Math.Max(1.0, nextCol - col);
                var meta = metaByCol.GetValueOrDefault(col);

                var stepCols = gridSpanCols;
                var trailingRestCols = 0.0;
                if (useExplicitTimeline && explicitQuarterBeats[i] is { } qb)
                {
                    stepCols = Math.Max(0.15, qb * explicitScale * colsPerQuarterBeat);
                }
                else if (explicitQuarterBeats[i] is { } explicitQb)
                {
                    var explicitCols = Math.Max(0.20, explicitQb * colsPerQuarterBeat);
                    // Never inject a choppy gap between consecutive tuplet notes!
                    var nextIsAdjacentTuplet = meta?.TupletGroup is >= 2 and <= 7
                        && i + 1 < activeCols.Count
                        && activeCols[i + 1] == col + 1
                        && metaByCol.GetValueOrDefault(activeCols[i + 1])?.TupletGroup == meta.TupletGroup;
                    if (nextIsAdjacentTuplet)
                    {
                        stepCols = explicitCols;
                    }
                    else if (explicitCols < gridSpanCols - 0.12)
                    {
                        stepCols = explicitCols;
                        trailingRestCols = gridSpanCols - explicitCols;
                    }
                    else
                    {
                        stepCols = gridSpanCols;
                    }
                }

                if (chordByCol.TryGetValue(col, out var cm) && !string.IsNullOrWhiteSpace(cm))
                    activeChordName = cm;

                if (meta?.IsRest == true)
                {
                    steps.Add(new TabPlaybackStep(barIdx, col, [], false, false, true, false, stepCols));
                    tiedStrings.Clear();
                    legatoArrivalStrings.Clear();
                    slideArrivalStrings.Clear();
                    continue;
                }

                var colNotes = bar.Notes
                    .Where(n => n.Column == col && n.StringIndex is >= 0 and <= 5 && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderByDescending(n => n.StringIndex) // 6E -> 1e low-to-high
                    .ToList();

                var midis = new List<int>();
                var detailedNotes = new List<TabPlaybackNote>();
                List<(int StringIndex, TabBendPoint[] Curve)>? tiedBends = null;
                var newlyTied = new HashSet<int>();
                var newlyLegato = new HashSet<int>();
                var newlySlide = new HashSet<int>();
                var touchedStrings = new HashSet<int>();

                foreach (var n in colNotes)
                {
                    touchedStrings.Add(n.StringIndex);
                    if (n.LinkToNext == TabLinkKind.Tie)
                        newlyTied.Add(n.StringIndex);
                    else if (n.LinkToNext is TabLinkKind.HammerOn or TabLinkKind.PullOff)
                        newlyLegato.Add(n.StringIndex);
                    else if (n.LinkToNext == TabLinkKind.Slide)
                        newlySlide.Add(n.StringIndex);

                    if (tiedStrings.Contains(n.StringIndex))
                    {
                        if (n.BendCurve is { Length: > 0 } curve)
                            (tiedBends ??= []).Add((n.StringIndex, curve));
                        continue;
                    }

                    if (TryParseFretNumber(n.Fret) is { } fretNum)
                    {
                        // Note: TabNote.StringIndex is 0=1e(top) .. 5=6E(bottom), while GuitarTuning.OpenMidi is 0=6E .. 5=1e!
                        var fbStr = 5 - n.StringIndex;
                        var midi = tuning.OpenMidi[fbStr] + capo + fretNum;
                        if (n.Technique == TabNoteTechnique.NaturalHarmonic && fretNum == 12)
                            midi += 12;
                        else if (n.Technique == TabNoteTechnique.PinchHarmonic)
                            midi += 12;

                        int? graceFromMidi = null;
                        var graceLink = TabLinkKind.None;
                        if (!string.IsNullOrWhiteSpace(n.GraceFret) && TryParseFretNumber(n.GraceFret) is { } gf)
                        {
                            graceFromMidi = tuning.OpenMidi[fbStr] + capo + gf;
                            graceLink = n.GraceLink == TabLinkKind.None ? TabLinkKind.Slide : n.GraceLink;
                        }

                        int? slideTargetMidi = n.LinkToNext == TabLinkKind.Slide
                            ? FindNextNoteMidiOnString(orderPos, col, n.StringIndex)
                            : null;

                        midis.Add(midi);
                        detailedNotes.Add(new TabPlaybackNote(
                            Midi: midi,
                            StringIndex: n.StringIndex,
                            Technique: n.Technique,
                            GraceFromMidi: graceFromMidi,
                            GraceLink: graceLink,
                            LinkToNext: n.LinkToNext,
                            SlideTargetMidi: slideTargetMidi,
                            IsLegatoArrival: legatoArrivalStrings.Contains(n.StringIndex),
                            IsSlideArrival: slideArrivalStrings.Contains(n.StringIndex),
                            IsTiedToNext: n.LinkToNext == TabLinkKind.Tie,
                            BendCurve: n.BendCurve));
                    }
                }

                // If pure strum column with no fret digits, strum the active chord mark (or C chord fallback)
                var isStrum = meta?.Strum is TabStrumKind.Down or TabStrumKind.Up or TabStrumKind.Arpeggio;
                var isSlap = meta?.Strum is TabStrumKind.Mute or TabStrumKind.Slap ||
                             (colNotes.Count > 0 && midis.Count == 0 && colNotes.All(n => n.Fret.Equals("x", StringComparison.OrdinalIgnoreCase)));

                if (midis.Count == 0 && isStrum && !isSlap)
                {
                    var chordSym = ExtractBaseChordSymbol(activeChordName) ?? "C";
                    var shape = isStandardZeroCapo
                        ? ChordCatalog.ByName(chordSym)
                        : (ChordVoicingEngine.DeriveCandidatesForTuning(chordSym, tuning, capo, 1).FirstOrDefault() ?? ChordCatalog.ByName(chordSym));
                    if (shape is not null)
                    {
                        for (var fbStr = 0; fbStr < Math.Min(6, shape.Frets.Length); fbStr++)
                        {
                            if (shape.Frets[fbStr] is { } fVal && fVal >= 0)
                            {
                                var midi = tuning.OpenMidi[fbStr] + capo + fVal;
                                midis.Add(midi);
                                detailedNotes.Add(new TabPlaybackNote(midi, 5 - fbStr));
                            }
                        }
                    }
                }

                if (meta?.Strum == TabStrumKind.Up && midis.Count > 1)
                {
                    midis.Reverse();
                    detailedNotes.Reverse();
                }

                var leadTech = TabNoteTechnique.None;
                foreach (var n in colNotes)
                {
                    if (n.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
                        TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or
                        TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or
                        TabNoteTechnique.PreBendRelease or TabNoteTechnique.Vibrato or
                        TabNoteTechnique.WideVibrato or TabNoteTechnique.SlideIn or TabNoteTechnique.SlideOut)
                    {
                        leadTech = n.Technique;
                        break;
                    }
                }

                steps.Add(new TabPlaybackStep(
                    barIdx,
                    col,
                    midis,
                    IsStrum: isStrum || midis.Count >= 3,
                    IsSlap: isSlap,
                    IsRest: false,
                    IsAccent: meta?.Accent == true,
                    StepColumns: stepCols,
                    LeadTechnique: leadTech,
                    IsPalmMute: meta?.PalmMute == true,
                    IsLetRing: meta?.LetRing == true,
                    DetailedNotes: detailedNotes) { TiedBends = tiedBends });

                if (trailingRestCols > 0.12)
                    steps.Add(new TabPlaybackStep(barIdx, col, [], false, false, true, false, trailingRestCols));

                // Update per-string articulation state so notes on other strings never prematurely cancel an active bass tie/slide
                foreach (var s in touchedStrings)
                {
                    tiedStrings.Remove(s);
                    legatoArrivalStrings.Remove(s);
                    slideArrivalStrings.Remove(s);
                }
                foreach (var s in newlyTied)
                    tiedStrings.Add(s);
                foreach (var s in newlyLegato)
                    legatoArrivalStrings.Add(s);
                foreach (var s in newlySlide)
                    slideArrivalStrings.Add(s);
                if (isStrum || isSlap)
                {
                    tiedStrings.Clear();
                    legatoArrivalStrings.Clear();
                    slideArrivalStrings.Clear();
                }
            }
        }

        return steps;
    }

    private static List<int> ExpandBarPlaybackOrder(List<TabBar> bars)
    {
        var order = new List<int>();
        var repeatStartIdx = 0;
        var currentPass = 1;
        var idx = 0;

        // A state may only occur once. This stops malformed repeat cycles without truncating long scores.
        var visited = new HashSet<(int Bar, int RepeatStart, int Pass)>();
        while (idx < bars.Count && visited.Add((idx, repeatStartIdx, currentPass)))
        {
            var bar = bars[idx];
            if (bar.RepeatStart && currentPass == 1)
                repeatStartIdx = idx;

            // Skip Volta ending if it doesn't match currentPass (e.g., skip 1st ending on pass 2)
            if (bar.AlternateEnding > 0 && bar.AlternateEnding != currentPass)
            {
                idx++;
                continue;
            }

            order.Add(idx);

            if (bar.RepeatEnd)
            {
                var targetPasses = Math.Clamp(bar.RepeatCount, 2, 16);
                if (currentPass < targetPasses)
                {
                    currentPass++;
                    idx = repeatStartIdx;
                    continue;
                }
                currentPass = 1;
                repeatStartIdx = idx + 1;
            }
            else if (bar.AlternateEnding > 0 && currentPass > 1)
            {
                // Leaving a final Volta ending (e.g., 2nd ending without RepeatEnd): reset pass counter for any later repeat section
                var nextBar = idx + 1 < bars.Count ? bars[idx + 1] : null;
                if (nextBar is null || nextBar.AlternateEnding != bar.AlternateEnding)
                {
                    currentPass = 1;
                    repeatStartIdx = idx + 1;
                }
            }

            idx++;
        }

        return order;
    }

    private static int? TryParseFretNumber(string? fret)
    {
        if (string.IsNullOrWhiteSpace(fret)) return null;
        var i = 0;
        while (i < fret.Length && char.IsDigit(fret[i])) i++;
        return i > 0 && int.TryParse(fret[..i], NumberStyles.Integer, CultureInfo.InvariantCulture, out var val) ? val : null;
    }

    internal static string? ExtractBaseChordSymbol(string? markText)
    {
        if (string.IsNullOrWhiteSpace(markText)) return null;
        var trimmed = markText.Trim();
        var parenIdx = trimmed.IndexOfAny(['(', '（', ' ']);
        var head = parenIdx > 0 ? trimmed[..parenIdx].Trim() : trimmed;
        return string.IsNullOrWhiteSpace(head) ? null : head;
    }

    /// <summary>
    /// Moves a single numeric TAB note to an adjacent string (deltaStringIndex = -1 toward 1st/high e string, +1 toward 6th/low E string)
    /// while preserving its exact MIDI pitch and avoiding collisions on the same beat column.
    /// </summary>
    public static bool TryShiftNoteSameMidiString(
        TabBar bar,
        TabNote note,
        int deltaStringIndex,
        GuitarTuning? tuning = null)
    {
        if (bar is null || note is null || deltaStringIndex == 0)
            return false;

        if (!int.TryParse((note.Fret ?? "").Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var curFret) || curFret < 0)
            return false;

        var targetStr = note.StringIndex + deltaStringIndex;
        if (targetStr is < 0 or > 5)
            return false;

        var t = tuning ?? MusicTheoryCatalog.Tunings[0];
        var curMidi = t.OpenMidi[5 - note.StringIndex] + curFret;
        var targetFret = curMidi - t.OpenMidi[5 - targetStr];
        if (targetFret is < 0 or > 24)
            return false;

        if (bar.Notes.Any(n => !ReferenceEquals(n, note) && n.Column == note.Column && n.StringIndex == targetStr))
            return false;

        if (!string.IsNullOrWhiteSpace(note.GraceFret) &&
            int.TryParse(note.GraceFret.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var curGrace))
        {
            var graceMidi = t.OpenMidi[5 - note.StringIndex] + curGrace;
            var targetGrace = graceMidi - t.OpenMidi[5 - targetStr];
            note.GraceFret = targetGrace is >= 0 and <= 24
                ? targetGrace.ToString(CultureInfo.InvariantCulture)
                : "";
            if (string.IsNullOrEmpty(note.GraceFret))
                note.GraceLink = TabLinkKind.None;
        }

        note.StringIndex = targetStr;
        note.Fret = targetFret.ToString(CultureInfo.InvariantCulture);
        return true;
    }

    private static void DrawEmptyRow(DrawingContext dc, double left, double y, double availableWidth, double pixelsPerDip)
    {
        var staffTop = y + ChordRowHeight;
        var staffBottom = staffTop + StaffHeight;
        for (var s = 0; s < 6; s++)
        {
            var sy = staffTop + s * StringSpacing;
            dc.DrawLine(StringPen, new Point(left, sy), new Point(left + availableWidth, sy));
        }
        DrawClef(dc, left, staffTop, pixelsPerDip);
        dc.DrawLine(BarlinePen, new Point(left + ClefWidth, staffTop), new Point(left + ClefWidth, staffBottom));
        dc.DrawLine(BarlinePen, new Point(left + availableWidth, staffTop), new Point(left + availableWidth, staffBottom));
        var hint = CreateText("空白六线谱小节（点击可编辑）", 10.5, MetaTypeface, Quiet, pixelsPerDip);
        dc.DrawText(hint, new Point(left + ClefWidth + 14, staffTop + (StaffHeight - hint.Height) / 2));
    }

    private static void DrawClef(DrawingContext dc, double left, double staffTop, double pixelsPerDip)
    {
        var letters = new[] { "T", "A", "B" };
        for (var i = 0; i < letters.Length; i++)
        {
            var ft = CreateText(letters[i], 10.5, ClefTypeface, Quiet, pixelsPerDip);
            var cy = staffTop + (i + 0.5) * (StaffHeight / 3.0);
            dc.DrawText(ft, new Point(left + (ClefWidth - ft.Width) / 2 - 2, cy - ft.Height / 2));
        }
    }

    private static FormattedText CreateText(string text, double size, Typeface typeface, Brush brush, double pixelsPerDip) =>
        new(text ?? string.Empty, CultureInfo.GetCultureInfo("zh-CN"), FlowDirection.LeftToRight, typeface, size, brush, pixelsPerDip);
}
