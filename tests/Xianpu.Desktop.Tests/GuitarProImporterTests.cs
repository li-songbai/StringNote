using System.IO;
using AlphaTab.Exporter;
using AlphaTab.Importer;
using NAudio.Wave;
using Xunit;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop.Tests;

public sealed class GuitarProImporterTests
{
    [Fact]
    public void SectionLabelsAndExactBendsSurviveImportAuditionAndSharing()
    {
        var score = ScoreLoader.LoadAlphaTex(". :4 0.6 2.6 3.6 1.1", null);
        score.Tracks[0].PlaybackInfo.Program = 29;
        score.MasterBars[0].Section = new AlphaTab.Model.Section { Text = " 间奏 Solo " };
        var sourceNote = score.Tracks[0].Staves[0].Bars[0].Voices[0].Beats[0].Notes[0];
        sourceNote.AddBendPoint(new AlphaTab.Model.BendPoint(0, 0));
        sourceNote.AddBendPoint(new AlphaTab.Model.BendPoint(30, 5));
        sourceNote.AddBendPoint(new AlphaTab.Model.BendPoint(60, 2));
        TabBendPoint[] expected = [new(0, 0), new(0.5, 2.5), new(1, 1)];

        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var song = GuitarProImporter.ConvertTrack(score, track, "测试曲").Song;
        LibraryStore.NormalizeSong(song);
        var section = Assert.Single(song.TabSections);
        var bar = Assert.Single(section.Bars);
        Assert.Equal("间奏 Solo", bar.Marker);
        Assert.Equal(expected, bar.Notes[0].BendCurve);
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
        Assert.Equal(expected, Assert.Single(steps[0].DetailedNotes!).BendCurve);
        Assert.Equal(1.25, SoundFontGuitarEngine.InterpolateBend(expected, 0.25));
        Assert.Equal(1.75, SoundFontGuitarEngine.InterpolateBend(expected, 0.75));

        section.Bars.Add(bar.Clone());
        var envelope = ScoreShareCodec.EncodeSongPayloadV2(song);
        Assert.True(ScoreShareCodec.TryDecodeSongPayloadV2(envelope, out var decoded, out var error), error);
        Assert.Collection(Assert.Single(decoded!.TabSections).Bars, CheckBar, CheckBar);

        void CheckBar(TabBar sharedBar)
        {
            Assert.Equal("间奏 Solo", sharedBar.Marker);
            Assert.Equal(expected, sharedBar.Notes[0].BendCurve);
        }
    }

    [Fact]
    public void TabAuditionKeepsBendingAcrossATieWithoutAnotherAttack()
    {
        var section = new TabSection
        {
            Bars =
            [
                new TabBar
                {
                    ColumnCount = 8,
                    Notes =
                    [
                        new TabNote { Column = 0, StringIndex = 0, Fret = "5", LinkToNext = TabLinkKind.Tie },
                        new TabNote { Column = 2, StringIndex = 0, Fret = "5", BendCurve = [new(0, 0), new(0.25, 2.5), new(1, 2.5)] }
                    ],
                    ColumnMetas =
                    [
                        new TabColumnMeta { Column = 0, Duration = TabDuration.Quarter },
                        new TabColumnMeta { Column = 2, Duration = TabDuration.Quarter }
                    ]
                }
            ]
        };
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
        Assert.Single(steps[0].MidiNotes);
        Assert.Empty(steps[1].MidiNotes);
        Assert.Single(steps[1].TiedBends!);

        var wav = GuitarAudioService.SynthesizeTabSectionPlayback(section, steps, 60,
            tone: GuitarToneKind.ElectricClean).WavBytes;
        using var reader = new WaveFileReader(new MemoryStream(wav));
        var sampler = reader.ToSampleProvider();
        var channels = sampler.WaveFormat.Channels;
        var rate = sampler.WaveFormat.SampleRate;
        var buffer = new float[(int)(rate * 1.65) * channels];
        Assert.Equal(buffer.Length, sampler.Read(buffer));
        var early = DetectAt(0.15);
        var bent = DetectAt(1.33);
        Assert.InRange(12 * Math.Log2(bent / early), 2.3, 2.7);

        double DetectAt(double seconds)
        {
            var start = (int)(rate * seconds);
            var samples = Enumerable.Range(start, 2048).Select(i => buffer[i * channels]).ToArray();
            return Assert.IsType<PitchDetectionResult>(PitchDetector.Detect(samples, rate, minRmsThreshold: 0.0001f)).FrequencyHz;
        }
    }

