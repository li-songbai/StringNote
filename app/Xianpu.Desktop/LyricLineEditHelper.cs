using System.Globalization;

namespace Xianpu.Desktop;

internal static class LyricLineEditHelper
{
    public static void ApplyMainLyricEdit(LyricLine line, string rawNewText)
    {
        var newText = SanitizeSingleLine(rawNewText);
        var oldText = line.Text ?? "";
        if (string.Equals(oldText, newText, StringComparison.Ordinal))
            return;

        if (line.Chords.Count > 0)
            RemapChordsForEditedText(oldText, newText, line.Chords);

        line.Text = newText;
    }

    public static void RemapChordsForEditedText(string oldText, string newText, List<ChordPlacement> chords)
    {
        if (chords.Count == 0)
            return;

        if (newText.Length == 0)
        {
            foreach (var c in chords)
                c.Position = 0;
            DeduplicateAnchors(chords);
            return;
        }

        if (oldText.Length == 0)
        {
            foreach (var c in chords)
                c.Position = Math.Clamp(c.Position, 0, newText.Length);
            DeduplicateAnchors(chords);
            return;
        }

        var anchors = ComputeMatchedPairs(oldText, newText);

        foreach (var chord in chords)
        {
            var oldPos = Math.Clamp(chord.Position, 0, oldText.Length);
            if (oldPos >= oldText.Length)
            {
                chord.Position = newText.Length;
                continue;
            }

            chord.Position = MapIndexThroughAnchors(oldPos, chord.BeforeChar, oldText.Length, newText.Length, anchors);
        }

        chords.Sort((a, b) =>
        {
            var cmp = a.Position.CompareTo(b.Position);
            return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
        });
        DeduplicateAnchors(chords);
    }

    public static int SplitLineAt(SongModel song, int lineIndex, string editedMainText, int caretIndex)
    {
        if (lineIndex < 0 || lineIndex >= song.Lines.Count)
            return lineIndex;

        var line = song.Lines[lineIndex];
        ApplyMainLyricEdit(line, editedMainText);

        var fullText = line.Text;
        var splitPos = Math.Clamp(caretIndex, 0, fullText.Length);

        var rawLeft = fullText[..splitPos];
        var rawRight = fullText[splitPos..];
        var leftText = rawLeft.TrimEnd();
        var rightText = rawRight.TrimStart();
        var rightTrimmedLeading = rawRight.Length - rightText.Length;

        var stayChords = new List<ChordPlacement>();
        var movedChords = new List<ChordPlacement>();

        foreach (var chord in line.Chords)
        {
            if (chord.Position < splitPos)
                stayChords.Add(chord);
            else
                movedChords.Add(chord);
        }

        // Preserve trailing spaces on left if multiple trailing chords sit past trimmed text
        var trailingStayCount = stayChords.Count(c => c.Position >= leftText.Length);
        if (trailingStayCount >= 2)
        {
            var maxStayPos = stayChords.Max(c => c.Position);
            var keepLeftLen = Math.Min(rawLeft.Length, Math.Max(leftText.Length, maxStayPos + 1));
            leftText = rawLeft[..keepLeftLen];
        }

        // Preserve leading spaces on right if a chord sits on a leading space and would collide at index 0
        var leadingMoved = movedChords.Where(c => c.Position - splitPos < rightTrimmedLeading).ToList();
        if (leadingMoved.Count > 0)
        {
            var hasCharZeroChord = movedChords.Any(c => c.Position - splitPos == rightTrimmedLeading);
            if (leadingMoved.Count >= 2 || hasCharZeroChord)
            {
                var minMovedRel = leadingMoved.Min(c => c.Position - splitPos);
                rightTrimmedLeading = Math.Clamp(minMovedRel, 0, rawRight.Length);
                rightText = rawRight[rightTrimmedLeading..];
            }
        }

        foreach (var chord in stayChords)
            chord.Position = Math.Clamp(chord.Position, 0, leftText.Length);

        foreach (var chord in movedChords)
            chord.Position = Math.Clamp(chord.Position - splitPos - rightTrimmedLeading, 0, rightText.Length);

        stayChords.Sort((a, b) =>
        {
            var cmp = a.Position.CompareTo(b.Position);
            return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
        });
        movedChords.Sort((a, b) =>
        {
            var cmp = a.Position.CompareTo(b.Position);
            return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
        });
        DeduplicateAnchors(stayChords);
        DeduplicateAnchors(movedChords);

        var nextAltLyrics = new List<string>();
        if (line.AltLyrics.Count > 0)
        {
            var splitHalfCells = PartAnalyzer.MeasureHalfCells(rawLeft) +
                                 PartAnalyzer.MeasureHalfCells(rawRight[..rightTrimmedLeading]);
            for (var i = 0; i < line.AltLyrics.Count; i++)
            {
                var (altLeft, altRight) = SplitByHalfCells(line.AltLyrics[i], splitHalfCells);
                line.AltLyrics[i] = altLeft.TrimEnd();
                nextAltLyrics.Add(altRight);
            }
        }

        line.Text = leftText;
        line.Chords = stayChords;

        var nextLine = new LyricLine
        {
            Text = rightText,
            Chords = movedChords,
            AltLyrics = nextAltLyrics
        };

        var insertedIndex = lineIndex + 1;
        song.Lines.Insert(insertedIndex, nextLine);

        foreach (var tab in song.TabSections)
        {
            if (tab.Kind == TabSectionKind.Interlude && tab.InsertAfterLineIndex >= lineIndex)
                tab.InsertAfterLineIndex++;
        }

        LibraryStore.NormalizeSong(song);
        return insertedIndex;
    }

