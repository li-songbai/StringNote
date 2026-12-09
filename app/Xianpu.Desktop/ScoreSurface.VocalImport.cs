namespace Xianpu.Desktop;

public sealed partial class ScoreSurface
{
    internal static int CompactImportedVocalPhrases(AiImportResult import, int? targetColumnMode = null)
    {
        if (import.VocalPartStarts is not { } partStarts)
            return 0;
        return CompactVocalPhrasesCore(import.Song, partStarts, targetColumnMode);
    }

    internal static int CompactExistingVocalSong(SongModel song, int? targetColumnMode = null) =>
        CompactVocalPhrasesCore(song, partStarts: null, targetColumnMode);

    private static int CompactVocalPhrasesCore(SongModel song, IReadOnlySet<LyricLine>? partStarts, int? targetColumnMode)
    {
        if (song is null || song.Lines.Count < 2)
            return 0;

        var draft = new SongModel
        {
            ColumnMode = targetColumnMode ?? song.ColumnMode,
            ChordDisplayMode = "diagram",
            ShowChordGuide = song.ShowChordGuide,
            ShowTabSections = song.ShowTabSections,
            Lines = [.. song.Lines.Select(line => line.Clone())],
            TabSections = [.. song.TabSections.Select(tab => tab.Clone())]
        };
        var boundaries = new HashSet<LyricLine>();
        for (var index = 0; index < song.Lines.Count; index++)
        {
            if (partStarts is not null && partStarts.Contains(song.Lines[index]))
                boundaries.Add(draft.Lines[index]);
            if (draft.Lines[index].IsReferenceLine)
                boundaries.Add(draft.Lines[index]);
        }
        // Never merge across a TAB section insertion point
        foreach (var tab in draft.TabSections)
        {
            var nextAfterTab = tab.InsertAfterLineIndex + 1;
            if (nextAfterTab >= 0 && nextAfterTab < draft.Lines.Count)
                boundaries.Add(draft.Lines[nextAfterTab]);
        }

        var preview = new ScoreSurface { Song = draft };
        var originalPages = preview.CreatePrintPaginator(default).PageCount;
        var originalHeight = preview.Height;
        var mergedCount = 0;
        for (var index = 0; index + 1 < draft.Lines.Count;)
        {
            var first = draft.Lines[index];
            var next = draft.Lines[index + 1];
            if (!first.IsReferenceLine && !next.IsReferenceLine &&
                !boundaries.Contains(next) && next.RepeatCount <= 1 && string.IsNullOrWhiteSpace(next.PartTitle) &&
                first.Text.Any(char.IsLetterOrDigit) && next.Text.Any(char.IsLetterOrDigit) &&
                CanJoinStackedLyrics(first, next) && LyricLineEditHelper.TryMergeForImport(draft, index, preview.FitsVocalLine))
            {
                mergedCount++;
            }
            else
            {
                index++;
            }
        }

        if (mergedCount == 0)
            return 0;
        var compactPages = preview.CreatePrintPaginator(default).PageCount;
        if (preview.Height > originalHeight + 0.5 || compactPages > originalPages)
            return 0;

        song.Lines = draft.Lines;
        for (var index = 0; index < song.TabSections.Count; index++)
            song.TabSections[index].InsertAfterLineIndex = draft.TabSections[index].InsertAfterLineIndex;
        LibraryStore.NormalizeSong(song);
        return mergedCount;
    }

    private bool FitsVocalLine(LyricLine line)
    {
        var width = LyricColumnWidth;
        var chunks = line.HasStackedLyrics
            ? WrapStacked(0, line, Math.Max(120, width - VerseBadgeWidth), isDiagramMode: true)
            : Wrap(0, line, width, isDiagramMode: true);
        return chunks.Count == 1 && MeasureSingleChunkFootprint(0, line, chunks[0], line.HasStackedLyrics) <= width;
    }

    private static bool CanJoinStackedLyrics(LyricLine first, LyricLine next)
    {
        if (first.AltLyrics.Count != next.AltLyrics.Count)
            return false;
        if (!first.HasStackedLyrics)
            return true;

        return next.AltLyrics.All(verse => !string.IsNullOrWhiteSpace(verse) && verse.Length == verse.TrimStart().Length);
    }
}
