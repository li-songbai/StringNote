using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class PracticeBarLoopTests
{
    [Fact]
    public void WholeBarsUseNativeBpmAndIncludeTheEndOfTheLastBar()
    {
        var visits = BuildVisits(new TabSection
        {
            TimeSignature = "4/4",
            Bars = [new(), new(), new(), new()]
        });

        var loop = Assert.IsType<PracticeBarLoop>(PracticeBarLoop.Find(visits, 1, 2, 2, 0, 30));
        Assert.Equal(5.2, loop.StartSeconds, 6);
        Assert.Equal(11.6, loop.EndSeconds, 6);
        Assert.Equal((1, 2), PracticeBarLoop.Restore(visits, 2, loop.StartSeconds, loop.EndSeconds));
        Assert.Null(PracticeBarLoop.Find(visits, 1, 2, 2, 0, 11));
    }

    [Fact]
    public void ARepeatedSingleBarCanSelectItsSecondVisit()
    {
        var visits = BuildVisits(new TabSection
        {
            TimeSignature = "4/4",
            Bars = [new() { RepeatStart = true, RepeatEnd = true }, new()]
        });

        var second = Assert.IsType<PracticeBarLoop>(PracticeBarLoop.Find(visits, 0, 0, 1, 5, 20));
        Assert.Equal(2, second.Pass);
        Assert.Equal(2, second.PassCount);
        Assert.Equal(4.2, second.StartSeconds, 6);
        Assert.Equal(7.4, second.EndSeconds, 6);
        Assert.Equal((0, 0), PracticeBarLoop.Restore(visits, 1, second.StartSeconds, second.EndSeconds));
    }

    [Fact]
    public void SelectionRejectsAnUnselectedBarBetweenAlternateEndings()
    {
        PracticeBarVisit[] visits = [new(0, 0, 3200), new(1, 3200, 6400),
            new(0, 6400, 9600), new(2, 9600, 12800)];
        Assert.Null(PracticeBarLoop.Find(visits, 1, 2, 0, 0, 20));
    }

    private static PracticeBarVisit[] BuildVisits(TabSection section)
    {
        var barStarts = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], 0, barStarts);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 75);
        return PracticeBarLoop.BuildVisits(barStarts, timeline, total);
    }
}