    [Fact]
    public void SixtyFourthNotesRemainDistinctInImportAndPlayback()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 180 . :64 " + string.Join(" ", Enumerable.Repeat("0.6 1.6", 32)), null);
        score.Tracks[0].PlaybackInfo.Program = 29;
        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var imported = GuitarProImporter.ConvertTrack(score, track, "测试曲");
        var section = Assert.Single(imported.Song.TabSections);
        var bar = Assert.Single(section.Bars);
        Assert.Equal(64, bar.ColumnCount);
        Assert.Equal(Enumerable.Range(0, 64), bar.Notes.Select(note => note.Column));
        Assert.All(bar.ColumnMetas, meta => Assert.Equal(TabDuration.SixtyFourth, meta.Duration));
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 180);
        Assert.Equal(1333, total);
        Assert.Equal(64, timeline.Select(step => step.OffsetMs).Distinct().Count());
        var envelope = ScoreShareCodec.EncodeSongPayloadV2(imported.Song);
        Assert.True(ScoreShareCodec.TryDecodeSongPayloadV2(envelope, out var decoded, out var error), error);
        Assert.Equal(64, decoded!.TabSections[0].Bars[0].Notes.Count);
    }

    [Fact]
    public void GuitarProArchiveRoundTripRetainsFretsAndPlaysPastBar64()
    {
        var source = ScoreLoader.LoadAlphaTex(
            "\\title \"验证曲\" \\artist \"弦笺\" \\tempo 72 . " +
            string.Join(" | ", Enumerable.Repeat(":4 0.6 2.6 3.6 1.1", 96)), null);
        source.Tracks[0].PlaybackInfo.Program = 29;
        var path = Path.Combine(Path.GetTempPath(), $"xianpu-gp-{Guid.NewGuid():N}.gp");
        try
        {
            var buffer = new Gp7Exporter().Export(source, new AlphaTab.Settings());
            var bytes = new byte[(int)buffer.Length];
            for (var index = 0; index < bytes.Length; index++)
                bytes[index] = (byte)buffer[index];
            File.WriteAllBytes(path, bytes);
            var score = GuitarProImporter.Load(path);
            var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
            var result = GuitarProImporter.ConvertTrack(score, track, "后备标题");
            var section = Assert.Single(result.Song.TabSections);

            Assert.Equal("验证曲", result.Song.Title);
            Assert.Equal("弦笺", result.Song.Artist);
            Assert.Equal(72, result.Song.Bpm);
            Assert.Equal(96, section.Bars.Count);
            Assert.Equal(384, section.Bars.Sum(bar => bar.Notes.Count));
            Assert.Equal((5, "0"), (section.Bars[0].Notes[0].StringIndex, section.Bars[0].Notes[0].Fret));
            Assert.Equal((0, "1"), (section.Bars[95].Notes[3].StringIndex, section.Bars[95].Notes[3].Fret));
            var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
            Assert.Equal(96, steps.Select(step => step.BarIndex).Distinct().Count());
            Assert.Equal(95, steps[^1].BarIndex);
            Assert.Empty(result.Warnings);
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void MixedMeterImportsAndIsPreservedByTimingMidiAndSharing()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 80 . :4 0.6 2.6 3.6 1.1 | \\ts 2 4 :4 0.6 2.6 | \\ts 4 4 :4 0.6 2.6 3.6 1.1", null);
        score.Tracks[0].PlaybackInfo.Program = 25;
        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var imported = GuitarProImporter.ConvertTrack(score, track, "测试曲");
        var section = Assert.Single(imported.Song.TabSections);
        Assert.Equal("4/4", section.TimeSignature);
        Assert.Equal("2/4", section.Bars[1].TimeSignature);
        Assert.Null(section.Bars[2].TimeSignature);
        Assert.Equal("2/4", section.Clone().Bars[1].TimeSignature);

        var startIndices = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], barStartSteps: startIndices);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 80);
        var visits = PracticeBarLoop.BuildVisits(startIndices, timeline, total);
        Assert.Equal(new[] { 0, 3000, 4500 }, visits.Select(visit => visit.StartMs));
        Assert.Equal(7500, total);
        var clock = new TabBeatClock(section, visits);
        Assert.Equal((2, 2), (clock.At(3750).Beat, clock.At(3750).BeatsPerBar));
        Assert.Equal((1, 4), (clock.At(4500).Beat, clock.At(4500).BeatsPerBar));
        var loop = PracticeBarLoop.Find(visits, 1, 1, 2, 0, 20);
        Assert.Equal((5.0, 6.5), (loop!.Value.StartSeconds, loop.Value.EndSeconds));

        var wav = GuitarAudioService.SynthesizeTabSectionPlayback(section, steps, 80);
        Assert.Equal(total, wav.TotalDurationMs);
        Assert.Equal(timeline.ToArray(), wav.PlayheadTimeline.ToArray());

        using var stream = new MemoryStream(MidiExporter.ExportTabSection(section, 80));
        var midi = new NAudio.Midi.MidiFile(stream, true);
        Assert.Equal(new[] { (0L, 4), (1920L, 2), (2880L, 4) },
            midi.Events[0].OfType<NAudio.Midi.TimeSignatureEvent>().Select(e => (e.AbsoluteTime, e.Numerator)));

        var envelope = ScoreShareCodec.EncodeSongPayloadV2(imported.Song);
        Assert.True(ScoreShareCodec.TryDecodeSongPayloadV2(envelope, out var decoded, out var error), error);
        Assert.Equal("2/4", decoded!.TabSections[0].Bars[1].TimeSignature);
    }

    [Fact]
    public void PickupAndDropDKeepTheirTimingAndPitchesAcrossPlaybackAndSharing()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 80 \\tuning E4 B3 G3 D3 A2 D2 . \\ac :8 0.6 1.6 2.6 | :4 0.6 2.6 3.6 1.1", null);
        score.Tracks[0].PlaybackInfo.Program = 29;
        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var song = GuitarProImporter.ConvertTrack(score, track, "弱起测试").Song;
        var section = Assert.Single(song.TabSections);
        Assert.Equal("4/4", section.TimeSignature);
        Assert.Equal(1440, section.Bars[0].PickupTicks);
        Assert.Equal(new[] { 38, 45, 50, 55, 59, 64 }, section.OpenStringMidi);
        Assert.Equal(new[] { "0", "1", "2" }, section.Bars[0].Notes.Select(note => note.Fret));

        var startIndices = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], barStartSteps: startIndices);
        var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(section, steps, 80);
        var visits = PracticeBarLoop.BuildVisits(startIndices, timeline, total);
        Assert.Equal(new[] { 0, 1125 }, visits.Select(visit => visit.StartMs));
        Assert.Equal(4125, total);
        var clock = new TabBeatClock(section, visits);
        Assert.Equal((3, 0.0, 375.0), (clock.At(0).Beat, clock.At(0).StartMs, clock.At(0).EndMs));
        Assert.Equal(4, clock.At(375).Beat);
        Assert.Equal(1, clock.At(1125).Beat);
        var loop = PracticeBarLoop.Find(visits, 0, 0, 0, 0, 10);
        Assert.Equal((0, 1.125), (loop!.Value.StartSeconds, loop.Value.EndSeconds));

        using var stream = new MemoryStream(MidiExporter.ExportTabSection(section, 80));
        var midi = new NAudio.Midi.MidiFile(stream, true);
        var noteOns = midi.Events[1].OfType<NAudio.Midi.NoteOnEvent>().Where(note => note.Velocity > 0);
        Assert.Equal(new[] { (0L, 38), (240L, 39), (480L, 40), (720L, 38) },
            noteOns.Take(4).Select(note => (note.AbsoluteTime, note.NoteNumber)));

        var json = System.Text.Json.JsonSerializer.Serialize(section.Clone());
        var restored = System.Text.Json.JsonSerializer.Deserialize<TabSection>(json)!;
        Assert.Equal(section.OpenStringMidi, restored.OpenStringMidi);
        Assert.Equal(section.Bars[0].PickupTicks, restored.Bars[0].PickupTicks);
        var envelope = ScoreShareCodec.EncodeSongPayloadV2(song);
        Assert.True(ScoreShareCodec.TryDecodeSongPayloadV2(envelope, out var decoded, out var error), error);
        var shared = Assert.Single(decoded!.TabSections);
        Assert.Equal(section.OpenStringMidi, shared.OpenStringMidi);
        Assert.Equal(section.Bars[0].PickupTicks, shared.Bars[0].PickupTicks);
        Assert.Null(shared.Bars[1].PickupTicks);
    }

    [Fact]
    public void MultiVoiceFingerstyleBarMergesMelodyAndBassWithWarning()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 84 . \\voice :4 5.1 7.1 8.1 7.1 \\voice :2 0.6 3.5", null);
        score.Tracks[0].PlaybackInfo.Program = 25;

        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var imported = GuitarProImporter.ConvertTrack(score, track, "多声部指弹测试");
        var bar = Assert.Single(Assert.Single(imported.Song.TabSections).Bars);

        Assert.Contains(imported.Warnings, w => w.Contains("多声部"));
        // Beat 1 (column 0) has both high-E 5th fret (StringIndex 0) and low-E open (StringIndex 5)
        var col0Notes = bar.Notes.Where(n => n.Column == 0).ToArray();
        Assert.Contains(col0Notes, n => n.StringIndex == 0 && n.Fret == "5");
        Assert.Contains(col0Notes, n => n.StringIndex == 5 && n.Fret == "0");
        // Beat 3 has both high-E 8th fret and A-string 3rd fret (StringIndex 4)
        Assert.Contains(bar.Notes, n => n.StringIndex == 0 && n.Fret == "8");
        Assert.Contains(bar.Notes, n => n.StringIndex == 4 && n.Fret == "3");
    }

    [Fact]
    public void SixStringTrackWithNonGuitarProgramFallsBackWhenNoGmGuitarExists()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 90 . :4 0.6 2.5 2.4 1.3", null);
        score.Tracks[0].PlaybackInfo.Program = 0; // Unassigned default GM piano program

        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var imported = GuitarProImporter.ConvertTrack(score, track, "默认音色指弹");
        Assert.Equal(LibraryData.CategoryFingerstyle, imported.Song.Category);
        Assert.Equal(4, Assert.Single(Assert.Single(imported.Song.TabSections).Bars).Notes.Count);
    }

    [Fact]
    public void GraceNotesAttachToFollowingSameStringMainNotesWithoutWarning()
    {
        var score = ScoreLoader.LoadAlphaTex("\\tempo 64 . :4 5.4{gr h} 6.4 8.3{gr sl} 10.3 9.3{gr sl} 8.3 6.3", null);
        score.Tracks[0].PlaybackInfo.Program = 29;

        var track = Assert.Single(GuitarProImporter.GetGuitarTracks(score));
        var imported = GuitarProImporter.ConvertTrack(score, track, "倚音测试");
        var bar = Assert.Single(Assert.Single(imported.Song.TabSections).Bars);

        Assert.DoesNotContain(imported.Warnings, w => w.Contains("倚音"));
        Assert.Equal(4, bar.Notes.Count);
        Assert.Equal(("6", "5", TabLinkKind.HammerOn), (bar.Notes[0].Fret, bar.Notes[0].GraceFret, bar.Notes[0].GraceLink));
        Assert.Equal(("10", "8", TabLinkKind.Slide), (bar.Notes[1].Fret, bar.Notes[1].GraceFret, bar.Notes[1].GraceLink));
        Assert.Equal(("8", "9", TabLinkKind.Slide), (bar.Notes[2].Fret, bar.Notes[2].GraceFret, bar.Notes[2].GraceLink));
        Assert.Equal(("6", "", TabLinkKind.None), (bar.Notes[3].Fret, bar.Notes[3].GraceFret, bar.Notes[3].GraceLink));
    }

    [Fact]
    public void ComputeTiedTargetCellsMarksChainedAndCrossBarTies()
    {
        var bar1 = new TabBar
        {
            ColumnCount = 16,
            Notes =
            [
                new TabNote { Column = 6, StringIndex = 3, Fret = "5" },
                new TabNote { Column = 7, StringIndex = 3, Fret = "5", LinkToNext = TabLinkKind.Tie },
                new TabNote { Column = 8, StringIndex = 3, Fret = "5", LinkToNext = TabLinkKind.Tie },
                new TabNote { Column = 12, StringIndex = 3, Fret = "5" },
                new TabNote { Column = 15, StringIndex = 2, Fret = "8", LinkToNext = TabLinkKind.Tie }
            ]
        };
        var bar2 = new TabBar
        {
            ColumnCount = 16,
            Notes =
            [
                new TabNote { Column = 0, StringIndex = 2, Fret = "8" }
            ]
        };

        var bar1Targets = TabPainter.ComputeTiedTargetCells(bar1, prevBar: null);
        Assert.Contains((8, 3), bar1Targets);
        Assert.Contains((12, 3), bar1Targets);
        Assert.DoesNotContain((6, 3), bar1Targets);
        Assert.DoesNotContain((7, 3), bar1Targets);

        var bar2Targets = TabPainter.ComputeTiedTargetCells(bar2, prevBar: bar1);
        Assert.Contains((0, 2), bar2Targets);

        // Adjacent tie reserves extra column spacing so the tie arc is not clipped
        var untied = bar1.Clone();
        untied.Notes[1].LinkToNext = TabLinkKind.None;
        var tiedLayout = TabPainter.TabBarColumnLayout.CreateAdaptive(bar1, 0, 220);
        var untiedLayout = TabPainter.TabBarColumnLayout.CreateAdaptive(untied, 0, 220);
        Assert.True(tiedLayout.GetCenter(8) - tiedLayout.GetCenter(7) > untiedLayout.GetCenter(8) - untiedLayout.GetCenter(7));
    }
}