    public static bool CanMergeAdjacentLines(SongModel? song, int firstLineIndex)
    {
        if (song is null || firstLineIndex < 0 || firstLineIndex + 1 >= song.Lines.Count)
            return false;

        var first = song.Lines[firstLineIndex];
        var second = song.Lines[firstLineIndex + 1];
        if (first.IsReferenceLine || second.IsReferenceLine)
            return false;

        // Do not merge across an interlude TAB section anchored between the two lines
        foreach (var tab in song.TabSections)
        {
            if (tab.Kind == TabSectionKind.Interlude && tab.InsertAfterLineIndex == firstLineIndex)
                return false;
        }

        return true;
    }

    /// <summary>
    /// Merges song.Lines[firstLineIndex] and song.Lines[firstLineIndex + 1] into a single LyricLine,
    /// preserving all chord positions, pickup (BeforeChar) breathing room, trailing sustain chords,
    /// stacked AltLyrics alignment, part metadata, and subsequent interlude indices.
    /// Returns firstLineIndex on success, or -1 if the lines cannot be merged.
    /// </summary>
    public static int MergeAdjacentLines(SongModel song, int firstLineIndex)
    {
        if (!CanMergeAdjacentLines(song, firstLineIndex))
            return -1;

        MergeLineContent(song.Lines[firstLineIndex], song.Lines[firstLineIndex + 1]);
        RemoveMergedLine(song, firstLineIndex);
        LibraryStore.NormalizeSong(song);
        return firstLineIndex;
    }

    internal static bool TryMergeForImport(SongModel song, int firstLineIndex, Func<LyricLine, bool> fits)
    {
        if (!CanMergeAdjacentLines(song, firstLineIndex))
            return false;
        var first = song.Lines[firstLineIndex];
        var second = song.Lines[firstLineIndex + 1];
        var merged = first.Clone();
        MergeLineContent(merged, second.Clone(), alignStackedSeam: true);
        if (merged.Chords.Count != first.Chords.Count + second.Chords.Count || !fits(merged))
            return false;

        song.Lines[firstLineIndex] = merged;
        RemoveMergedLine(song, firstLineIndex);
        return true;
    }

