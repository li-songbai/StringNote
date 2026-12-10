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

    [Fact]
    public void NegativeSyncOffsetClampsPartialFirstBarAndFindsFirstSoundingNote()
    {
        var section = new TabSection
        {
            TimeSignature = "4/4",
            Bars =
            [
                new TabBar
                {
                    ColumnCount = 8,
                    ColumnMetas =
                    [
                        new TabColumnMeta { Column = 0, Duration = TabDuration.Half, IsRest = true },
                        new TabColumnMeta { Column = 4, Duration = TabDuration.Quarter, IsRest = true },
                        new TabColumnMeta { Column = 6, Duration = TabDuration.Quarter }
                    ],
                    Notes =
                    [
                        new TabNote { Column = 6, StringIndex = 3, Fret = "6" }
                    ]
                },
                new TabBar
                {
                    ColumnCount = 8,
                    Notes =
                    [
                        new TabNote { Column = 0, StringIndex = 2, Fret = "5" }
                    ]
                }
            ]
        };

        var barStarts = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], 0, barStarts);
        var (timeline, totalMs, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 75);
        var visits = PracticeBarLoop.BuildVisits(barStarts, timeline, totalMs);

        // At 75 BPM (800ms/beat), 3 beats of rest -> first sounding note starts at 2400ms
        Assert.Equal(2400, MainWindow.FindFirstSoundingNoteOffsetMs(steps, timeline));

        // Negative offset -1.6s: bar 0 (0..3.2s) maps to [0.0..1.6s], bar 1 (3.2..6.4s) maps to [1.6..4.8s]
        var bar0Loop = Assert.IsType<PracticeBarLoop>(PracticeBarLoop.Find(visits, 0, 0, -1.6, 0.5, 20));
        Assert.Equal(0.0, bar0Loop.StartSeconds, 6);
        Assert.Equal(1.6, bar0Loop.EndSeconds, 6);
        Assert.Equal((0, 0), PracticeBarLoop.Restore(visits, -1.6, bar0Loop.StartSeconds, bar0Loop.EndSeconds));

        var bar1Loop = Assert.IsType<PracticeBarLoop>(PracticeBarLoop.Find(visits, 1, 1, -1.6, 2.0, 20));
        Assert.Equal(1.6, bar1Loop.StartSeconds, 6);
        Assert.Equal(4.8, bar1Loop.EndSeconds, 6);

        Assert.Equal("对齐 0.00s", MainWindow.FormatPracticeSyncOffsetLabel(0.0));
        Assert.Equal("对齐 +0.34s", MainWindow.FormatPracticeSyncOffsetLabel(0.34));
        Assert.Equal("对齐 -1.86s", MainWindow.FormatPracticeSyncOffsetLabel(-1.86));
    }

    private static PracticeBarVisit[] BuildVisits(TabSection section)
    {
        var barStarts = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], 0, barStarts);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 75);
        return PracticeBarLoop.BuildVisits(barStarts, timeline, total);
    }
}
