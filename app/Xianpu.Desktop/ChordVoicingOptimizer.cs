namespace Xianpu.Desktop;

public sealed record VoicingOptimizationResult(
    int TotalChords,
    int ChangedCount,
    double BeforeAvgFretShift,
    double AfterAvgFretShift);

/// <summary>
/// Context-aware chord voicing optimizer using Viterbi dynamic programming.
/// Jointly minimizes per-chord playability cost (open/low CAGED preference, minimal stretch/barre)
/// and adjacent chord transition cost (fret-hand shift distance, shared barre/anchor fingers, voice leading).
/// </summary>
public static class ChordVoicingOptimizer
{
    private static readonly int[] OpenMidi = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4

    private readonly record struct ChordSlot(
        ChordPlacement Placement,
        int LineIndex,
        IReadOnlyList<ChordShape> Candidates);

    public static VoicingOptimizationResult OptimizeSong(SongModel? song, int maxCandidatesPerChord = 6, bool unifySameChordName = true)
    {
        if (song is null || song.Lines.Count == 0)
            return new VoicingOptimizationResult(0, 0, 0, 0);

        var slots = new List<ChordSlot>();
        for (var lineIdx = 0; lineIdx < song.Lines.Count; lineIdx++)
        {
            var line = song.Lines[lineIdx];
            if (line.IsReferenceLine || line.Chords.Count == 0)
                continue;

            var ordered = line.Chords
                .OrderBy(c => c.Position)
                .ThenBy(c => c.BeforeChar ? 0 : 1)
                .ToList();

            foreach (var chord in ordered)
            {
                if (string.IsNullOrWhiteSpace(chord.Name))
                    continue;

                var candidates = GetOptimizedCandidates(chord.Name, maxCandidatesPerChord);
                if (candidates.Count == 0)
                    continue;

                slots.Add(new ChordSlot(chord, lineIdx, candidates));
            }
        }

        if (slots.Count == 0)
            return new VoicingOptimizationResult(0, 0, 0, 0);

        var beforeShapes = slots
            .Select(s => (
                Shape: ChordCatalog.Resolve(s.Placement.ShapeId, s.Placement.Name),
                s.LineIndex))
            .ToList();
        var beforeShift = ComputeAverageFretShift(beforeShapes);

        var n = slots.Count;
        var dp = new double[n][];
        var back = new int[n][];

        // Initialize first chord
        var firstCount = slots[0].Candidates.Count;
        dp[0] = new double[firstCount];
        back[0] = new int[firstCount];
        for (var c = 0; c < firstCount; c++)
        {
            dp[0][c] = PlayabilityCost(slots[0].Candidates[c], c);
            back[0][c] = -1;
        }

        // Forward pass (Viterbi DP)
        for (var i = 1; i < n; i++)
        {
            var curCands = slots[i].Candidates;
            var prevCands = slots[i - 1].Candidates;
            var sameLine = slots[i].LineIndex == slots[i - 1].LineIndex;

            dp[i] = new double[curCands.Count];
            back[i] = new int[curCands.Count];

            for (var c = 0; c < curCands.Count; c++)
            {
                var curShape = curCands[c];
                var playCost = PlayabilityCost(curShape, c);
                var bestTotal = double.PositiveInfinity;
                var bestPrev = 0;

                for (var p = 0; p < prevCands.Count; p++)
                {
                    var transCost = TransitionCost(prevCands[p], curShape, sameLine);
                    var total = dp[i - 1][p] + transCost + playCost;
                    if (total < bestTotal)
                    {
                        bestTotal = total;
                        bestPrev = p;
                    }
                }

                dp[i][c] = bestTotal;
                back[i][c] = bestPrev;
            }
        }

        // Backtrack optimal path
        var chosenIndices = new int[n];
        var bestLast = 0;
        var bestLastCost = double.PositiveInfinity;
        for (var c = 0; c < dp[n - 1].Length; c++)
        {
            if (dp[n - 1][c] < bestLastCost)
            {
                bestLastCost = dp[n - 1][c];
                bestLast = c;
            }
        }

        chosenIndices[n - 1] = bestLast;
        for (var i = n - 1; i >= 1; i--)
            chosenIndices[i - 1] = back[i][chosenIndices[i]];

        // Unify repeated occurrences of the same chord symbol to one globally optimal voicing
        // so a song never splits e.g. A9 into two contradictory shapes across adjacent lines.
        if (unifySameChordName && n > 1)
        {
            var groups = new Dictionary<string, List<int>>(StringComparer.OrdinalIgnoreCase);
            for (var i = 0; i < n; i++)
            {
                var key = ChordCatalog.NormalizeChordName(slots[i].Placement.Name);
                if (!groups.TryGetValue(key, out var list))
                {
                    list = [];
                    groups[key] = list;
                }
                list.Add(i);
            }

            foreach (var group in groups.Values)
            {
                if (group.Count < 2) continue;
                var firstId = slots[group[0]].Candidates[chosenIndices[group[0]]].Id;
                var allSame = group.All(idx => string.Equals(slots[idx].Candidates[chosenIndices[idx]].Id, firstId, StringComparison.OrdinalIgnoreCase));
                if (allSame) continue;

                var cands = slots[group[0]].Candidates;
                var groupSet = new HashSet<int>(group);
                var bestCandIdx = 0;
                var bestGroupScore = double.PositiveInfinity;

                for (var c = 0; c < cands.Count; c++)
                {
                    var cand = cands[c];
                    var score = 0.0;
                    foreach (var i in group)
                    {
                        score += PlayabilityCost(cand, c);
                        if (i > 0 && !groupSet.Contains(i - 1))
                        {
                            var prevShape = slots[i - 1].Candidates[chosenIndices[i - 1]];
                            score += TransitionCost(prevShape, cand, slots[i].LineIndex == slots[i - 1].LineIndex);
                        }
                        if (i + 1 < n && !groupSet.Contains(i + 1))
                        {
                            var nextShape = slots[i + 1].Candidates[chosenIndices[i + 1]];
                            score += TransitionCost(cand, nextShape, slots[i + 1].LineIndex == slots[i].LineIndex);
                        }
                    }

                    if (score < bestGroupScore)
                    {
                        bestGroupScore = score;
                        bestCandIdx = c;
                    }
                }

                var winningId = cands[bestCandIdx].Id;
                foreach (var i in group)
                {
                    var matchIdx = -1;
                    for (var c = 0; c < slots[i].Candidates.Count; c++)
                    {
                        if (string.Equals(slots[i].Candidates[c].Id, winningId, StringComparison.OrdinalIgnoreCase))
                        {
                            matchIdx = c;
                            break;
                        }
                    }
                    if (matchIdx >= 0)
                        chosenIndices[i] = matchIdx;
                }
            }
        }

        var changed = 0;
        var afterShapes = new List<(ChordShape? Shape, int LineIndex)>(n);
        for (var i = 0; i < n; i++)
        {
            var chosen = slots[i].Candidates[chosenIndices[i]];
            afterShapes.Add((chosen, slots[i].LineIndex));
            var beforeId = beforeShapes[i].Shape?.Id;
            if (!string.Equals(beforeId, chosen.Id, StringComparison.OrdinalIgnoreCase))
                changed++;
            slots[i].Placement.ShapeId = chosen.Id;
        }

        var afterShift = ComputeAverageFretShift(afterShapes);
        return new VoicingOptimizationResult(n, changed, beforeShift, afterShift);
    }