    private static void MergeLineContent(LyricLine first, LyricLine second, bool alignStackedSeam = false)
    {
        var rawLeft = first.Text ?? "";
        var rawRight = second.Text ?? "";
        var leftText = rawLeft.TrimEnd();
        var rightText = rawRight.TrimStart();
        var rightTrimmedLeading = rawRight.Length - rightText.Length;

        var sortedFirstChords = first.Chords
            .OrderBy(c => c.Position)
            .ThenBy(c => c.BeforeChar ? 0 : 1)
            .ToList();
        var sortedSecondChords = second.Chords
            .OrderBy(c => c.Position)
            .ThenBy(c => c.BeforeChar ? 0 : 1)
            .ToList();

        var firstBodyChords = new List<ChordPlacement>();
        var firstTrailingChords = new List<ChordPlacement>();
        foreach (var chord in sortedFirstChords)
        {
            if (chord.Position >= leftText.Length)
                firstTrailingChords.Add(chord);
            else
                firstBodyChords.Add(chord);
        }

        var secondLeadingSpaceChords = new List<ChordPlacement>();
        var secondBodyChords = new List<ChordPlacement>();
        if (rightText.Length > 0)
        {
            foreach (var chord in sortedSecondChords)
            {
                if (chord.Position < rightTrimmedLeading)
                    secondLeadingSpaceChords.Add(chord);
                else
                    secondBodyChords.Add(chord);
            }
        }

        // All chords anchored in the seam zone (first's trailing chords + second's leading-space or chord-only chords)
        var seamChords = new List<ChordPlacement>(firstTrailingChords.Count + secondLeadingSpaceChords.Count + (rightText.Length == 0 ? sortedSecondChords.Count : 0));
        seamChords.AddRange(firstTrailingChords);
        if (rightText.Length > 0)
            seamChords.AddRange(secondLeadingSpaceChords);
        else
            seamChords.AddRange(sortedSecondChords);

        var hasSecondLeadingBeforeChord = secondBodyChords.Any(c => Math.Max(0, c.Position - rightTrimmedLeading) == 0 && c.BeforeChar);
        var hasSecondLeadingChord = secondBodyChords.Any(c => Math.Max(0, c.Position - rightTrimmedLeading) == 0);

        string sep;
        if (rightText.Length == 0)
        {
            // Merging into a trailing chord-only tail: allocate distinct spaced slots whenever >= 2 seam chords exist
            sep = seamChords.Count >= 2 ? new string(' ', (seamChords.Count - 1) * 2 + 1) : "";
        }
        else if (seamChords.Count > 0)
        {
            // Give every seam chord its own spaced slot (stride 2) + 1 extra breathing space when second phrase starts with a chord
            var extraBreathing = hasSecondLeadingBeforeChord || hasSecondLeadingChord ? 1 : 0;
            sep = new string(' ', seamChords.Count * 2 + extraBreathing);
        }
        else if (leftText.Length == 0)
        {
            sep = "";
        }
        else
        {
            var endsWithPausePunct = EndsWithFullwidthPausePunct(leftText);
            if (hasSecondLeadingBeforeChord)
            {
                // Leave >=17px visual breathing gap for the 13px BeforeChar pickup bracket before char 0 of second phrase
                sep = endsWithPausePunct ? "  " : "   ";
            }
            else
            {
                sep = endsWithPausePunct ? "" : " ";
            }
        }

        var leftPrimaryCells = first.HasStackedLyrics || second.HasStackedLyrics ? PartAnalyzer.MeasureHalfCells(leftText) : 0;
        var leftTargetCells = alignStackedSeam && first.HasStackedLyrics
            ? Math.Max(leftPrimaryCells, first.AltLyrics.Max(verse => PartAnalyzer.MeasureHalfCells(verse.TrimEnd())))
            : leftPrimaryCells;
        var mainPadding = new string(' ', leftTargetCells - leftPrimaryCells);
        var mergedText = leftText + mainPadding + sep + rightText;
        var secondOffset = leftText.Length + mainPadding.Length + sep.Length;

        var mergedChords = new List<ChordPlacement>(sortedFirstChords.Count + sortedSecondChords.Count);
        foreach (var chord in firstBodyChords)
        {
            chord.Position = Math.Clamp(chord.Position, 0, leftText.Length);
            mergedChords.Add(chord);
        }

        if (rightText.Length == 0 && seamChords.Count == 1)
        {
            var single = seamChords[0];
            single.Position = Math.Clamp(leftText.Length, 0, mergedText.Length);
            if (firstTrailingChords.Count == 0)
                single.BeforeChar = false;
            mergedChords.Add(single);
        }
        else
        {
            for (var i = 0; i < seamChords.Count; i++)
            {
                var chord = seamChords[i];
                chord.Position = Math.Clamp(leftText.Length + i * 2, 0, mergedText.Length);
                chord.BeforeChar = false;
                mergedChords.Add(chord);
            }
        }

        foreach (var chord in secondBodyChords)
        {
            var relPos = Math.Clamp(chord.Position - rightTrimmedLeading, 0, rightText.Length);
            chord.Position = Math.Clamp(secondOffset + relPos, 0, mergedText.Length);
            mergedChords.Add(chord);
        }

        mergedChords.Sort((a, b) =>
        {
            var cmp = a.Position.CompareTo(b.Position);
            return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
        });
        DeduplicateAnchors(mergedChords);

        var maxAltCount = Math.Max(first.AltLyrics.Count, second.AltLyrics.Count);
        var mergedAltLyrics = new List<string>(maxAltCount);
        if (maxAltCount > 0)
        {
            for (var v = 0; v < maxAltCount; v++)
            {
                var a1 = v < first.AltLyrics.Count ? (first.AltLyrics[v] ?? "").TrimEnd() : "";
                var a2 = v < second.AltLyrics.Count ? (second.AltLyrics[v] ?? "").TrimStart() : "";
                if (a2.Length == 0)
                {
                    mergedAltLyrics.Add(a1);
                }
                else
                {
                    var padHalfCells = Math.Max(0, leftTargetCells - PartAnalyzer.MeasureHalfCells(a1));
                    var padding = padHalfCells > 0 ? new string(' ', padHalfCells) : "";
                    mergedAltLyrics.Add(a1 + padding + sep + a2);
                }
            }
        }

        first.Text = mergedText;
        first.Chords = mergedChords;
        first.AltLyrics = mergedAltLyrics;
        if (string.IsNullOrWhiteSpace(first.PartTitle) && !string.IsNullOrWhiteSpace(second.PartTitle))
        {
            first.PartTitle = second.PartTitle;
            first.RepeatCount = second.RepeatCount;
        }
    }

