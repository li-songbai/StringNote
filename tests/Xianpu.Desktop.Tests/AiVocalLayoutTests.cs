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
