namespace Xianpu.Desktop;

internal readonly record struct PracticeBarVisit(int BarIndex, int StartMs, int EndMs);

internal readonly record struct PracticeBarLoop(double StartSeconds, double EndSeconds, int Pass, int PassCount)
{
    public static PracticeBarVisit[] BuildVisits(IReadOnlyList<int> startSteps,
        IReadOnlyList<TabScheduledPlayhead> timeline, int totalMs)
    {
        var visits = new List<PracticeBarVisit>(startSteps.Count);
        for (var i = 0; i < startSteps.Count; i++)
        {
            var start = startSteps[i];
            var end = i + 1 < startSteps.Count ? startSteps[i + 1] : timeline.Count;
            if (start >= end)
                continue;
            var entry = timeline[start];
            visits.Add(new(entry.BarIndex, entry.OffsetMs, end < timeline.Count ? timeline[end].OffsetMs : totalMs));
        }
        return visits.ToArray();
    }

    public static PracticeBarLoop? Find(IReadOnlyList<PracticeBarVisit> visits, int first, int last,
        double offset, double position, double duration)
    {
        var passCount = visits.Count(visit => visit.BarIndex == first);
        var pass = 0;
        var bestDistance = double.PositiveInfinity;
        PracticeBarLoop? best = null;
        for (var i = 0; i < visits.Count; i++)
        {
            if (visits[i].BarIndex != first)
                continue;
            pass++;
            var endIndex = FindContinuousEnd(visits, i, first, last);
            if (endIndex < 0)
                continue;

            var rawStart = offset + visits[i].StartMs / 1000.0;
            var end = offset + visits[endIndex].EndMs / 1000.0;
            if (end <= 0.05 || end > duration + 0.002)
                continue;
            var start = Math.Max(0.0, rawStart);
            end = Math.Min(duration, end);
            if (end - start <= 0.05)
                continue;
            var distance = Math.Max(0, Math.Max(start - position, position - end));
            if (distance < bestDistance || (distance == bestDistance && best is { } current &&
                Math.Abs(start - position) < Math.Abs(current.StartSeconds - position)))
            {
                bestDistance = distance;
                best = new(start, end, pass, passCount);
            }
        }
        return best;
    }

    public static (int First, int Last)? Restore(IReadOnlyList<PracticeBarVisit> visits, double offset, double a, double b)
    {
        for (var i = 0; i < visits.Count; i++)
        {
            var first = visits[i].BarIndex;
            var expectedA = Math.Max(0.0, offset + visits[i].StartMs / 1000.0);
            if (Math.Abs(expectedA - a) > 0.002)
                continue;

            for (var j = i; j < visits.Count; j++)
            {
                if (Math.Abs(offset + visits[j].EndMs / 1000.0 - b) > 0.002)
                    continue;
                var last = visits[j].BarIndex;
                if (FindContinuousEnd(visits, i, first, last) == j)
                    return (first, last);
            }
        }
        return null;
    }

    private static int FindContinuousEnd(IReadOnlyList<PracticeBarVisit> visits, int startIndex, int first, int last)
    {
        if (last < first)
            return -1;
        var seen = new HashSet<int>();
        for (var i = startIndex; i < visits.Count; i++)
        {
            var bar = visits[i].BarIndex;
            if (bar < first || bar > last)
                break;
            seen.Add(bar);
            if (bar == last && seen.Count == last - first + 1)
                return i;
        }
        return -1;
    }
}