    private static void RemoveMergedLine(SongModel song, int firstLineIndex)
    {
        song.Lines.RemoveAt(firstLineIndex + 1);

        foreach (var tab in song.TabSections)
        {
            if (tab.Kind == TabSectionKind.Interlude && tab.InsertAfterLineIndex > firstLineIndex)
                tab.InsertAfterLineIndex--;
        }
    }

    private static bool EndsWithFullwidthPausePunct(string text)
    {
        if (string.IsNullOrEmpty(text))
            return false;
        return text[^1] is '，' or '。' or '、' or '！' or '？' or '；' or '：' or '…' or '—';
    }

    public static void RemoveVerseOrLine(SongModel song, int lineIndex, int verseIndex)
    {
        if (lineIndex < 0 || lineIndex >= song.Lines.Count)
            return;

        var line = song.Lines[lineIndex];
        if (verseIndex > 0)
        {
            var altIdx = verseIndex - 1;
            if (altIdx < line.AltLyrics.Count)
                line.AltLyrics.RemoveAt(altIdx);
            LibraryStore.NormalizeSong(song);
            return;
        }

        if (line.AltLyrics.Count > 0)
        {
            var promoted = line.AltLyrics[0];
            line.AltLyrics.RemoveAt(0);
            ApplyMainLyricEdit(line, promoted);
            LibraryStore.NormalizeSong(song);
            return;
        }

        var carryPartTitle = line.PartTitle;
        var carryRepeat = line.RepeatCount;
        song.Lines.RemoveAt(lineIndex);

        if (lineIndex < song.Lines.Count &&
            string.IsNullOrWhiteSpace(song.Lines[lineIndex].PartTitle) &&
            !string.IsNullOrWhiteSpace(carryPartTitle))
        {
            song.Lines[lineIndex].PartTitle = carryPartTitle;
            song.Lines[lineIndex].RepeatCount = carryRepeat;
        }

        foreach (var tab in song.TabSections)
        {
            if (tab.Kind == TabSectionKind.Interlude && tab.InsertAfterLineIndex >= lineIndex)
                tab.InsertAfterLineIndex = Math.Max(-1, tab.InsertAfterLineIndex - 1);
        }

        LibraryStore.NormalizeSong(song);
    }

