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

    [Fact]
    public void PlayheadFollowScrollPositionsActiveRowInTopSightReadingZone()
    {
        var section = new TabSection
        {
            TimeSignature = "4/4",
            Bars = Enumerable.Range(0, 12).Select(_ => new TabBar { ColumnCount = 8 }).ToList()
        };

        Assert.True(TabPainter.TryGetBarRowVerticalBand(section, 700, 0, out var row0, out var top0, out var h0));
        Assert.True(TabPainter.TryGetBarRowVerticalBand(section, 700, 11, out var rowLast, out var topLast, out var hLast));
        Assert.Equal(0, row0);
        Assert.True(rowLast > row0);
        Assert.True(topLast > top0);
        Assert.True(h0 > 60 && hLast > 60);

        // Row at Y=460 in an 800px viewport (row height 140px) scrolls to place it near ~128px from top (1st–2nd row)
        var target = MainWindow.ComputeTabPlayheadFollowScrollTarget(
            rowTopInViewer: 460,
            rowHeightInViewer: 140,
            currentOffset: 0,
            viewportHeight: 800,
            scrollableHeight: 1200,
            recentlyManuallyScrolled: false);
        Assert.NotNull(target);
        Assert.InRange(target!.Value, 320, 350);

        // Respect manual wheel peek while the active row is still fully visible
        Assert.Null(MainWindow.ComputeTabPlayheadFollowScrollTarget(
            rowTopInViewer: 460,
            rowHeightInViewer: 140,
            currentOffset: 0,
            viewportHeight: 800,
            scrollableHeight: 1200,
            recentlyManuallyScrolled: true));

        // Even after manual scroll, resume following once the active row moves below viewport
        Assert.NotNull(MainWindow.ComputeTabPlayheadFollowScrollTarget(
            rowTopInViewer: 740,
            rowHeightInViewer: 140,
            currentOffset: 0,
            viewportHeight: 800,
            scrollableHeight: 1200,
            recentlyManuallyScrolled: true));
    }

    private static PracticeBarVisit[] BuildVisits(TabSection section)
    {
        var barStarts = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], 0, barStarts);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 75);
        return PracticeBarLoop.BuildVisits(barStarts, timeline, total);
    }
}
