using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace Xianpu.Desktop;

public sealed record TabPlayheadState(
    int ActiveBarIndex = -1,
    int ActiveColumn = -1,
    int LoopStartBar = -1,
    int LoopEndBar = -1);

public sealed record TabPlaybackStep(
    int BarIndex,
    int Column,
    List<int> MidiNotes,
    bool IsStrum,
    bool IsSlap,
    bool IsRest,
    bool IsAccent,
    double StepColumns);

public static class TabPainter
{
    public const double ClefWidth = 32;
    public const double TimeSigExtraWidth = 18;
    public const double HeaderHeight = 26;
    public const double ChordRowHeight = 30;
    public const double StringSpacing = 9.5;
    public const double StaffHeight = StringSpacing * 5; // 47.5
    public const double RhythmRowHeight = 24;
    public const double RowBottomGap = 12;
    public const double SectionBottomGap = 10;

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
    private static readonly Brush LoopBarFill = Freeze(new SolidColorBrush(Color.FromArgb(20, 37, 99, 235)));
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

    public static int ComputeBarsPerRow(double availableWidth, int totalBars)
    {
        var maxFit = Math.Clamp((int)Math.Floor((availableWidth - ClefWidth - TimeSigExtraWidth) / 215.0), 1, 4);
        return totalBars > 0 ? Math.Min(maxFit, totalBars) : maxFit;
    }

    public static double MeasureSectionHeight(TabSection section, double availableWidth)
    {
        var rhythmHeight = section.ShowRhythmStems ? RhythmRowHeight : 8.0;
        var bars = section.Bars;
        if (bars.Count == 0)
            return HeaderHeight + ChordRowHeight + StaffHeight + rhythmHeight + RowBottomGap + SectionBottomGap;

        var barsPerRow = ComputeBarsPerRow(availableWidth, bars.Count);
        var rowCount = (int)Math.Ceiling(bars.Count / (double)barsPerRow);
        var rowHeight = ChordRowHeight + StaffHeight + rhythmHeight + RowBottomGap;
        return HeaderHeight + rowCount * rowHeight + SectionBottomGap;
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
        List<(int BarIndex, Rect Bounds)>? outBarBounds = null)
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
        if (!string.IsNullOrWhiteSpace(section.TimeSignature))
            metaParts.Add(section.TimeSignature);
        if (bars.Count > 0)
            metaParts.Add($"{bars.Count} 小节");
        var metaText = CreateText(string.Join(" · ", metaParts), 10.5, MetaTypeface, Quiet, pixelsPerDip);
        dc.DrawText(metaText, new Point(badgeRect.Right + 8, badgeRect.Top + (badgeRect.Height - metaText.Height) / 2));

        var y = top + HeaderHeight;
        if (bars.Count == 0)
        {
            DrawEmptyRow(dc, left, y, availableWidth, pixelsPerDip);
            return;
        }

        var barsPerRow = ComputeBarsPerRow(availableWidth, bars.Count);
        var hasTimeSig = TryParseTimeSignature(section.TimeSignature, out var tsTop, out var tsBot);