    /// <summary>
    /// Removes redundant per-character spaces from spaced-out CJK lyrics (such as sheet-music OCR
    /// lines like "大 梦 一 场 的 董 二 千 先 生" -> "大梦一场的董二千先生") and collapses redundant
    /// interior multi-spaces while preserving:
    /// - Exact ChordPlacement.Position alignment (remapped via an old->new character index table),
    /// - English/Latin word spaces (e.g. "oh Honey ... tonight"),
    /// - Intentional single-space phrase pauses on normal Chinese lines,
    /// - Multi-space phrase pauses on spaced-out CJK lines (collapsed to a single space),
    /// - Leading pickup-alignment spaces on stacked verses.
    /// Returns the number of lyric lines modified.
    /// </summary>
    public static int CompactSpacedCjkLyrics(SongModel? song)
    {
        if (song is null || song.Lines.Count == 0)
            return 0;

        var changedLines = 0;
        foreach (var line in song.Lines)
        {
            if (line.IsReferenceLine)
                continue;
            if (CompactSpacedCjkLine(line))
                changedLines++;
        }

        return changedLines;
    }

    public static bool CompactSpacedCjkLine(LyricLine line)
    {
        var changed = false;

        var oldMain = line.Text ?? "";
        var compactedMain = CompactSpacedCjkText(oldMain, preserveLeadingSpaces: true, out var oldToNew);
        if (!string.Equals(oldMain, compactedMain, StringComparison.Ordinal))
        {
            if (line.Chords.Count > 0)
            {
                foreach (var chord in line.Chords)
                {
                    var oldPos = Math.Clamp(chord.Position, 0, oldMain.Length);
                    chord.Position = Math.Clamp(oldToNew[oldPos], 0, compactedMain.Length);
                }

                line.Chords.Sort((a, b) =>
                {
                    var cmp = a.Position.CompareTo(b.Position);
                    return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
                });
                DeduplicateAnchors(line.Chords);
            }

            line.Text = compactedMain;
            changed = true;
        }

        if (line.AltLyrics.Count > 0)
        {
            for (var i = 0; i < line.AltLyrics.Count; i++)
            {
                var oldAlt = line.AltLyrics[i] ?? "";
                var compactedAlt = CompactSpacedCjkText(oldAlt, preserveLeadingSpaces: true, out _);
                if (!string.Equals(oldAlt, compactedAlt, StringComparison.Ordinal))
                {
                    line.AltLyrics[i] = compactedAlt;
                    changed = true;
                }
            }
        }

        return changed;
    }

    public static string CompactSpacedCjkText(string? rawText, bool preserveLeadingSpaces, out int[] oldToNew)
    {
        var text = rawText ?? "";
        oldToNew = new int[text.Length + 1];
        if (text.Length == 0)
        {
            oldToNew[0] = 0;
            return "";
        }

        // Preserve leading pickup spaces (important for stacked verses like "   Honey ...")
        var firstNonSpace = 0;
        while (firstNonSpace < text.Length && IsHorizontalSpace(text[firstNonSpace]))
            firstNonSpace++;

        var lastNonSpace = text.Length - 1;
        while (lastNonSpace >= firstNonSpace && IsHorizontalSpace(text[lastNonSpace]))
            lastNonSpace--;

        if (firstNonSpace > lastNonSpace)
        {
            for (var i = 0; i <= text.Length; i++)
                oldToNew[i] = 0;
            return "";
        }

        var isSpacedOutCjk = DetectSpacedOutCjk(text, firstNonSpace, lastNonSpace);
        var sb = new System.Text.StringBuilder(text.Length);

        if (preserveLeadingSpaces)
        {
            for (var i = 0; i < firstNonSpace; i++)
            {
                oldToNew[i] = sb.Length;
                sb.Append(text[i] == '\u3000' ? ' ' : text[i]);
            }
        }
        else
        {
            for (var i = 0; i < firstNonSpace; i++)
                oldToNew[i] = 0;
        }

        var idx = firstNonSpace;
        while (idx <= lastNonSpace)
        {
            if (!IsHorizontalSpace(text[idx]))
            {
                oldToNew[idx] = sb.Length;
                sb.Append(text[idx]);
                idx++;
                continue;
            }

            var runStart = idx;
            while (idx <= lastNonSpace && IsHorizontalSpace(text[idx]))
                idx++;
            var runLen = idx - runStart;

            var prevChar = text[runStart - 1];
            var nextChar = text[idx];
            var bothCjkSide = IsCjkOrFullwidthPunct(prevChar) && IsCjkOrFullwidthPunct(nextChar);

            // On per-character spaced CJK lines (e.g. "大 梦 一 场"), strip single spaces between CJK chars
            // while collapsing multi-space phrase pauses (e.g. "一 场   董 二 千") to a single space.
            // On normal lines, preserve single spaces and collapse redundant interior multi-spaces to one space.
            var keepSingleSpace = !(isSpacedOutCjk && runLen == 1 && bothCjkSide);
            if (keepSingleSpace)
            {
                var spaceNewIdx = sb.Length;
                sb.Append(' ');
                for (var k = runStart; k < idx; k++)
                    oldToNew[k] = spaceNewIdx;
            }
            else
            {
                // Removed inter-character space: snap any anchor that sat on it to the immediately following char
                var nextNewIdx = sb.Length;
                for (var k = runStart; k < idx; k++)
                    oldToNew[k] = nextNewIdx;
            }
        }

        var endNewIdx = sb.Length;
        for (var i = lastNonSpace + 1; i <= text.Length; i++)
            oldToNew[i] = endNewIdx;

        return sb.ToString();
    }