    /// <summary>
    /// Computes the optimal sequence of voicings for a plain list of chord symbols (useful for previews &amp; tests).
    /// </summary>
    public static IReadOnlyList<ChordShape> OptimizeChordSequence(IReadOnlyList<string> chordNames, int maxCandidatesPerChord = 6)
    {
        if (chordNames is null || chordNames.Count == 0)
            return [];

        var song = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = new string(' ', chordNames.Count),
                    Chords = chordNames.Select((name, idx) => new ChordPlacement
                    {
                        Position = idx,
                        Name = ChordCatalog.NormalizeChordName(name)
                    }).ToList()
                }
            ]
        };

        OptimizeSong(song, maxCandidatesPerChord);
        return song.Lines[0].Chords
            .Select(c => ChordCatalog.ByShapeId(c.ShapeId) ?? ChordCatalog.ByName(c.Name))
            .Where(s => s is not null)
            .Cast<ChordShape>()
            .ToList();
    }

    private static IReadOnlyList<ChordShape> GetOptimizedCandidates(string chordName, int maxCandidates)
    {
        var normalized = ChordCatalog.NormalizeChordName(chordName);
        if (string.IsNullOrWhiteSpace(normalized))
            return [];

        // Respect explicit user custom chord shapes first
        if (ChordCatalog.HasCustomShape(normalized))
        {
            var custom = ChordCatalog.ByName(normalized);
            if (custom is not null)
                return [custom];
        }

        return ChordCatalog.GetCandidates(normalized, Math.Max(2, maxCandidates));
    }

    internal static double PlayabilityCost(ChordShape shape, int candidateIndex)
    {
        var (anchor, minFret, maxFret, openCount, soundingCount, lowestFret) = AnalyzeShape(shape);
        var span = minFret > 0 ? maxFret - minFret : 0;
        var isDerived = shape.Label.StartsWith("推导", StringComparison.Ordinal);
        var isEasyOpen = !isDerived &&
                         string.Equals(shape.Type, "open", StringComparison.OrdinalIgnoreCase) &&
                         shape.Barre is null &&
                         maxFret <= 3 &&
                         span <= 2;

        var cost = candidateIndex * 1.15;
        cost += isEasyOpen ? -2.4 : (anchor * 0.42);
        cost += shape.Barre is not null ? 1.0 : 0.0;
        cost += span * 0.85;

        // Strongly penalize painful low-fret 4-fret stretches (e.g. frets 1-4 reverse-claw [x,4,2,1,2,0])
        if (minFret == 1 && span >= 3)
            cost += 6.5;
        else if (minFret == 2 && span >= 3)
            cost += 3.0;

        // Penalize reverse-claw shapes where the lowest bass string sits on the highest fret (e.g. C#m7 [x,4,2,4,0,0])
        if (lowestFret == maxFret && span >= 3)
            cost += 5.5;
        else if (lowestFret == maxFret && span >= 2 && maxFret >= 4)
            cost += 4.2;

        // Strongly penalize awkward high-fret voicings mixed with open strings (e.g. frets 4-5 + open strings)
        if (openCount > 0 && minFret >= 4)
            cost += (minFret - 2) * 3.0;

        // Prefer curated built-in & textbook CAGED shapes over ad-hoc solver derivations
        if (isDerived)
            cost += 2.2;

        if (soundingCount < 4)
            cost += 1.5;
        if (!isDerived && openCount >= 2 && shape.Barre is null && span <= 2)
            cost -= 0.6;

        return cost;
    }

    internal static double TransitionCost(ChordShape prev, ChordShape next, bool sameLine)
    {
        var weight = sameLine ? 1.0 : 0.65;

        // Identical chord repeated consecutively: strongly keep the same voicing
        if (string.Equals(prev.Name, next.Name, StringComparison.OrdinalIgnoreCase))
        {
            return string.Equals(prev.Id, next.Id, StringComparison.OrdinalIgnoreCase)
                ? 0.0
                : 6.0 * weight;
        }

        var (prevAnchor, _, prevMax, prevOpen, _, _) = AnalyzeShape(prev);
        var (nextAnchor, _, nextMax, nextOpen, _, _) = AnalyzeShape(next);

        var fretShift = Math.Abs(nextAnchor - prevAnchor);
        var cost = fretShift * 1.35;

        // Extra penalty for large neck leaps (>= 5 frets)
        if (fretShift >= 5.0)
            cost += (fretShift - 4.0) * 1.1;

        // Huge real-world smoothness bonus: same barre fret pivot (e.g. F#7 2 -> Bm7 2, G#m 4 -> C#m 4)
        // or smooth 1-2 fret parallel barre glide (e.g. C#m7 4 -> F#7 2 -> Bm7 2)
        if (prev.Barre is { } pb && next.Barre is { } nb)
        {
            if (pb.Fret == nb.Fret)
                cost -= 3.2;
            else if (Math.Abs(pb.Fret - nb.Fret) <= 2)
                cost -= 1.0;
        }

        // Shared finger / anchor note bonus (same string & same non-zero fret)
        var sharedFretted = 0;
        for (var s = 0; s < 6; s++)
        {
            if (prev.Frets[s] is > 0 and var pf && next.Frets[s] == pf)
                sharedFretted++;
        }
        cost -= Math.Min(3, sharedFretted) * 0.75;

        // Smooth open-to-open transitions in first position
        if (prevOpen >= 1 && nextOpen >= 1 && prevMax <= 3 && nextMax <= 3 && prev.Barre is null && next.Barre is null)
            cost = Math.Min(cost, 0.8);

        // Mild top-voice (melody) smoothness so highest sounding note doesn't jump wildly
        var prevTop = GetHighestMidi(prev);
        var nextTop = GetHighestMidi(next);
        if (prevTop > 0 && nextTop > 0)
        {
            var topJump = Math.Abs(nextTop - prevTop);
            if (topJump > 4)
                cost += (topJump - 4) * 0.16;
        }

        // Floor transition cost slightly below zero only for genuine anchor/barre pivots
        return Math.Max(-3.5, cost) * weight;
    }

    internal static double GetAnchorFret(ChordShape shape) => AnalyzeShape(shape).AnchorFret;

    private static (double AnchorFret, int MinFret, int MaxFret, int OpenCount, int SoundingCount, int LowestFret) AnalyzeShape(ChordShape shape)
    {
        var minFret = 99;
        var maxFret = 0;
        var openCount = 0;
        var soundingCount = 0;
        var lowestFret = -1;

        for (var s = 0; s < 6; s++)
        {
            if (shape.Frets[s] is not { } f) continue;
            if (lowestFret < 0) lowestFret = f;
            soundingCount++;
            if (f == 0)
            {
                openCount++;
            }
            else
            {
                if (f < minFret) minFret = f;
                if (f > maxFret) maxFret = f;
            }
        }

        if (minFret == 99)
            minFret = 0;

        double anchor;
        if (openCount >= 2 && maxFret <= 3 && shape.Barre is null)
            anchor = 1.0;
        else if (shape.Barre is { } barre)
            anchor = barre.Fret;
        else if (minFret > 0)
            anchor = minFret;
        else
            anchor = 1.0;

        return (anchor, minFret, maxFret, openCount, soundingCount, lowestFret);
    }

    private static int GetHighestMidi(ChordShape shape)
    {
        var highest = -1;
        for (var s = 0; s < 6; s++)
        {
            if (shape.Frets[s] is not { } f) continue;
            var midi = OpenMidi[s] + f;
            if (midi > highest) highest = midi;
        }
        return highest;
    }

    private static double ComputeAverageFretShift(IReadOnlyList<(ChordShape? Shape, int LineIndex)> items)
    {
        if (items.Count < 2)
            return 0.0;

        var totalShift = 0.0;
        var pairs = 0;
        for (var i = 1; i < items.Count; i++)
        {
            if (items[i - 1].Shape is not { } prev || items[i].Shape is not { } next)
                continue;
            if (items[i].LineIndex != items[i - 1].LineIndex)
                continue;
            totalShift += Math.Abs(GetAnchorFret(next) - GetAnchorFret(prev));
            pairs++;
        }

        return pairs == 0 ? 0.0 : totalShift / pairs;
    }
}
