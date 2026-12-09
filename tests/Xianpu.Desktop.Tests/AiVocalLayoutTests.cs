using System.Runtime.ExceptionServices;
using System.Text.Json;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class AiVocalLayoutTests
{
    [Fact]
    public void VocalImportCompactsSafelyAroundPartAndInterludeBoundaries()
    {
        RunOnSta(() =>
        {
            var imported = AiScoreImporter.Parse("""
                {
                  "mode": "vocal",
                  "parts": [
                    {"title": "前奏", "lines": ["[C]--"]},
                    {"title": "主歌", "lines": ["[C]清风吹过", "[^G]灯火亮起[G7]", "[F]晨光正好"]},
                    {"lines": ["秋水知时"]},
                    {"lines": ["夜深风过"]},
                    {"title": "副歌", "repeat": 2, "lines": [
                      {"main":"[Am]小城有光","alt":["长街有微风"]},
                      {"main":"回头[F]望去","alt":["抬头望去"]}
                    ]}
                  ],
                  "tabs": [{"kind":"interlude","insertAfterLine":2,"bars":[{"notes":[[0,6,"0"]]}]}]
                }
                """);
            var song = imported.Song;
            var interlude = Assert.Single(song.TabSections);
            Assert.Equal(8, song.Lines.Count);
            Assert.Equal(2, ScoreSurface.CompactImportedVocalPhrases(imported));
            Assert.Equal(6, song.Lines.Count);
            Assert.Equal("前奏", song.Lines[0].PartTitle);
            Assert.Equal("--", song.Lines[0].Text);
            var verse = song.Lines[1];
            Assert.Equal("主歌", verse.PartTitle);
            Assert.Equal("清风吹过   灯火亮起", verse.Text);
            Assert.Equal((7, true), (verse.Chords[1].Position, verse.Chords[1].BeforeChar));
            Assert.Equal(verse.Text.Length, verse.Chords[2].Position);
            Assert.Equal(imported.ChordCount, song.Lines.Sum(line => line.Chords.Count));
            Assert.Same(interlude, Assert.Single(song.TabSections));
            Assert.Equal(1, interlude.InsertAfterLineIndex);
            Assert.Equal(new[] { "晨光正好", "秋水知时", "夜深风过" }, song.Lines.Skip(2).Take(3).Select(line => line.Text));
            var chorus = song.Lines[5];
            Assert.Equal(("副歌", 2, "小城有光   回头望去"), (chorus.PartTitle, chorus.RepeatCount, chorus.Text));
            Assert.Equal("长街有微风 抬头望去", Assert.Single(chorus.AltLyrics));
            Assert.Equal(chorus.Text.IndexOf('望'), chorus.Chords[1].Position);
        });
    }

    [Fact]
    public void VocalImportReducesA4PageCountAndLeavesLongOrNonVocalLinesAlone()
    {
        RunOnSta(() =>
        {
            var compactable = Enumerable.Repeat("[C]清风[G]吹过[Am]长街[F]尽头", 16).ToArray();
            var draft = AiScoreImporter.Parse(JsonSerializer.Serialize(new
            {
                mode = "vocal",
                parts = new[] { new { title = "主歌", lines = compactable } }
            }));
            draft.Song.ChordDisplayMode = "diagram";
            var surface = new ScoreSurface();
            surface.SetSong(draft.Song);
            Assert.True(surface.CreatePrintPaginator(default).PageCount > 1);
            Assert.True(ScoreSurface.CompactImportedVocalPhrases(draft) > 0);
            surface.Rebuild();
            Assert.Equal(1, surface.CreatePrintPaginator(default).PageCount);

            var longPhrases = new[] { new string('甲', 35), new string('乙', 35) };
            foreach (var (mode, phrases) in new[] { ("vocal", longPhrases), ("electric_tab", compactable) })
            {
                var untouched = AiScoreImporter.Parse(JsonSerializer.Serialize(new { mode, lines = phrases }));
                Assert.Equal(0, ScoreSurface.CompactImportedVocalPhrases(untouched));
                Assert.Equal(phrases.Length, untouched.Song.Lines.Count);
            }
        });
    }

    [Fact]
    public void CompactExistingVocalSong_MergesShortPhrasesAndRespectsPartAndTabBoundaries()
    {
        RunOnSta(() =>
        {
            var song = new SongModel
            {
                Title = "已有老曲测试",
                ChordDisplayMode = "diagram",
                Lines =
                [
                    new LyricLine { PartTitle = "主歌", Text = "清风吹过", Chords = [new ChordPlacement { Position = 0, Name = "C" }] },
                    new LyricLine { Text = "灯火亮起", Chords = [new ChordPlacement { Position = 0, Name = "G" }] },
                    new LyricLine { Text = "间奏后第一句", Chords = [new ChordPlacement { Position = 0, Name = "Am" }] },
                    new LyricLine { PartTitle = "副歌", Text = "星光满天", Chords = [new ChordPlacement { Position = 0, Name = "F" }] },
                    new LyricLine { Text = "风声温柔", Chords = [new ChordPlacement { Position = 0, Name = "G" }] }
                ],
                TabSections =
                [
                    new TabSection { Title = "间奏", Kind = TabSectionKind.Interlude, InsertAfterLineIndex = 1, Bars = [new TabBar()] }
                ]
            };

            var merged = ScoreSurface.CompactExistingVocalSong(song);
            Assert.Equal(2, merged);
            // Line 0+1 merged (before TAB), Line 2 stayed separate (after TAB, before PartTitle="副歌"), Line 3+4 merged!
            Assert.Equal(3, song.Lines.Count);
            Assert.Equal("主歌", song.Lines[0].PartTitle);
            Assert.Contains("清风吹过", song.Lines[0].Text);
            Assert.Contains("灯火亮起", song.Lines[0].Text);
            Assert.Equal("间奏后第一句", song.Lines[1].Text);
            Assert.Equal("副歌", song.Lines[2].PartTitle);
            Assert.Contains("星光满天", song.Lines[2].Text);
            Assert.Contains("风声温柔", song.Lines[2].Text);
            // TAB insertion index remapped cleanly from 1 -> 0
            Assert.Equal(0, song.TabSections[0].InsertAfterLineIndex);
        });
    }

    private static void RunOnSta(Action action)
    {
        ExceptionDispatchInfo? error = null;
        var thread = new Thread(() =>
        {
            try { action(); }
            catch (Exception ex) { error = ExceptionDispatchInfo.Capture(ex); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        error?.Throw();
    }
}