    private static bool DetectSpacedOutCjk(string text, int firstNonSpace, int lastNonSpace)
    {
        var cjkNoSpacePairs = 0;
        var cjkSingleSpacePairs = 0;
        var currentSpacedRun = 0;
        var maxSpacedRun = 0;

        var i = firstNonSpace;
        while (i <= lastNonSpace)
        {
            if (!IsCjkChar(text[i]))
            {
                currentSpacedRun = 0;
                i++;
                continue;
            }

            // Look ahead past optional horizontal spaces to the next non-space character
            var j = i + 1;
            while (j <= lastNonSpace && IsHorizontalSpace(text[j]))
                j++;

            if (j > lastNonSpace)
                break;

            var spaceLen = j - (i + 1);
            if (IsCjkChar(text[j]))
            {
                if (spaceLen == 0)
                {
                    cjkNoSpacePairs++;
                    currentSpacedRun = 0;
                }
                else if (spaceLen == 1)
                {
                    cjkSingleSpacePairs++;
                    currentSpacedRun = currentSpacedRun == 0 ? 2 : currentSpacedRun + 1;
                    if (currentSpacedRun > maxSpacedRun)
                        maxSpacedRun = currentSpacedRun;
                }
                else
                {
                    currentSpacedRun = 0;
                }
            }
            else
            {
                currentSpacedRun = 0;
            }

            i = j;
        }

        // Trigger when there is a chain of >=3 single-spaced CJK chars (e.g. "大 梦 一")
        // OR single-spaced CJK gaps dominate/equal adjacent unspaced CJK pairs (with at least 2 gaps).
        return cjkSingleSpacePairs >= 2 &&
               (maxSpacedRun >= 3 || cjkSingleSpacePairs >= cjkNoSpacePairs);
    }

    private static bool IsHorizontalSpace(char c) => c is ' ' or '\t' or '\u3000';

    private static bool IsCjkChar(char c) =>
        (c >= '\u4E00' && c <= '\u9FFF') ||
        (c >= '\u3400' && c <= '\u4DBF') ||
        (c >= '\uF900' && c <= '\uFAFF') ||
        (c >= '\u3040' && c <= '\u30FF');

    private static bool IsCjkOrFullwidthPunct(char c) =>
        IsCjkChar(c) ||
        (c >= '\u3001' && c <= '\u303F') ||
        (c >= '\uFF01' && c <= '\uFF60');

    private static string SanitizeSingleLine(string? text)
    {
        if (string.IsNullOrEmpty(text))
            return "";
        return text
            .Replace("\r\n", " ", StringComparison.Ordinal)
            .Replace('\r', ' ')
            .Replace('\n', ' ')
            .TrimEnd();
    }

