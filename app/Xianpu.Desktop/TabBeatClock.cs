namespace Xianpu.Desktop;

internal readonly record struct TabBeat(long Index, int Beat, int BeatsPerBar, double StartMs, double EndMs);

/// <summary>Reads metronome beats from the same expanded bar boundaries as the TAB playhead.</summary>
internal sealed class TabBeatClock
{
    private readonly record struct Bar(double StartMs, double EndMs, int Beats, long FirstBeat);
    private readonly Bar[] _bars;

    public TabBeatClock(TabSection section, IReadOnlyList<PracticeBarVisit> visits)
    {
        _bars = new Bar[visits.Count];
        long firstBeat = 0;
        for (var i = 0; i < visits.Count; i++)
        {
            var visit = visits[i];
            TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(section, visit.BarIndex), out var top, out _);
            var beats = int.Parse(top, System.Globalization.CultureInfo.InvariantCulture);
            _bars[i] = new(visit.StartMs, visit.EndMs, beats, firstBeat);
            firstBeat += beats;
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
        var length = (bar.EndMs - bar.StartMs) / bar.Beats;
        var beatIndex = Math.Max(0L, (long)Math.Floor((positionMs - bar.StartMs) / length + 1e-9));
        return new(bar.FirstBeat + beatIndex, (int)(beatIndex % bar.Beats) + 1, bar.Beats,
            bar.StartMs + beatIndex * length, bar.StartMs + (beatIndex + 1) * length);
    }
}
