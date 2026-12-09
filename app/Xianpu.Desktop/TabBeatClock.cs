namespace Xianpu.Desktop;

internal readonly record struct TabBeat(long Index, int Beat, int BeatsPerBar, double StartMs, double EndMs);

/// <summary>Reads metronome beats from the same expanded bar boundaries as the TAB playhead.</summary>
internal sealed class TabBeatClock
{
    private readonly record struct Bar(double StartMs, int Beats, int PickupBeatOffset, long FirstBeat,
        double FirstBeatMs, double BeatLengthMs);
    private readonly Bar[] _bars;

    public TabBeatClock(TabSection section, IReadOnlyList<PracticeBarVisit> visits)
    {
        _bars = new Bar[visits.Count];
        long firstBeat = 0;
        for (var i = 0; i < visits.Count; i++)
        {
            var visit = visits[i];
            TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(section, visit.BarIndex), out var top, out var bottom);
            var beats = int.Parse(top, System.Globalization.CultureInfo.InvariantCulture);
            var denominator = int.Parse(bottom, System.Globalization.CultureInfo.InvariantCulture);
            var actualBeats = TabPainter.GetQuarterBeatsPerBar(section, visit.BarIndex) * denominator / 4;
            var count = (int)Math.Ceiling(actualBeats);
            var beatLength = (visit.EndMs - visit.StartMs) / actualBeats;
            var firstBeatMs = visit.EndMs - (count - 1) * beatLength;
            _bars[i] = new(visit.StartMs, beats, beats - count, firstBeat, firstBeatMs, beatLength);
            firstBeat += count;
        }
    }

    public TabBeat At(double positionMs)
    {
        positionMs = Math.Max(0, positionMs);
        var lo = 0;
        var hi = _bars.Length - 1;
        while (lo < hi)
        {
            var mid = (lo + hi + 1) / 2;
            if (_bars[mid].StartMs <= positionMs)
                lo = mid;
            else
                hi = mid - 1;
        }

        var bar = _bars[lo];
        if (positionMs < bar.FirstBeatMs)
            return new(bar.FirstBeat, bar.PickupBeatOffset + 1, bar.Beats, bar.StartMs, bar.FirstBeatMs);
        var afterFirst = (long)Math.Floor((positionMs - bar.FirstBeatMs) / bar.BeatLengthMs + 1e-9);
        var beatIndex = afterFirst + 1;
        var start = bar.FirstBeatMs + afterFirst * bar.BeatLengthMs;
        return new(bar.FirstBeat + beatIndex, (int)((bar.PickupBeatOffset + beatIndex) % bar.Beats) + 1,
            bar.Beats, start, start + bar.BeatLengthMs);
    }
}