    private static List<(int OldIdx, int NewIdx)> ComputeMatchedPairs(string oldText, string newText)
    {
        var m = oldText.Length;
        var n = newText.Length;

        var prefix = 0;
        var minLen = Math.Min(m, n);
        while (prefix < minLen && oldText[prefix] == newText[prefix])
            prefix++;

        var suffix = 0;
        while (suffix < (minLen - prefix) && oldText[m - 1 - suffix] == newText[n - 1 - suffix])
            suffix++;

        var pairs = new List<(int OldIdx, int NewIdx)>(minLen);
        for (var i = 0; i < prefix; i++)
            pairs.Add((i, i));

        var midOldLen = m - prefix - suffix;
        var midNewLen = n - prefix - suffix;

        if (midOldLen > 0 && midNewLen > 0 && midOldLen * midNewLen <= 65536)
        {
            var dp = new int[midOldLen + 1, midNewLen + 1];
            for (var i = midOldLen - 1; i >= 0; i--)
            {
                for (var j = midNewLen - 1; j >= 0; j--)
                {
                    dp[i, j] = oldText[prefix + i] == newText[prefix + j]
                        ? dp[i + 1, j + 1] + 1
                        : Math.Max(dp[i + 1, j], dp[i, j + 1]);
                }
            }

            var oi = 0;
            var nj = 0;
            while (oi < midOldLen && nj < midNewLen)
            {
                if (oldText[prefix + oi] == newText[prefix + nj])
                {
                    pairs.Add((prefix + oi, prefix + nj));
                    oi++;
                    nj++;
                }
                else if (dp[oi + 1, nj] >= dp[oi, nj + 1])
                {
                    oi++;
                }
                else
                {
                    nj++;
                }
            }
        }

        for (var i = 0; i < suffix; i++)
            pairs.Add((m - suffix + i, n - suffix + i));

        return pairs;
    }

    private static int MapIndexThroughAnchors(
        int oldPos,
        bool beforeChar,
        int oldLen,
        int newLen,
        List<(int OldIdx, int NewIdx)> anchors)
    {
        // Sentinel boundaries: (-1, -1) to (oldLen, newLen)
        var prevOld = -1;
        var prevNew = -1;

        for (var k = 0; k <= anchors.Count; k++)
        {
            var currOld = k < anchors.Count ? anchors[k].OldIdx : oldLen;
            var currNew = k < anchors.Count ? anchors[k].NewIdx : newLen;

            if (oldPos == currOld && k < anchors.Count)
            {
                // If pure insertion happened right at line start before a BeforeChar pickup chord ([^Em]给 -> [^Em]噢 给),
                // keep BeforeChar at 0 only if it was an opening empty-beat chord at index 0; otherwise stay glued to the matched character.
                if (beforeChar && oldPos == 0 && prevOld == -1 && currNew > 0)
                    return 0;
                return currNew;
            }

            if (oldPos < currOld)
            {
                // oldPos falls inside unmatched span (prevOld + 1 .. currOld - 1) -> mapped to (prevNew + 1 .. currNew - 1)
                var oldSpanStart = prevOld + 1;
                var oldSpanLen = currOld - oldSpanStart;
                var newSpanStart = prevNew + 1;
                var newSpanLen = currNew - newSpanStart;

                if (newSpanLen <= 0)
                    return Math.Clamp(newSpanStart, 0, newLen);
                if (oldSpanLen <= 0)
                    return Math.Clamp(newSpanStart, 0, newLen);

                var ratio = oldSpanLen <= 1 ? 0.0 : (double)(oldPos - oldSpanStart) / (oldSpanLen - 1);
                var mapped = newSpanStart + (int)Math.Round(ratio * (newSpanLen - 1), MidpointRounding.AwayFromZero);
                return Math.Clamp(mapped, 0, newLen);
            }

            prevOld = currOld;
            prevNew = currNew;
        }

        return Math.Clamp(oldPos, 0, newLen);
    }

    private static void DeduplicateAnchors(List<ChordPlacement> chords)
    {
        for (var i = chords.Count - 1; i > 0; i--)
        {
            var curr = chords[i];
            var prev = chords[i - 1];
            if (curr.Position == prev.Position && curr.BeforeChar == prev.BeforeChar)
                chords.RemoveAt(i);
        }
    }

    private static (string Left, string Right) SplitByHalfCells(string text, int targetHalfCells)
    {
        if (string.IsNullOrEmpty(text) || targetHalfCells <= 0)
            return ("", text ?? "");

        var acc = 0;
        var splitCharIdx = text.Length;
        var enumerator = StringInfo.GetTextElementEnumerator(text);
        while (enumerator.MoveNext())
        {
            if (acc >= targetHalfCells)
            {
                splitCharIdx = enumerator.ElementIndex;
                break;
            }
            acc += PartAnalyzer.GetHalfCellUnits(enumerator.GetTextElement());
        }

        return (text[..splitCharIdx], text[splitCharIdx..]);
    }
}