        for (var rowStart = 0; rowStart < bars.Count; rowStart += barsPerRow)
        {
            var rowCount = Math.Min(barsPerRow, bars.Count - rowStart);
            var rowPrefixWidth = rowStart == 0 && hasTimeSig ? ClefWidth + TimeSigExtraWidth : ClefWidth;
            var standardBarWidth = (availableWidth - rowPrefixWidth) / barsPerRow;
            var staffTop = y + ChordRowHeight;
            var staffBottom = staffTop + StaffHeight;
            var rowEndX = left + rowPrefixWidth + rowCount * standardBarWidth;

            // 6 horizontal string lines (1弦 top .. 6弦 bottom)
            for (var s = 0; s < 6; s++)
            {
                var sy = staffTop + s * StringSpacing;
                dc.DrawLine(StringPen, new Point(left, sy), new Point(rowEndX, sy));
            }

            // TAB vertical clef letters + first-row stacked Time Signature (e.g. 4/4)
            DrawClef(dc, left, staffTop, pixelsPerDip);
            if (rowStart == 0 && hasTimeSig)
                DrawTimeSignature(dc, tsTop, tsBot, left + ClefWidth - 1, staffTop, StringSpacing, paperBackground, pixelsPerDip, scale: 1.0);

            // Opening barline of row
            dc.DrawLine(BarlinePen, new Point(left + rowPrefixWidth, staffTop), new Point(left + rowPrefixWidth, staffBottom));

            for (var i = 0; i < rowCount; i++)
            {
                var barIndex = rowStart + i;
                var bar = bars[barIndex];
                var barLeft = left + rowPrefixWidth + i * standardBarWidth;
                var barRight = barLeft + standardBarWidth;
                var colCount = Math.Max(1, bar.ColumnCount);
                var colWidth = standardBarWidth / colCount;

                outBarBounds?.Add((barIndex, new Rect(barLeft, y, standardBarWidth, ChordRowHeight + StaffHeight + rhythmHeight)));

                // Optional A-B loop bar highlight
                if (playhead is not null && playhead.LoopStartBar >= 0 &&
                    barIndex >= playhead.LoopStartBar && barIndex <= Math.Max(playhead.LoopStartBar, playhead.LoopEndBar))
                {
                    var loopRect = new Rect(barLeft + 1, staffTop - 5, standardBarWidth - 2, StaffHeight + 10);
                    dc.DrawRoundedRectangle(LoopBarFill, LoopBarPen, loopRect, 4, 4);
                }

                // Optional active playhead column highlight
                if (playhead is not null && playhead.ActiveBarIndex == barIndex &&
                    playhead.ActiveColumn >= 0 && playhead.ActiveColumn < colCount)
                {
                    var isAccentedCol = bar.ColumnMetas.Any(m => m.Column == playhead.ActiveColumn && m.Accent);
                    var phX = barLeft + playhead.ActiveColumn * colWidth;
                    var phRect = new Rect(phX + 1, staffTop - 6, Math.Max(6, colWidth - 2), StaffHeight + 12);
                    dc.DrawRoundedRectangle(isAccentedCol ? PlayheadAccentFill : PlayheadColFill, null, phRect, 4, 4);
                }

                // Subtle beat ticks when rhythm stems are disabled
                if (!section.ShowRhythmStems)
                {
                    for (var c = 0; c < colCount; c++)
                    {
                        var cx = barLeft + (c + 0.5) * colWidth;
                        var isMajorBeat = colCount % 2 == 0 && c % 2 == 0;
                        var tickLen = isMajorBeat ? 5.0 : 3.0;
                        dc.DrawLine(TickPen, new Point(cx, staffBottom + 2), new Point(cx, staffBottom + 2 + tickLen));
                    }
                }

                // Literal chord annotations above staff (shifted slightly up if bar has Volta ending bracket)
                var chordY = bar.AlternateEnding > 0 ? y - 2 : y + 4;
                foreach (var mark in bar.ChordMarks)
                {
                    if (mark.Column < 0 || mark.Column >= colCount || string.IsNullOrWhiteSpace(mark.Text))
                        continue;
                    var cx = barLeft + (mark.Column + 0.5) * colWidth;
                    var ft = CreateText(mark.Text, 11.5, TabTitleTypeface, Green, pixelsPerDip);
                    var markX = Math.Clamp(cx - ft.Width / 2, barLeft + 2, Math.Max(barLeft + 2, barRight - ft.Width - 2));
                    dc.DrawText(ft, new Point(markX, chordY));
                }

                // Strum arrows, percussive slap, and arpeggio waves
                DrawBarPreNotes(dc, bar, barLeft, barRight, staffTop, StringSpacing, scale: 1.0);

                // Fret numbers (and grace notes) on non-rest columns
                var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                foreach (var note in bar.Notes)
                {
                    if (restCols.Contains(note.Column)) continue;
                    if (note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount || string.IsNullOrWhiteSpace(note.Fret))
                        continue;

                    var cx = barLeft + (note.Column + 0.5) * colWidth;
                    var sy = staffTop + note.StringIndex * StringSpacing;
                    DrawNoteCell(dc, note, cx, sy, 10.5, FretTypeface, Ink, paperBackground, pixelsPerDip, scale: 1.0);
                }

                var prevBar = barIndex > 0 ? bars[barIndex - 1] : null;
                var nextBar = barIndex + 1 < bars.Count ? bars[barIndex + 1] : null;
                var prevSameRow = i > 0;
                var nextSameRow = i + 1 < rowCount;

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
                    timeSignature: section.TimeSignature);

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
            }

            y += ChordRowHeight + StaffHeight + rhythmHeight + RowBottomGap;
        }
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

    private static double GetQuarterBeatsPerBar(string? timeSignature)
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
        var quarterBeatsPerBar = GetQuarterBeatsPerBar(timeSignature);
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
            else if (quarterBeats <= 0.34 && colCount >= 12)
                inferred = TabDuration.Sixteenth;
            else
                inferred = TabDuration.Eighth;

            result[col] = inferred;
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
        double scale = 1.0)
    {
        var displayFret = note.Technique switch
        {
            TabNoteTechnique.GhostNote => $"({note.Fret})",
            TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic => $"<{note.Fret}>",
            _ => note.Fret
        };
        var ft = CreateText(displayFret, fretFontSize, fretTypeface, inkBrush, pixelsPerDip);
        var mainLeft = cx - ft.Width / 2;
        var mainRight = mainLeft + ft.Width;
        var mainMask = new Rect(mainLeft - 2.5 * scale, sy - ft.Height / 2 + 0.5 * scale, ft.Width + 5.0 * scale, ft.Height - 1.0 * scale);
        dc.DrawRectangle(paperBackground, null, mainMask);
        dc.DrawText(ft, new Point(mainLeft, sy - ft.Height / 2));

        var linkPen = Math.Abs(scale - 1.0) < 0.01 ? LinkPen : FreezePen(new Pen(Green, 1.15 * scale));
        if (note.Technique == TabNoteTechnique.SlideIn && string.IsNullOrWhiteSpace(note.GraceFret))
            dc.DrawLine(linkPen, new Point(mainLeft - 8.5 * scale, sy + 3.2 * scale), new Point(mainLeft - 1.5 * scale, sy - 2.2 * scale));

        if (note.Technique == TabNoteTechnique.SlideOut)
            dc.DrawLine(linkPen, new Point(mainRight + 1.5 * scale, sy - 2.2 * scale), new Point(mainRight + 8.5 * scale, sy + 3.2 * scale));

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
        double scale = 1.0)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        var colWidth = (barRight - barLeft) / colCount;
        var strumPen = Math.Abs(scale - 1.0) < 0.01 ? StrumPen : FreezePen(new Pen(Ink, 1.25 * scale));

        foreach (var meta in bar.ColumnMetas)
        {
            if (meta.IsRest || meta.Column < 0 || meta.Column >= colCount || meta.Strum == TabStrumKind.None)
                continue;

            var cx = barLeft + (meta.Column + 0.5) * colWidth;
            var colStrings = bar.Notes
                .Where(n => n.Column == meta.Column && !string.IsNullOrWhiteSpace(n.Fret) && n.StringIndex is >= 0 and <= 5)
                .Select(n => n.StringIndex)
                .ToList();

            var hasFretDigits = colStrings.Count > 0;
            // Offset arrow slightly left of fret numbers so fret masks never cover the strum shaft!
            var arrowX = hasFretDigits
                ? Math.Max(barLeft + 4.5 * scale, cx - Math.Min(8.2 * scale, colWidth * 0.30))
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
        string? timeSignature = null)
    {
        var colCount = Math.Max(1, bar.ColumnCount);
        var colWidth = (barRight - barLeft) / colCount;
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
                dc.DrawText(repFt, new Point(barRight - repFt.Width - 2 * scale, staffTop - 13.5 * scale));
            }
        }

        if (bar.AlternateEnding > 0)
        {
            var vy = staffTop - 19.0 * scale;
            var vh = 7.5 * scale;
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
                dc.DrawText(vFt, new Point(barLeft + 4.5 * scale, vy + 1.0 * scale));
            }
        }

        // 2. ON-STAFF RESTS (Always visible on the strings even when rhythm stems are turned off!)
        foreach (var (col, dur) in durations)
        {
            if (metaByCol.TryGetValue(col, out var meta) && meta.IsRest)
            {
                var cx = barLeft + (col + 0.5) * colWidth;
                DrawOnStaffRest(dc, dur, meta.Dotted, cx, staffTop, stringSpacing, paperBackground, stemPen, scale);
            }
        }

        // 3. Accent marks (>) above staff
        foreach (var meta in bar.ColumnMetas)
        {
            if (meta.Column < 0 || meta.Column >= colCount || !meta.Accent) continue;
            var mcx = barLeft + (meta.Column + 0.5) * colWidth;
            var ay = staffTop - 8.5 * scale;
            dc.DrawLine(accentPen, new Point(mcx - 4.0 * scale, ay - 2.5 * scale), new Point(mcx + 4.0 * scale, ay));
            dc.DrawLine(accentPen, new Point(mcx - 4.0 * scale, ay + 2.5 * scale), new Point(mcx + 4.0 * scale, ay));
        }

        // 4. Note-to-note links (H / P / S / Tie), including cross-bar & row-wrap continuation!
        var tiedTargetCols = new HashSet<(int Col, int Str)>();
        foreach (var note in bar.Notes)
        {
            if (restCols.Contains(note.Column) || note.LinkToNext == TabLinkKind.None ||
                note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount)
                continue;

            var x1 = barLeft + (note.Column + 0.5) * colWidth;
            var sy = staffTop + note.StringIndex * stringSpacing;

            var nextNote = bar.Notes
                .Where(n => !restCols.Contains(n.Column) && n.StringIndex == note.StringIndex && n.Column > note.Column && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret))
                .OrderBy(n => n.Column)
                .FirstOrDefault();

            if (nextNote is not null)
            {
                var x2 = barLeft + (nextNote.Column + 0.5) * colWidth;
                if (note.LinkToNext == TabLinkKind.Tie)
                    tiedTargetCols.Add((nextNote.Column, nextNote.StringIndex));
                DrawNoteLinkBetween(dc, note.LinkToNext, note.Fret, nextNote.Fret, x1, x2, sy, linkPen, paperBackground, pixelsPerDip, scale);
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
                        var nextColCount = Math.Max(1, nextBar.ColumnCount);
                        var nextColWidth = (barRight - barLeft) / nextColCount;
                        var x2 = barRight + (targetInNext.Column + 0.5) * nextColWidth;
                        DrawNoteLinkBetween(dc, note.LinkToNext, note.Fret, targetInNext.Fret, x1, x2, sy, linkPen, paperBackground, pixelsPerDip, scale);
                    }
                    else
                    {
                        // Outgoing half-arc to row right edge
                        var startPt = new Point(x1 + 5.0 * scale, sy - 3.2 * scale);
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
                    var x2 = barLeft + (firstHere.Column + 0.5) * colWidth - 5.0 * scale;
                    var startPt = new Point(barLeft - 3.0 * scale, sy - 5.5 * scale);
                    var endPt = new Point(x2, sy - 3.2 * scale);
                    var ctrlPt = new Point((startPt.X + endPt.X) / 2, sy - 8.5 * scale);
                    DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);
                }
            }
        }

        // 5. Note & column expression techniques (Bend, Harmonic labels, Vibrato, Palm Mute, Let Ring)
        DrawBarTechniques(dc, bar, restCols, barLeft, barRight, colCount, colWidth, staffTop, stringSpacing, linkPen, paperBackground, pixelsPerDip, scale);

        // 6. Tuplet brackets (└─ 3 ─┘) & Rhythm stems/beams/dots
        var stemTop = staffBottom + 3.0 * scale;
        var stemBottom = staffBottom + 15.0 * scale;
        var halfStemTop = staffBottom + 8.8 * scale;

        if (showRhythmStems && durations.Count > 0)
        {
            var beatCols = ResolveBeatColumns(colCount, timeSignature);
            var tripletGroupByCol = BuildTripletGroupMap(bar, colCount);

            foreach (var (col, dur) in durations.OrderBy(kv => kv.Key))
            {
                var meta = metaByCol.GetValueOrDefault(col);
                if (meta?.IsRest == true)
                    continue; // Rests are already drawn cleanly on the staff!

                var cx = barLeft + (col + 0.5) * colWidth;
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
                else if (dur is TabDuration.Quarter or TabDuration.Eighth or TabDuration.Sixteenth)
                {
                    dc.DrawLine(curStemPen, new Point(cx, stemTop), new Point(cx, stemBottom));
                }

                if (meta?.Dotted == true)
                    dc.DrawEllipse(Ink, null, new Point(cx + 4.4 * scale, stemBottom - 3.2 * scale), 1.35 * scale, 1.35 * scale);
            }

            // Beam consecutive Eighth / Sixteenth non-rest columns within each beat group (or tuplet group)
            var orderedSub = durations
                .Where(kv => metaByCol.GetValueOrDefault(kv.Key)?.IsRest != true && kv.Value is TabDuration.Eighth or TabDuration.Sixteenth)
                .OrderBy(kv => kv.Key)
                .ToList();

            var run = new List<(int Col, TabDuration Dur)>();
            void FlushRun()
            {
                if (run.Count == 0) return;
                if (run.Count == 1)
                {
                    var cx = barLeft + (run[0].Col + 0.5) * colWidth;
                    dc.DrawLine(subBeamPen, new Point(cx, stemBottom), new Point(cx + 5.2 * scale, stemBottom - 3.6 * scale));
                    if (run[0].Dur == TabDuration.Sixteenth)
                        dc.DrawLine(subBeamPen, new Point(cx, stemBottom - 3.2 * scale), new Point(cx + 5.2 * scale, stemBottom - 6.8 * scale));
                }
                else
                {
                    var xStart = barLeft + (run[0].Col + 0.5) * colWidth;
                    var xEnd = barLeft + (run[^1].Col + 0.5) * colWidth;
                    dc.DrawLine(beamPen, new Point(xStart, stemBottom), new Point(xEnd, stemBottom));

                    var subY = stemBottom - 3.4 * scale;
                    var idx = 0;
                    while (idx < run.Count)
                    {
                        if (run[idx].Dur != TabDuration.Sixteenth)
                        {
                            idx++;
                            continue;
                        }
                        var endIdx = idx;
                        while (endIdx + 1 < run.Count && run[endIdx + 1].Dur == TabDuration.Sixteenth)
                            endIdx++;

                        var sx1 = barLeft + (run[idx].Col + 0.5) * colWidth;
                        if (endIdx > idx)
                        {
                            var sx2 = barLeft + (run[endIdx].Col + 0.5) * colWidth;
                            dc.DrawLine(subBeamPen, new Point(sx1, subY), new Point(sx2, subY));
                        }
                        else
                        {
                            var hookDir = idx == 0 ? 1 : -1;
                            dc.DrawLine(subBeamPen, new Point(sx1, subY), new Point(sx1 + hookDir * Math.Min(6.5 * scale, colWidth * 0.45), subY));
                        }
                        idx = endIdx + 1;
                    }
                }
                run.Clear();
            }

            var prevGroupKey = -1;
            var prevCol = -99;
            foreach (var item in orderedSub)
            {
                var groupKey = tripletGroupByCol.TryGetValue(item.Key, out var tGrp)
                    ? 1000 + tGrp
                    : (item.Key / beatCols);
                // Break beam if beat group changes OR if a rest/quarter note intervened between columns
                var hasInterveningBreak = durations.Keys.Any(k => k > prevCol && k < item.Key &&
                    (metaByCol.GetValueOrDefault(k)?.IsRest == true || durations[k] is not (TabDuration.Eighth or TabDuration.Sixteenth)));
                if (run.Count > 0 && (groupKey != prevGroupKey || hasInterveningBreak))
                    FlushRun();
                run.Add((item.Key, item.Value));
                prevGroupKey = groupKey;
                prevCol = item.Key;
            }
            FlushRun();
        }

        // Draw Tuplet Brackets (└─ 3 ─┘) cleanly below stems (or right below staff if stems hidden)
        DrawTupletBrackets(dc, bar, barLeft, colCount, colWidth, showRhythmStems ? stemBottom + 5.5 * scale : staffBottom + 5.5 * scale, paperBackground, pixelsPerDip, scale);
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
        return colCount == 16 ? 4 : (colCount is 6 or 12 ? 3 : 2);
    }

    private static Dictionary<int, int> BuildTripletGroupMap(TabBar bar, int colCount)
    {
        var map = new Dictionary<int, int>();
        var tupletCols = bar.ColumnMetas
            .Where(m => m.TupletGroup == 3 && m.Column >= 0 && m.Column < colCount)
            .Select(m => m.Column)
            .Distinct()
            .OrderBy(c => c)
            .ToList();
        var groupId = 0;
        var idx = 0;
        while (idx < tupletCols.Count)
        {
            var endCol = tupletCols[idx];
            map[endCol] = groupId;
            var count = 1;
            while (idx + 1 < tupletCols.Count && tupletCols[idx + 1] == endCol + 1 && count < 3)
            {
                idx++;
                endCol = tupletCols[idx];
                map[endCol] = groupId;
                count++;
            }
            idx++;
            groupId++;
        }
        return map;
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
        double scale)
    {
        if (x2 <= x1 + 8.0 * scale) return;

        if (kind == TabLinkKind.Slide)
        {
            var p1 = TryParseFretNumber(fret1);
            var p2 = TryParseFretNumber(fret2);
            var up = p1 is not null && p2 is not null ? p2.Value >= p1.Value : true;
            var dy = (up ? 2.5 : -2.5) * scale;
            dc.DrawLine(linkPen, new Point(x1 + 5.5 * scale, sy + dy), new Point(x2 - 5.5 * scale, sy - dy));
            var sFt = CreateText("S", 7.8 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var midX = (x1 + x2) / 2;
            dc.DrawRectangle(paperBackground, null, new Rect(midX - sFt.Width / 2 - 1, sy - 9.5 * scale, sFt.Width + 2, sFt.Height - 1));
            dc.DrawText(sFt, new Point(midX - sFt.Width / 2, sy - 10 * scale));
        }
        else
        {
            var span = Math.Max(10.0, x2 - x1 - 10 * scale);
            var arcLift = Math.Min(8.8 * scale, Math.Max(4.8 * scale, span * 0.17));
            var startPt = new Point(x1 + 5.0 * scale, sy - 3.2 * scale);
            var endPt = new Point(x2 - 5.0 * scale, sy - 3.2 * scale);
            var ctrlPt = new Point((startPt.X + endPt.X) / 2, startPt.Y - arcLift);
            DrawQuadCurve(dc, linkPen, startPt, ctrlPt, endPt);

            if (kind is TabLinkKind.HammerOn or TabLinkKind.PullOff)
            {
                var label = kind == TabLinkKind.HammerOn ? "H" : "P";
                var ft = CreateText(label, 7.8 * scale, TabTitleTypeface, Green, pixelsPerDip);
                var labelX = (startPt.X + endPt.X) / 2 - ft.Width / 2;
                var labelY = startPt.Y - arcLift * 0.6 - ft.Height + 1.5 * scale;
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
        double barLeft,
        int colCount,
        double colWidth,
        double bracketY,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        var tupletCols = bar.ColumnMetas
            .Where(m => m.TupletGroup == 3 && m.Column >= 0 && m.Column < colCount)
            .Select(m => m.Column)
            .OrderBy(c => c)
            .ToList();
        if (tupletCols.Count == 0) return;

        var bracketPen = Math.Abs(scale - 1.0) < 0.01 ? QuietPen : FreezePen(new Pen(Quiet, 0.95 * scale));
        var idx = 0;
        while (idx < tupletCols.Count)
        {
            var startCol = tupletCols[idx];
            var endCol = startCol;
            var count = 1;
            while (idx + 1 < tupletCols.Count && tupletCols[idx + 1] == endCol + 1 && count < 3)
            {
                idx++;
                endCol = tupletCols[idx];
                count++;
            }
            idx++;

            var tFt = CreateText("3", 8.2 * scale, TabTitleTypeface, Quiet, pixelsPerDip);
            if (endCol > startCol)
            {
                var x1 = barLeft + (startCol + 0.25) * colWidth;
                var x2 = barLeft + (endCol + 0.75) * colWidth;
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
                var cx = barLeft + (startCol + 0.5) * colWidth;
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
        else if (dur is TabDuration.Eighth or TabDuration.Sixteenth)
        {
            var maskH = (dur == TabDuration.Sixteenth ? 2.1 : 1.7) * stringSpacing;
            dc.DrawRoundedRectangle(paperBackground, null, new Rect(cx - 5.2 * scale, midY - maskH / 2, 10.4 * scale, maskH), 2 * scale, 2 * scale);

            var topY = midY - 4.8 * scale;
            var botY = midY + (dur == TabDuration.Sixteenth ? 6.2 : 5.0) * scale;
            var slashPen = FreezePen(new Pen(Ink, 1.35 * scale));
            dc.DrawEllipse(Ink, null, new Point(cx - 2.2 * scale, topY + 1.0 * scale), 1.65 * scale, 1.55 * scale);
            dc.DrawLine(slashPen, new Point(cx - 1.8 * scale, topY + 1.4 * scale), new Point(cx + 2.8 * scale, topY - 0.3 * scale));
            dc.DrawLine(slashPen, new Point(cx + 2.8 * scale, topY - 0.3 * scale), new Point(cx - 1.0 * scale, botY));

            if (dur == TabDuration.Sixteenth)
            {
                dc.DrawEllipse(Ink, null, new Point(cx - 2.9 * scale, topY + 4.8 * scale), 1.55 * scale, 1.45 * scale);
                dc.DrawLine(slashPen, new Point(cx - 2.5 * scale, topY + 5.1 * scale), new Point(cx + 1.4 * scale, topY + 3.6 * scale));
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
        int colCount,
        double colWidth,
        double staffTop,
        double stringSpacing,
        Pen linkPen,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        // 1. Bend arrows (Full / 1/2 / Release)
        foreach (var note in bar.Notes)
        {
            if (restCols.Contains(note.Column) || note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount || string.IsNullOrWhiteSpace(note.Fret))
                continue;
            if (note.Technique is not (TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease))
                continue;

            var cx = barLeft + (note.Column + 0.5) * colWidth;
            var sy = staffTop + note.StringIndex * stringSpacing;
            var bendDx = Math.Min(9.5 * scale, Math.Max(5.5 * scale, colWidth * 0.30));
            var startPt = new Point(cx + 5.2 * scale, sy);
            var tipX = Math.Min(barRight - 3.0 * scale, startPt.X + bendDx);
            var tipY = staffTop - 3.2 * scale;
            var ctrlPt = new Point(tipX, sy);
            DrawQuadCurve(dc, linkPen, startPt, ctrlPt, new Point(tipX, tipY));

            dc.DrawLine(linkPen, new Point(tipX, tipY), new Point(tipX - 2.2 * scale, tipY + 3.2 * scale));
            dc.DrawLine(linkPen, new Point(tipX, tipY), new Point(tipX + 2.2 * scale, tipY + 3.2 * scale));

            var labelText = note.Technique is TabNoteTechnique.BendHalf or TabNoteTechnique.BendHalfRelease ? "½" : "Full";
            var labelFt = CreateText(labelText, 6.8 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var labelX = Math.Clamp(tipX - labelFt.Width / 2, barLeft + 1, Math.Max(barLeft + 1, barRight - labelFt.Width - 1));
            var labelY = tipY - 8.5 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(labelX - 0.8 * scale, labelY + 0.5 * scale, labelFt.Width + 1.6 * scale, labelFt.Height - 1.0 * scale));
            dc.DrawText(labelFt, new Point(labelX, labelY));

            if (note.Technique is TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease)
            {
                var relDx = Math.Min(6.0 * scale, Math.Max(4.0 * scale, bendDx * 0.65));
                var relEndX = Math.Min(barRight - 2.0 * scale, tipX + relDx);
                var relEndY = Math.Min(sy, staffTop + 4.5 * scale);
                DrawQuadCurve(dc, linkPen, new Point(tipX, tipY), new Point(relEndX, tipY), new Point(relEndX, relEndY));
                dc.DrawLine(linkPen, new Point(relEndX, relEndY), new Point(relEndX - 2.0 * scale, relEndY - 3.0 * scale));
                dc.DrawLine(linkPen, new Point(relEndX, relEndY), new Point(relEndX + 2.0 * scale, relEndY - 3.0 * scale));
            }
        }

        // 2. Harmonics (N.H. / A.H.)
        var harmonicGroups = bar.Notes
            .Where(n => !restCols.Contains(n.Column) && n.Column >= 0 && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret) &&
                        n.Technique is TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic)
            .GroupBy(n => n.Column);
        foreach (var group in harmonicGroups)
        {
            var label = group.Any(n => n.Technique == TabNoteTechnique.ArtificialHarmonic) ? "A.H." : "N.H.";
            var cx = barLeft + (group.Key + 0.5) * colWidth;
            var ft = CreateText(label, 7.2 * scale, TabTitleTypeface, Green, pixelsPerDip);
            var lx = Math.Clamp(cx - ft.Width / 2, barLeft + 1, Math.Max(barLeft + 1, barRight - ft.Width - 1));
            var ly = staffTop - 11.2 * scale;
            dc.DrawRectangle(paperBackground, null, new Rect(lx - 0.8 * scale, ly + 0.5 * scale, ft.Width + 1.6 * scale, ft.Height - 1.0 * scale));
            dc.DrawText(ft, new Point(lx, ly));
        }

        // 3. Vibrato waves across consecutive columns
        var vibCols = bar.Notes
            .Where(n => !restCols.Contains(n.Column) && n.Column >= 0 && n.Column < colCount && !string.IsNullOrWhiteSpace(n.Fret) && n.Technique == TabNoteTechnique.Vibrato)
            .Select(n => n.Column);
        foreach (var (startCol, endCol) in GroupConsecutiveRuns(vibCols))
        {
            var x1 = barLeft + (startCol + 0.5) * colWidth - Math.Min(colWidth * 0.38, 6.5 * scale);
            var x2 = barLeft + (endCol + 0.5) * colWidth + Math.Min(colWidth * 0.38, 6.5 * scale);
            var vibY = staffTop - 6.0 * scale;
            var step = 2.6 * scale;
            var amp = 1.5 * scale;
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
            dc.DrawGeometry(null, linkPen, vibGeo);
        }

        // 4. Palm Mute (P.M. - - -) & Let Ring (let ring - - -)
        DrawColumnSpanLine(
            dc,
            bar.ColumnMetas.Where(m => m.PalmMute && m.Column >= 0 && m.Column < colCount).Select(m => m.Column),
            "P.M.",
            TabTitleTypeface,
            Quiet,
            Math.Abs(scale - 1.0) < 0.01 ? DashedPmPen : CreateDashedPen(Quiet, 0.95 * scale),
            Math.Abs(scale - 1.0) < 0.01 ? QuietPen : FreezePen(new Pen(Quiet, 0.95 * scale)),
            barLeft,
            colWidth,
            staffTop - 12.2 * scale,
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
            barLeft,
            colWidth,
            staffTop - 12.6 * scale,
            paperBackground,
            pixelsPerDip,
            scale);
    }

    private static void DrawColumnSpanLine(
        DrawingContext dc,
        IEnumerable<int> cols,
        string label,
        Typeface typeface,
        Brush textBrush,
        Pen dashedPen,
        Pen endCapPen,
        double barLeft,
        double colWidth,
        double yPos,
        Brush paperBackground,
        double pixelsPerDip,
        double scale)
    {
        var runs = GroupConsecutiveRuns(cols);
        if (runs.Count == 0) return;

        foreach (var (startCol, endCol) in runs)
        {
            var xStart = barLeft + (startCol + 0.15) * colWidth;
            var ft = CreateText(label, 7.4 * scale, typeface, textBrush, pixelsPerDip);
            dc.DrawRectangle(paperBackground, null, new Rect(xStart - 0.8 * scale, yPos + 0.5 * scale, ft.Width + 1.6 * scale, ft.Height - 1.0 * scale));
            dc.DrawText(ft, new Point(xStart, yPos));

            if (endCol > startCol)
            {
                var lineX1 = xStart + ft.Width + 2.5 * scale;
                var lineX2 = barLeft + (endCol + 0.85) * colWidth;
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
    public static List<TabPlaybackStep> BuildPlaybackSteps(TabSection section, GuitarTuning tuning, int capo = 0)
    {
        var steps = new List<TabPlaybackStep>();
        if (section.Bars.Count == 0) return steps;

        // Expand bar sequence honoring basic repeat signs & 1st/2nd Volta endings (capped safely at 64 bars)
        var barOrder = ExpandBarPlaybackOrder(section.Bars, maxExpandedBars: 64);
        var quarterBeatsPerBar = GetQuarterBeatsPerBar(section.TimeSignature);
        var isStandardZeroCapo = capo == 0 && string.Equals(tuning.Id, "standard", StringComparison.OrdinalIgnoreCase);

        // Track tied notes per-string across steps & carry active chord mark across barlines
        var tiedStrings = new HashSet<int>();
        string? activeChordName = null;

        foreach (var barIdx in barOrder)
        {
            var bar = section.Bars[barIdx];
            var colCount = Math.Max(1, bar.ColumnCount);
            var durations = ResolveBarDurations(bar, section.TimeSignature);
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
                continue;
            }

            var activeCols = durations.Keys.OrderBy(k => k).ToList();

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
                if (meta is not null && (meta.Duration != TabDuration.Auto || meta.Dotted || meta.TupletGroup == 3))
                {
                    var effDur = meta.Duration != TabDuration.Auto
                        ? meta.Duration
                        : durations.GetValueOrDefault(col, TabDuration.Eighth);
                    var baseQuarterBeats = effDur switch
                    {
                        TabDuration.Whole => 4.0,
                        TabDuration.Half => 2.0,
                        TabDuration.Quarter => 1.0,
                        TabDuration.Eighth => 0.5,
                        TabDuration.Sixteenth => 0.25,
                        _ => (gridSpanCols / colCount) * quarterBeatsPerBar
                    };
                    if (meta.Dotted)
                        baseQuarterBeats *= 1.5;
                    if (meta.TupletGroup == 3)
                        baseQuarterBeats *= 2.0 / 3.0;

                    var explicitCols = Math.Max(0.25, baseQuarterBeats * (colCount / Math.Max(0.25, quarterBeatsPerBar)));
                    if (explicitCols < gridSpanCols - 0.12)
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
                    steps.Add(new TabPlaybackStep(barIdx, col, [], false, false, true, false, gridSpanCols));
                    tiedStrings.Clear();
                    continue;
                }

                var colNotes = bar.Notes
                    .Where(n => n.Column == col && n.StringIndex is >= 0 and <= 5 && !string.IsNullOrWhiteSpace(n.Fret))
                    .OrderByDescending(n => n.StringIndex) // 6E -> 1e low-to-high
                    .ToList();

                var midis = new List<int>();
                var newlyTied = new HashSet<int>();
                var touchedStrings = new HashSet<int>();
                foreach (var n in colNotes)
                {
                    touchedStrings.Add(n.StringIndex);
                    if (n.LinkToNext == TabLinkKind.Tie)
                        newlyTied.Add(n.StringIndex);

                    if (tiedStrings.Contains(n.StringIndex))
                        continue; // Sustained via Tie!

                    if (TryParseFretNumber(n.Fret) is { } fretNum)
                    {
                        // Note: TabNote.StringIndex is 0=1e(top) .. 5=6E(bottom), while GuitarTuning.OpenMidi is 0=6E .. 5=1e!
                        var fbStr = 5 - n.StringIndex;
                        var midi = tuning.OpenMidi[fbStr] + capo + fretNum;
                        if (n.Technique == TabNoteTechnique.NaturalHarmonic && fretNum == 12)
                            midi += 12;
                        midis.Add(midi);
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
                        midis.AddRange(MusicTheoryCatalog.GetChordMidiNotes(shape, tuning, capo));
                }

                if (meta?.Strum == TabStrumKind.Up && midis.Count > 1)
                    midis.Reverse();

                steps.Add(new TabPlaybackStep(
                    barIdx,
                    col,
                    midis,
                    IsStrum: isStrum || midis.Count >= 3,
                    IsSlap: isSlap,
                    IsRest: false,
                    IsAccent: meta?.Accent == true,
                    StepColumns: stepCols));

                if (trailingRestCols > 0.12)
                    steps.Add(new TabPlaybackStep(barIdx, col, [], false, false, true, false, trailingRestCols));

                // Update tied state per-string so notes on other strings do not prematurely cancel an active bass tie
                foreach (var s in touchedStrings)
                    tiedStrings.Remove(s);
                foreach (var s in newlyTied)
                    tiedStrings.Add(s);
                if (isStrum || isSlap)
                    tiedStrings.Clear();
            }
        }

        return steps;
    }

    private static List<int> ExpandBarPlaybackOrder(List<TabBar> bars, int maxExpandedBars)
    {
        var order = new List<int>();
        var repeatStartIdx = 0;
        var currentPass = 1;
        var idx = 0;

        while (idx < bars.Count && order.Count < maxExpandedBars)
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
                var targetPasses = Math.Max(2, bar.RepeatCount);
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
