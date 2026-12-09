using System.IO;
using Xianpu.Desktop;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class CoreLogicTests
{
    [Fact]
    public void ChordTranspose_ShiftsBasicAndSlashChordsCorrectly()
    {
        Assert.Equal("G", ChordTranspose.Shift("C", 7, flats: false));
        Assert.Equal("Em7", ChordTranspose.Shift("Am7", 7, flats: false));
        Assert.Equal("G/B", ChordTranspose.Shift("C/E", 7, flats: false));
        Assert.Equal("Bb", ChordTranspose.Shift("C", -2, flats: true));
    }

    [Fact]
    public void ChordTranspose_TransposeSongKeys_PreservesPositionsAndUpdatesSelectedKey()
    {
        var song = new SongModel
        {
            Title = "移调测试",
            OriginalKey = "C",
            SelectedKey = "C",
            Lines =
            [
                new LyricLine
                {
                    Text = "故事的小黄花从出生那年就飘着",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C" },
                        new ChordPlacement { Position = 3, Name = "G" },
                        new ChordPlacement { Position = 6, Name = "Am" },
                        new ChordPlacement { Position = 9, Name = "F" },
                        new ChordPlacement { Position = 12, Name = "C/E" }
                    ]
                }
            ]
        };

        var ok = ChordTranspose.TransposeSongKeys(song, "C", "G");

        Assert.True(ok);
        Assert.Equal("G", song.SelectedKey);
        Assert.Equal(["G", "D", "Em", "C", "G/B"], song.Lines[0].Chords.Select(c => c.Name).ToArray());
        Assert.Equal([0, 3, 6, 9, 12], song.Lines[0].Chords.Select(c => c.Position).ToArray());
    }

    [Fact]
    public void ChordTranspose_ToDegree_MapsDiatonicChords()
    {
        Assert.Equal("1", ChordTranspose.ToDegree("C", "C"));
        Assert.Equal("5", ChordTranspose.ToDegree("G", "C"));
        Assert.Equal("6m", ChordTranspose.ToDegree("Am", "C"));
        Assert.Equal("4", ChordTranspose.ToDegree("F", "C"));
    }

    [Fact]
    public void LrcImporter_ExtractsMetadataFiltersCreditsAndStripsTimestamps()
    {
        var lrc = """
            [ti:秋日木吉他]
            [ar:测试歌手]
            [00:00.00]作词：测试作者
            [00:01.00]作曲：测试作者
            [00:05.12]晚风吹过旧窗台
            [00:10.50]木吉他<00:11.00>轻轻响起来
            """;

        var song = LrcImporter.ImportText(lrc, "fallback");

        Assert.Equal("秋日木吉他", song.Title);
        Assert.Equal("测试歌手", song.Artist);
        Assert.Equal(2, song.Lines.Count);
        Assert.Equal("晚风吹过旧窗台", song.Lines[0].Text);
        Assert.Equal("木吉他轻轻响起来", song.Lines[1].Text);
    }

    [Fact]
    public void LrcImporter_ThrowsOnEmptyOrCreditsOnly()
    {
        var onlyCredits = """
            [00:00.00]作词：张三
            [00:01.00]作曲：李四
            """;

        Assert.Throws<InvalidDataException>(() => LrcImporter.ImportText(onlyCredits, "empty"));
    }

    [Fact]
    public void PartAnalyzer_FoldAndExpandStackedParts_RoundTripsLyrics()
    {
        var lines = new List<LyricLine>
        {
            new() { PartTitle = "主歌 1", Text = "第一段第一句", Chords = [new ChordPlacement { Position = 0, Name = "C" }] },
            new() { Text = "第一段第二句", Chords = [new ChordPlacement { Position = 0, Name = "G" }] },
            new() { PartTitle = "主歌 2", Text = "第二段第一句" },
            new() { Text = "第二段第二句" }
        };

        PartAnalyzer.FoldPartsAsStacked(lines, [0, 1]);

        Assert.Equal(2, lines.Count);
        Assert.True(lines[0].HasStackedLyrics);
        Assert.Single(lines[0].AltLyrics);
        Assert.Equal("第二段第一句", lines[0].AltLyrics[0]);

        PartAnalyzer.ExpandStackedPart(lines, partIndex: 0, copyChords: true);

        Assert.Equal(4, lines.Count);
        Assert.False(lines[0].HasStackedLyrics);
        Assert.Equal("第二段第一句", lines[2].Text);
        Assert.Equal("C", lines[2].Chords[0].Name);
    }

    [Fact]
    public void AiScoreImporter_ParsesMarkdownWrappedVocalJson()
    {
        var aiResponse = """
            好的，已为你识别出以下弹唱谱 JSON：
            ```json
            {
              "title": "风吹过的夏天",
              "originalKey": "G",
              "selectedKey": "G",
              "capo": "2 品",
              "lines": [
                {
                  "partTitle": "主歌",
                  "text": "风吹过夏天的傍晚",
                  "chords": [
                    { "position": 0, "name": "G" },
                    { "position": 4, "name": "Em" }
                  ]
                }
              ]
            }
            ```
            祝练琴愉快！
            """;

        var result = AiScoreImporter.Parse(aiResponse);

        Assert.Equal("风吹过的夏天", result.Song.Title);
        Assert.Equal("G", result.Song.SelectedKey);
        Assert.Equal(1, result.LineCount);
        Assert.Equal(2, result.ChordCount);
        Assert.Equal("Em", result.Song.Lines[0].Chords[1].Name);
    }

    [Fact]
    public void LibraryStore_SaveLoadBackupAndSnapshots_WorkInIsolatedDirectory()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "StringNoteTests_" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new LibraryStore(tempDir);

            var song = new SongModel
            {
                Title = "备份测试曲",
                OriginalKey = "C",
                SelectedKey = "C",
                Bpm = 92,
                Lines = [new LyricLine { Text = "测试歌词行", Chords = [new ChordPlacement { Position = 0, Name = "C" }] }]
            };
            var library = new LibraryData { Songs = [song] };

            store.Save(library);
            Assert.True(File.Exists(store.LibraryPath));
            Assert.Equal(1, LibraryStore.PeekLibrarySongCount(store.LibraryPath));

            var snapshotPath = store.CreateManualSnapshot("unit");
            Assert.NotNull(snapshotPath);
            Assert.True(File.Exists(snapshotPath!));
            Assert.NotEmpty(store.ListRollingBackups());

            var exportPath = Path.Combine(tempDir, "full-export.xianpu-library.json");
            LibraryStore.ExportLibraryBackup(library, exportPath);
            var restored = LibraryStore.LoadLibraryBackup(exportPath);
            Assert.Single(restored.Songs);
            Assert.Equal(92, restored.Songs[0].Bpm);

            // Undo/Redo snapshot ignores UpdatedAt changes
            var snap1 = LibraryStore.SerializeSongSnapshot(song);
            song.UpdatedAt = DateTime.Now.AddMinutes(5);
            var snap2 = LibraryStore.SerializeSongSnapshot(song);
            Assert.Equal(snap1, snap2);

            // NormalizeSong clamps out-of-range BPM
            var badBpm = new SongModel { Bpm = 999 };
            LibraryStore.NormalizeSong(badBpm);
            Assert.Equal(240, badBpm.Bpm);

            var zeroBpm = new SongModel { Bpm = -10 };
            LibraryStore.NormalizeSong(zeroBpm);
            Assert.Equal(0, zeroBpm.Bpm);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void LibraryStore_QuarantineCorruptedLibrary_PreservesCorruptedFile()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "StringNoteCorruptTest_" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(tempDir);
            var store = new LibraryStore(tempDir);

            const string brokenJson = "{ invalid json from sync conflict";
            File.WriteAllText(store.LibraryPath, brokenJson);

            Assert.Throws<InvalidDataException>(() => store.Load());

            var quarantinedPath = store.QuarantineCorruptedLibrary();
            Assert.NotNull(quarantinedPath);
            Assert.True(File.Exists(quarantinedPath!));
            Assert.Equal(brokenJson, File.ReadAllText(quarantinedPath!));
            Assert.False(File.Exists(store.LibraryPath));
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void AiScoreImporter_StripsChordPaddingSpacesInAltLyrics_WhilePreservingPickupIndent()
    {
        const string json = """
        {
          "mode": "vocal",
          "title": "夜空中最亮的星",
          "parts": [
            {
              "title": "副歌",
              "repeat": 2,
              "lines": [
                {
                  "main": "[Em]给我再去相[C]信的勇气 越过[G]谎言去拥抱[D]你 每当 我",
                  "alt": ["    给我再去相信     的勇气 越过     谎言去拥抱     你 每当 我"]
                },
                {
                  "main": "[G]叹息 OH [G]夜空中最亮的星",
                  "alt": ["    哪里 OH    夜空中最亮的星"]
                },
                {
                  "main": "oh [G]Honey 我脑海里全[D]都是你",
                  "alt": ["   Honey 你目光里充    满忧郁"]
                }
              ]
            }
          ]
        }
        """;

        var result = AiScoreImporter.Parse(json);
        Assert.Equal(3, result.Song.Lines.Count);

        Assert.Equal("给我再去相信的勇气 越过谎言去拥抱你 每当 我", result.Song.Lines[0].Text);
        Assert.Equal("给我再去相信的勇气 越过谎言去拥抱你 每当 我", result.Song.Lines[0].AltLyrics[0]);

        Assert.Equal("叹息 OH 夜空中最亮的星", result.Song.Lines[1].Text);
        Assert.Equal("哪里 OH 夜空中最亮的星", result.Song.Lines[1].AltLyrics[0]);

        Assert.Equal("oh Honey 我脑海里全都是你", result.Song.Lines[2].Text);
        Assert.Equal("   Honey 你目光里充满忧郁", result.Song.Lines[2].AltLyrics[0]);
    }

    [Fact]
    public void UpdateService_CompareVersionStrings_HandlesMultiDigitPreReleaseAndStable()
    {
        Assert.True(UpdateService.CompareVersionStrings("v0.1.0-beta.10", "v0.1.0-beta.9") > 0);
        Assert.True(UpdateService.CompareVersionStrings("0.1.0-beta.2", "0.1.0-beta.10") < 0);
        Assert.True(UpdateService.CompareVersionStrings("v1.0.0", "v1.0.0-beta.10") > 0);
        Assert.True(UpdateService.CompareVersionStrings("v1.0.0-rc.1", "v1.0.0-beta.99") > 0);
        Assert.True(UpdateService.CompareVersionStrings("v1.0.1", "v1.0.0") > 0);
        Assert.Equal(0, UpdateService.CompareVersionStrings("v1.0.0", "1.0.0+build123"));
        Assert.Equal(0, UpdateService.CompareVersionStrings(" V1.6.5.0 ", "v1.6.5"));
        Assert.True(UpdateService.CompareVersionStrings("v1.6.5.12", "1.6.5.9") > 0);
        Assert.True(UpdateService.CompareVersionStrings("1.6.5.1-rc.2", "1.6.5.1-rc.10") < 0);
        Assert.Equal(0, UpdateService.CompareVersionStrings("v1.6.5-beta.10+old", "1.6.5-BETA.10+new"));
        Assert.Equal(0, UpdateService.CompareVersionStrings("1.6", "1.6.0.0"));
    }

    [Fact]
    public void LyricLineEditHelper_ApplyMainLyricEdit_ShiftsChordsAcrossMultipleEdits()
    {
        var line = new LyricLine
        {
            Text = "给我再去相信的勇器",
            Chords =
            [
                new ChordPlacement { Position = 0, BeforeChar = true, Name = "Em", ShapeId = "Em" },
                new ChordPlacement { Position = 0, BeforeChar = false, Name = "G", ShapeId = "G" },
                new ChordPlacement { Position = 5, BeforeChar = false, Name = "C", ShapeId = "C" },   // '信'
                new ChordPlacement { Position = 8, BeforeChar = false, Name = "D", ShapeId = "D" },   // '器' -> '气'
                new ChordPlacement { Position = 9, BeforeChar = false, Name = "Em7", ShapeId = "Em7" } // 句尾延音
            ]
        };

        LyricLineEditHelper.ApplyMainLyricEdit(line, "噢 给我再去更相信的勇气吧");

        Assert.Equal("噢 给我再去更相信的勇气吧", line.Text);
        // Opening BeforeChar pickup chord stays at 0, while chord on '给' moves to '给' (index 2)
        Assert.Contains(line.Chords, c => c.Name == "Em" && c.BeforeChar && c.Position == 0);
        Assert.Contains(line.Chords, c => c.Name == "G" && !c.BeforeChar && c.Position == 2);
        // '信' moved from index 5 to index 8 ("噢 给我再去更相" = 8 chars)
        Assert.Contains(line.Chords, c => c.Name == "C" && c.Position == 8);
        // Replaced '器' -> '气' at index 11
        Assert.Contains(line.Chords, c => c.Name == "D" && c.Position == 11);
        // Trailing sustain chord stays at new line end (length 13)
        Assert.Contains(line.Chords, c => c.Name == "Em7" && c.Position == line.Text.Length);
    }

    [Fact]
    public void LyricLineEditHelper_SplitLineAt_SplitsChordsAltLyricsAndShiftsInterludes()
    {
        var song = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "副歌",
                    RepeatCount = 2,
                    Text = "有一颗透明的心灵 和会流泪的眼睛",
                    AltLyrics = ["有痛苦都留在心里 也不愿忘记你的眼睛"],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Em", ShapeId = "Em" },
                        new ChordPlacement { Position = 7, Name = "C", ShapeId = "C" },
                        new ChordPlacement { Position = 11, Name = "G", ShapeId = "G" },
                        new ChordPlacement { Position = 15, Name = "D", ShapeId = "D" }
                    ]
                }
            ],
            TabSections =
            [
                new TabSection { Kind = TabSectionKind.Interlude, InsertAfterLineIndex = 0, Title = "间奏" }
            ]
        };

        // Split right before "和会流泪的眼睛" (index 9, right after the space at index 8)
        var nextIdx = LyricLineEditHelper.SplitLineAt(song, 0, song.Lines[0].Text, 9);

        Assert.Equal(1, nextIdx);
        Assert.Equal(2, song.Lines.Count);

        Assert.Equal("有一颗透明的心灵", song.Lines[0].Text);
        Assert.Equal(["Em", "C"], song.Lines[0].Chords.Select(c => c.Name).ToArray());
        Assert.Equal("有痛苦都留在心里", song.Lines[0].AltLyrics[0]);

        Assert.Equal("和会流泪的眼睛", song.Lines[1].Text);
        Assert.Equal(["G", "D"], song.Lines[1].Chords.Select(c => c.Name).ToArray());
        Assert.Equal(2, song.Lines[1].Chords[0].Position); // '流' in "和会流泪的眼睛"
        Assert.Equal(6, song.Lines[1].Chords[1].Position); // '睛' in "和会流泪的眼睛"
        Assert.Equal("也不愿忘记你的眼睛", song.Lines[1].AltLyrics[0]);

        // Interlude moved to stay after the second half of the split sentence
        Assert.Equal(1, song.TabSections[0].InsertAfterLineIndex);
    }

    [Fact]
    public void LyricLineEditHelper_MergeAdjacentLines_MergesTextChordsAltLyricsAndInterludes()
    {
        var song = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "主歌",
                    Text = "晚风吹过旧窗台",
                    AltLyrics = ["灯光落"],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C", ShapeId = "C" },
                        new ChordPlacement { Position = 4, Name = "G", ShapeId = "G" }
                    ]
                },
                new LyricLine
                {
                    Text = "木吉他轻轻响起来",
                    AltLyrics = ["和弦陪夜色慢慢开"],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Am", ShapeId = "Am" },
                        new ChordPlacement { Position = 5, Name = "Em", ShapeId = "Em" }
                    ]
                },
                new LyricLine { Text = "尾句" }
            ],
            TabSections =
            [
                new TabSection { Kind = TabSectionKind.Interlude, InsertAfterLineIndex = 1, Title = "间奏" }
            ]
        };

        Assert.True(LyricLineEditHelper.CanMergeAdjacentLines(song, 0));
        var mergedIdx = LyricLineEditHelper.MergeAdjacentLines(song, 0);

        Assert.Equal(0, mergedIdx);
        Assert.Equal(2, song.Lines.Count);
        Assert.Equal("主歌", song.Lines[0].PartTitle);
        Assert.Equal("晚风吹过旧窗台 木吉他轻轻响起来", song.Lines[0].Text);

        var chords = song.Lines[0].Chords;
        Assert.Equal(["C", "G", "Am", "Em"], chords.Select(c => c.Name).ToArray());
        Assert.Equal(0, chords[0].Position);
        Assert.Equal(4, chords[1].Position);
        Assert.Equal(8, chords[2].Position);  // '木'
        Assert.Equal(13, chords[3].Position); // '响'

        // Stacked AltLyrics padded to keep second phrase aligned under '木'
        Assert.Single(song.Lines[0].AltLyrics);
        Assert.StartsWith("灯光落", song.Lines[0].AltLyrics[0]);
        Assert.EndsWith("和弦陪夜色慢慢开", song.Lines[0].AltLyrics[0]);
        var idxAltSecond = song.Lines[0].AltLyrics[0].IndexOf("和弦", StringComparison.Ordinal);
        Assert.Equal(
            PartAnalyzer.MeasureHalfCells("晚风吹过旧窗台 "),
            PartAnalyzer.MeasureHalfCells(song.Lines[0].AltLyrics[0][..idxAltSecond]));

        // Interlude originally after line 1 now stays after the merged line 0
        Assert.Equal(0, song.TabSections[0].InsertAfterLineIndex);
    }

    [Fact]
    public void LyricLineEditHelper_MergeAdjacentLines_PreservesBreathingRoomForBeforeCharAndTrailingChords()
    {
        // Case A: second line starts with a BeforeChar pickup chord
        var songPickup = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "风吹过旧街口",
                    Chords = [new ChordPlacement { Position = 0, Name = "C", ShapeId = "C" }]
                },
                new LyricLine
                {
                    Text = "路灯把影子拉长",
                    Chords = [new ChordPlacement { Position = 0, BeforeChar = true, Name = "G", ShapeId = "G" }]
                }
            ]
        };

        LyricLineEditHelper.MergeAdjacentLines(songPickup, 0);
        Assert.Equal("风吹过旧街口   路灯把影子拉长", songPickup.Lines[0].Text);
        Assert.Equal(2, songPickup.Lines[0].Chords.Count);
        Assert.Equal(9, songPickup.Lines[0].Chords[1].Position); // '路' after 3 breathing spaces
        Assert.True(songPickup.Lines[0].Chords[1].BeforeChar);

        // Case B: first line has a trailing sustain chord + second line starts with a chord
        var songTrailing = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "晚风吹过",
                    Chords = [new ChordPlacement { Position = 4, Name = "F", ShapeId = "F" }]
                },
                new LyricLine
                {
                    Text = "旧窗台",
                    Chords = [new ChordPlacement { Position = 0, Name = "G", ShapeId = "G" }]
                }
            ]
        };

        LyricLineEditHelper.MergeAdjacentLines(songTrailing, 0);
        Assert.Equal("晚风吹过   旧窗台", songTrailing.Lines[0].Text);
        Assert.Equal(2, songTrailing.Lines[0].Chords.Count);
        Assert.Equal(4, songTrailing.Lines[0].Chords[0].Position); // trailing F anchored right at seam
        Assert.False(songTrailing.Lines[0].Chords[0].BeforeChar);
        Assert.Equal(7, songTrailing.Lines[0].Chords[1].Position); // G stays on '旧'

        // Case C: first line ends with fullwidth comma and no seam chord -> no redundant space
        var songPunct = new SongModel
        {
            Lines =
            [
                new LyricLine { Text = "晚风吹过旧窗台，" },
                new LyricLine { Text = "木吉他轻轻响起来" }
            ]
        };
        LyricLineEditHelper.MergeAdjacentLines(songPunct, 0);
        Assert.Equal("晚风吹过旧窗台，木吉他轻轻响起来", songPunct.Lines[0].Text);
    }

    [Fact]
    public void LyricLineEditHelper_CanMergeAdjacentLines_BlocksReferenceLinesAndInterludesBetween()
    {
        var song = new SongModel
        {
            Lines =
            [
                new LyricLine { Text = "第一句" },
                new LyricLine { Text = "第二句" },
                new LyricLine { Text = "同副歌", IsReferenceLine = true }
            ],
            TabSections =
            [
                new TabSection { Kind = TabSectionKind.Interlude, InsertAfterLineIndex = 0, Title = "间奏" }
            ]
        };

        // Blocked by interlude TAB strictly between line 0 and line 1
        Assert.False(LyricLineEditHelper.CanMergeAdjacentLines(song, 0));
        // Blocked by reference line at index 2
        Assert.False(LyricLineEditHelper.CanMergeAdjacentLines(song, 1));
        Assert.Equal(-1, LyricLineEditHelper.MergeAdjacentLines(song, 0));
        Assert.Equal(3, song.Lines.Count);
    }

    [Fact]
    public void ChordVoicingEngine_DerivesValidPlayableDiagramsForExtendedAndAlteredChords()
    {
        int[] openPitches = [4, 9, 2, 7, 11, 4];
        string[] testChords =
        [
            "C9", "Am7sus4", "Fsus2", "Gsus4", "Gadd9",
            "Ebmaj7", "Dbm7", "F#m7b5", "Cdim7", "Gaug",
            "E7#9", "Am11", "G13", "C5", "CM7", "Gb", "Bb9", "F#7sus4"
        ];

        foreach (var name in testChords)
        {
            var shape = ChordCatalog.ByName(name);
            Assert.NotNull(shape);
            Assert.True(ChordVoicingEngine.TryParseChord(name, out var parsed), $"Should parse {name}");

            var lowestSounding = -1;
            var soundingPitches = new HashSet<int>();
            var minFret = 99;
            var maxFret = 0;

            for (var s = 0; s < 6; s++)
            {
                if (shape!.Frets[s] is not { } f) continue;
                if (lowestSounding < 0) lowestSounding = s;
                var pc = (openPitches[s] + f) % 12;
                Assert.True(parsed.AllPitches.Contains(pc), $"{name}: string {s} fret {f} pitch {pc} not in chord");
                soundingPitches.Add(pc);
                if (f > 0)
                {
                    if (f < minFret) minFret = f;
                    if (f > maxFret) maxFret = f;
                }
            }

            Assert.True(lowestSounding >= 0, $"{name}: must have sounding strings");
            var bassPc = (openPitches[lowestSounding] + shape!.Frets[lowestSounding]!.Value) % 12;
            Assert.Equal(parsed.BassPitch, bassPc);

            // Must fit inside the 4-fret diagram grid (BaseFret .. BaseFret + 3)
            if (maxFret > 0)
            {
                Assert.True(maxFret - shape.BaseFret <= 3, $"{name}: maxFret {maxFret} overflows BaseFret {shape.BaseFret}");
                Assert.True(minFret >= shape.BaseFret, $"{name}: minFret {minFret} below BaseFret {shape.BaseFret}");
            }

            foreach (var req in parsed.RequiredPitches)
                Assert.Contains(req, soundingPitches);
        }

        // CM7 normalizes to Cmaj7 (Major 7th, not minor 7th!)
        Assert.Equal("Cmaj7", ChordCatalog.NormalizeChordName("CM7"));
    }

    [Fact]
    public void ChordCatalog_PicksErgonomicLowFretCagedVoicingsAndEnharmonics()
    {
        // Previously E-shape barres were picked before lower A-shape barres (e.g. B at fret 7, C#m at fret 9)
        var b = ChordCatalog.ByName("B");
        Assert.NotNull(b);
        Assert.Equal([null, 2, 4, 4, 4, 2], b!.Frets);
        Assert.Equal(2, b.BaseFret);

        var cSharpMinor = ChordCatalog.ByName("C#m");
        Assert.NotNull(cSharpMinor);
        Assert.Equal([null, 4, 6, 6, 5, 4], cSharpMinor!.Frets);
        Assert.Equal(4, cSharpMinor.BaseFret);

        var bm = ChordCatalog.ByName("Bm");
        Assert.NotNull(bm);
        Assert.Equal([null, 2, 4, 4, 3, 2], bm!.Frets);

        var bb = ChordCatalog.ByName("Bb");
        Assert.NotNull(bb);
        Assert.Equal([null, 1, 3, 3, 3, 1], bb!.Frets);

        var cm = ChordCatalog.ByName("Cm");
        Assert.NotNull(cm);
        Assert.Equal([null, 3, 5, 5, 4, 3], cm!.Frets);

        // Enharmonic sharp/flat spellings resolve to standard CAGED barre instead of awkward 4-fret open stretches
        var gSharpMinor = ChordCatalog.ByName("G#m");
        Assert.NotNull(gSharpMinor);
        Assert.Equal("G#m", gSharpMinor!.Name);
        Assert.Equal([4, 6, 6, 4, 4, 4], gSharpMinor.Frets);

        var abMinor = ChordCatalog.ByName("Abm");
        Assert.NotNull(abMinor);
        Assert.Equal(gSharpMinor.Frets, abMinor!.Frets);

        var dSharpMinor = ChordCatalog.ByName("D#m");
        Assert.NotNull(dSharpMinor);
        Assert.Equal([null, 6, 8, 8, 7, 6], dSharpMinor!.Frets);

        // F#9 uses standard E9 barre [2,4,2,3,2,4] rather than an unplayable middle-barre + bass overhang
        var fSharp9 = ChordCatalog.ByName("F#9");
        Assert.NotNull(fSharp9);
        Assert.Equal([2, 4, 2, 3, 2, 4], fSharp9!.Frets);
        Assert.Equal(1, fSharp9.BaseFret);
        Assert.NotNull(fSharp9.Barre);
        Assert.Equal(2, fSharp9.Barre!.Fret);

        var fSharp9Candidates = ChordCatalog.GetCandidates("F#9", maxResults: 6);
        Assert.True(fSharp9Candidates.Count >= 2);
        Assert.DoesNotContain(fSharp9Candidates, c => c.Frets.SequenceEqual([2, 1, 2, 1, 2, 0]));

        // Emaj7 & B/D# in E major
        var eMaj7 = ChordCatalog.ByName("Emaj7");
        Assert.NotNull(eMaj7);
        Assert.Equal([0, 2, 1, 1, 0, 0], eMaj7!.Frets);

        var bOverDSharp = ChordCatalog.ByName("B/D#");
        Assert.NotNull(bOverDSharp);
        Assert.Equal([null, 6, 4, 4, 4, null], bOverDSharp!.Frets);
    }

    [Fact]
    public void ChordVoicingOptimizer_BalancesPlayabilityAndSmoothLeftHandTransitions()
    {
        // 1. E-major progression: C#m(4) -> F#9(2) -> F#m7(2) -> B(2) locks left hand at fret 2 for 3 consecutive chords
        var eProg = ChordVoicingOptimizer.OptimizeChordSequence(["C#m", "F#9", "F#m7", "B"]);
        Assert.Equal(4, eProg.Count);
        Assert.Equal([null, 4, 6, 6, 5, 4], eProg[0].Frets);
        Assert.Equal([2, 4, 2, 3, 2, 4], eProg[1].Frets);
        Assert.Equal([2, 4, 2, 2, 2, 2], eProg[2].Frets);
        Assert.Equal([null, 2, 4, 4, 4, 2], eProg[3].Frets);

        // 1b. Classic A-major / MiDian progression across consecutive lines:
        //     D -> C#m7(4) -> F#7(2) | Bm7(2) -> E locks onto textbook parallel CAGED barres (4 -> 2 -> 2)
        var midianSong = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "你一手拿着苹果一手拿着命运",
                    Chords =
                    [
                        new ChordPlacement { Position = 1, Name = "D" },
                        new ChordPlacement { Position = 8, Name = "C#m7" },
                        new ChordPlacement { Position = 10, Name = "F#7" }
                    ]
                },
                new LyricLine
                {
                    Text = "寻找你自己的香",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Bm7" },
                        new ChordPlacement { Position = 6, Name = "E" }
                    ]
                }
            ]
        };
        ChordVoicingOptimizer.OptimizeSong(midianSong);
        var cSharpM7 = ChordCatalog.Resolve(midianSong.Lines[0].Chords[1].ShapeId, "C#m7");
        var fSharp7 = ChordCatalog.Resolve(midianSong.Lines[0].Chords[2].ShapeId, "F#7");
        var bm7 = ChordCatalog.Resolve(midianSong.Lines[1].Chords[0].ShapeId, "Bm7");
        Assert.NotNull(cSharpM7);
        Assert.NotNull(fSharp7);
        Assert.NotNull(bm7);
        Assert.Equal([null, 4, 6, 4, 5, 4], cSharpM7!.Frets);
        Assert.Equal([2, 4, 2, 3, 2, 2], fSharp7!.Frets);
        Assert.Equal([null, 2, 4, 2, 3, 2], bm7!.Frets);

        // 2. Context-aware adaptation: when F#9 sits between 4th-fret chords (C#m -> F#9 -> B/D#),
        //    optimizer adapts to 4th-fret zero-barre D9 shape [x,x,4,3,5,4] instead of jumping 4 -> 2 -> 4
        var fret4Context = ChordVoicingOptimizer.OptimizeChordSequence(["G#m", "C#m", "F#9", "B/D#"]);
        Assert.Equal(4, fret4Context.Count);
        Assert.Equal([4, 6, 6, 4, 4, 4], fret4Context[0].Frets);
        Assert.Equal([null, 4, 6, 6, 5, 4], fret4Context[1].Frets);
        Assert.Equal([null, null, 4, 3, 5, 4], fret4Context[2].Frets);
        Assert.Equal([null, 6, 4, 4, 4, null], fret4Context[3].Frets);

        // 3. Open C-major progression stays classic open chords + 1st-fret F
        var cProg = ChordVoicingOptimizer.OptimizeChordSequence(["C", "G", "Am", "F", "Dm", "G7", "C"]);
        Assert.Equal(7, cProg.Count);
        Assert.Equal("open", cProg[0].Type);
        Assert.Equal("open", cProg[1].Type);
        Assert.Equal("open", cProg[2].Type);
        Assert.Equal([1, 3, 3, 2, 1, 1], cProg[3].Frets);
        Assert.Equal("open", cProg[4].Type);

        // 4. Song-level optimization reduces hand travel dramatically from legacy high-fret barres
        var legacySong = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "这样子单方面的守候还能多久",
                    Chords =
                    [
                        new ChordPlacement { Position = 4, Name = "C#m", ShapeId = "barre-Em-C#" }, // 9th fret
                        new ChordPlacement { Position = 9, Name = "F#m7", ShapeId = "F#m7" },       // 2nd fret
                        new ChordPlacement { Position = 12, Name = "B", ShapeId = "barre-E-B" }     // 7th fret
                    ]
                }
            ]
        };

        var result = ChordVoicingOptimizer.OptimizeSong(legacySong);
        Assert.Equal(3, result.TotalChords);
        Assert.True(result.ChangedCount >= 2);
        Assert.True(result.AfterAvgFretShift < result.BeforeAvgFretShift);
        Assert.True(result.AfterAvgFretShift <= 1.5);

        // 5. Same chord appearing in different lines (e.g. A9 -> Am7 vs A9 -> Cm) unifies to one consistent voicing
        var balladSong = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "这样子单方面的守候还能多久",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Em" },
                        new ChordPlacement { Position = 4, Name = "A9" },
                        new ChordPlacement { Position = 8, Name = "Am7" },
                        new ChordPlacement { Position = 11, Name = "D" }
                    ]
                },
                new LyricLine
                {
                    Text = "虽然你还握着我的手但我已不在你心中",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Em" },
                        new ChordPlacement { Position = 5, Name = "A9" },
                        new ChordPlacement { Position = 10, Name = "Cm" }
                    ]
                }
            ]
        };
        ChordVoicingOptimizer.OptimizeSong(balladSong);
        var a9Ids = balladSong.Lines.SelectMany(l => l.Chords)
            .Where(c => string.Equals(c.Name, "A9", StringComparison.OrdinalIgnoreCase))
            .Select(c => c.ShapeId)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        Assert.Single(a9Ids);

        // 6. All four guitar tones (Acoustic / ClassicalNylon / ElectricClean / ElectricOverdrive) synthesize distinct valid WAVs
        var wavs = GuitarAudioService.AllTones
            .Select(t => (t.Kind, Bytes: GuitarAudioService.SynthesizeMixedNotes([(57, 0, 420), (61, 25, 420), (64, 50, 420)], 0.8, t.Kind)))
            .ToDictionary(x => x.Kind, x => x.Bytes);
        Assert.Equal(4, wavs.Count);
        foreach (var (_, bytes) in wavs)
        {
            Assert.True(bytes.Length > 2000);
            Assert.Equal((byte)'R', bytes[0]);
            Assert.Equal((byte)'I', bytes[1]);
        }
        Assert.False(wavs[GuitarToneKind.ClassicalNylon].SequenceEqual(wavs[GuitarToneKind.Acoustic]));
        Assert.False(wavs[GuitarToneKind.ElectricClean].SequenceEqual(wavs[GuitarToneKind.ElectricOverdrive]));
    }

    [Fact]
    public void ChordVoicingEngine_EnforcesSlashChordBassAndProducesMultipleCandidates()
    {
        int[] openPitches = [4, 9, 2, 7, 11, 4];
        string[] slashChords = ["Am7/D", "Fmaj7/C", "Eb/G", "D/F#", "G/B", "Dm7/G", "Cmaj7/E"];

        foreach (var name in slashChords)
        {
            var shape = ChordCatalog.ByName(name);
            Assert.NotNull(shape);
            Assert.True(ChordVoicingEngine.TryParseChord(name, out var parsed));

            var lowestStr = Array.FindIndex(shape!.Frets, f => f.HasValue);
            Assert.True(lowestStr >= 0);
            var actualBass = (openPitches[lowestStr] + shape.Frets[lowestStr]!.Value) % 12;
            Assert.Equal(parsed.BassPitch, actualBass);
        }

        // Multiple ergonomic candidates available for position cycling & ByShapeId round-trip
        var candidates = ChordCatalog.GetCandidates("Ebmaj7");
        Assert.True(candidates.Count >= 2);
        var second = candidates[1];
        var resolvedById = ChordCatalog.ByShapeId(second.Id);
        Assert.NotNull(resolvedById);
        Assert.Equal(second.Frets, resolvedById!.Frets);
    }

    [Fact]
    public void MusicTheoryCatalog_ComputesInterlockingCagedBoxesAndDiatonicChords()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var cBoxes = MusicTheoryCatalog.ComputeCagedBoxes(tonicPitch: 0, isMinorScale: false, std, maxFret: 17);
        Assert.True(cBoxes.Count >= 5);

        // Verify adjacent CAGED boxes interlock seamlessly: box[i].RightFrets == box[i+1].LeftFrets
        for (var i = 0; i < cBoxes.Count - 1; i++)
            Assert.Equal(cBoxes[i].RightFrets, cBoxes[i + 1].LeftFrets);

        // Relative minor (Am) shares the exact same CAGED positions as C Major
        var amBoxes = MusicTheoryCatalog.ComputeCagedBoxes(tonicPitch: 9, isMinorScale: true, std, maxFret: 17);
        Assert.Equal(cBoxes.Count, amBoxes.Count);
        for (var i = 0; i < cBoxes.Count; i++)
        {
            Assert.Equal(cBoxes[i].ShapeLetter, amBoxes[i].ShapeLetter);
            Assert.Equal(cBoxes[i].LeftFrets, amBoxes[i].LeftFrets);
        }

        // G Major diatonic chords: G, Am, Bm, C, D, Em, F#dim
        var gDiatonic = MusicTheoryCatalog.GetDiatonicChords(tonicPitch: 7, isMinor: false, preferFlats: false);
        Assert.Equal(7, gDiatonic.Count);
        Assert.Equal(["G", "Am", "Bm", "C", "D", "Em", "F#dim"], gDiatonic.Select(d => d.TriadSymbol).ToArray());

        // CAGED 5-shape chord voicings for major/minor/7/maj7/m7: all 5 shapes present, ordered up the neck, 100% valid chord tones
        int[] openPitches = [4, 9, 2, 7, 11, 4];
        foreach (var chordSym in new[] { "C", "G", "Am", "Dm", "G7", "Cmaj7", "Am7" })
        {
            var voicings = MusicTheoryCatalog.GetCagedChordVoicings(chordSym);
            var cagedOnes = voicings.Where(v => v.CagedLetter is not null).ToList();
            Assert.Equal(5, cagedOnes.Count);
            Assert.True(ChordVoicingEngine.TryParseChord(chordSym, out var parsed));

            foreach (var v in cagedOnes)
            {
                for (var s = 0; s < 6; s++)
                {
                    if (v.Shape.Frets[s] is not { } f) continue;
                    var pc = (openPitches[s] + f) % 12;
                    Assert.Contains(pc, parsed.AllPitches);
                }
            }
        }
    }

    [Fact]
    public void MusicTheoryCatalog_ScaleAwareCagedSpan_CoversEveryScaleDegreeWithoutGapsAcrossAll5Shapes()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var cMajor = MusicTheoryCatalog.GetScale("major");
        var cBoxes = MusicTheoryCatalog.ComputeCagedBoxes(tonicPitch: 0, isMinorScale: false, std, maxFret: 17);

        // Verify all 5 primary C Major CAGED shapes include previously missing 4th (F) and 7th (B) degrees
        CagedBoxInstance FindPrimary(string letter) => cBoxes.First(b => b.ShapeLetter == letter);

        var (cL, cR, cMin, cMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(FindPrimary("C"), 0, cMajor, std);
        Assert.Equal((0, 3), (cMin, cMax));
        Assert.True(3 >= cL[2] && 3 <= cR[2]); // 4D fret 3 = F3
        Assert.True(0 >= cL[4] && 0 <= cR[4]); // 2B fret 0 = B3

        var (aL, aR, aMin, aMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(FindPrimary("A"), 0, cMajor, std);
        Assert.Equal((2, 6), (aMin, aMax));
        Assert.True(2 >= aL[1] && 2 <= aR[1]); // 5A fret 2 = B2
        Assert.True(6 >= aL[4] && 6 <= aR[4]); // 2B fret 6 = F4

        var (gL, gR, gMin, gMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(FindPrimary("G"), 0, cMajor, std);
        Assert.Equal((4, 8), (gMin, gMax));
        Assert.True(8 >= gL[1] && 8 <= gR[1]); // 5A fret 8 = F3
        Assert.True(4 >= gL[3] && 4 <= gR[3]); // 3G fret 4 = B3

        var (eL, eR, eMin, eMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(FindPrimary("E"), 0, cMajor, std);
        Assert.Equal((7, 10), (eMin, eMax));
        Assert.True(7 >= eL[0] && 7 <= eR[0]);   // 6E fret 7 = B2
        Assert.True(10 >= eL[3] && 10 <= eR[3]); // 3G fret 10 = F4
        Assert.True(7 >= eL[5] && 7 <= eR[5]);   // 1e fret 7 = B4

        var (dL, dR, dMin, dMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(FindPrimary("D"), 0, cMajor, std);
        Assert.Equal((9, 13), (dMin, dMax));
        Assert.True(13 >= dL[0] && 13 <= dR[0]); // 6E fret 13 = F3
        Assert.True(9 >= dL[2] && 9 <= dR[2]);   // 4D fret 9 = B3
        Assert.True(13 >= dL[5] && 13 <= dR[5]); // 1e fret 13 = F5

        // Verify zero missing scale degrees & zero duplicate pitches across strings for multiple keys and scales
        var testCases = new (int Tonic, string ScaleId)[]
        {
            (0, "major"),
            (7, "major"),
            (9, "natural_minor"),
            (2, "dorian"),
            (4, "minor_blues"),
            (9, "harmonic_minor")
        };

        foreach (var (tonic, scaleId) in testCases)
        {
            var scale = MusicTheoryCatalog.GetScale(scaleId);
            var scaleSet = new HashSet<int>(scale.Intervals.Select(iv => (tonic + iv) % 12));
            var boxes = MusicTheoryCatalog.ComputeCagedBoxes(tonic, scale.IsMinorFamily, std, maxFret: 17);

            foreach (var box in boxes)
            {
                var (lefts, rights, _, _) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(box, tonic, scale, std, capo: 0, maxFret: 17);
                var midis = new List<int>();
                for (var s = 0; s < 6; s++)
                {
                    for (var f = lefts[s]; f <= rights[s]; f++)
                    {
                        var midi = std.OpenMidi[s] + f;
                        if (scaleSet.Contains(midi % 12))
                            midis.Add(midi);
                    }
                }

                // Strictly ascending without duplicates across strings
                for (var i = 1; i < midis.Count; i++)
                    Assert.True(midis[i] > midis[i - 1], $"Duplicate or out-of-order pitch in {scaleId} box {box.ShapeLetter}");

                // Every scale pitch between lowest and highest note in the box must be present
                var expected = Enumerable.Range(midis[0], midis[^1] - midis[0] + 1)
                    .Where(m => scaleSet.Contains(m % 12))
                    .ToList();
                Assert.Equal(expected, midis);
            }
        }

        // Capo resilience: C Major G-shape with Capo 5 shifts B3 from 3G fret 4 (< capo) to 4D fret 9 without losing notes
        var (gCapoL, gCapoR, gCapoMin, gCapoMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(
            FindPrimary("G"), 0, cMajor, std, capo: 5, maxFret: 17);
        Assert.Equal((5, 9), (gCapoMin, gCapoMax));
        Assert.True(9 >= gCapoL[2] && 9 <= gCapoR[2]); // 4D fret 9 = B3
        Assert.All(gCapoL, f => Assert.True(f >= 5));

        // Pentatonic scales must preserve the exact interlocking CAGED span unmodified
        var majPent = MusicTheoryCatalog.GetScale("major_pent");
        var aBox = FindPrimary("A");
        var (pL, pR, pMin, pMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(aBox, 0, majPent, std);
        Assert.Equal(aBox.LeftFrets, pL);
        Assert.Equal(aBox.RightFrets, pR);
        Assert.Equal((aBox.MinFret, aBox.MaxFret), (pMin, pMax));
    }

    [Fact]
    public void MusicTheoryCatalog_DecodesChordStringsAndSynthesizesAudioWav()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var cShape = ChordCatalog.ByName("C");
        Assert.NotNull(cShape);

        var decoded = MusicTheoryCatalog.DecodeChordStrings(cShape!, tonicPitch: 0, std, capo: 0, preferFlats: false);
        Assert.Equal(6, decoded.Count);
        Assert.Equal(["×", "C3", "E3", "G3", "C4", "E4"], decoded.Select(d => d.NoteWithOctave).ToArray());
        Assert.Equal(["—", "R", "3", "5", "R", "3"], decoded.Select(d => d.IntervalLabel).ToArray());
        Assert.Equal(["—", "1", "3", "5", "1", "3"], decoded.Select(d => d.ScaleDegreeLabel).ToArray());

        // Progression suggestions: smooth voice leading & richer harmony
        var smooth = MusicTheoryCatalog.SuggestSmootherProgressions(["C", "G", "Am", "F"], preferFlats: false);
        Assert.NotEmpty(smooth);
        Assert.Contains(smooth[0].Chords, c => c.Contains('/'));

        var richer = MusicTheoryCatalog.SuggestRicherProgressions(["C", "G", "Am", "F"], tonicPitch: 0, isMinor: false);
        Assert.NotEmpty(richer);
        Assert.Equal(4, richer[0].Chords.Count);

        // Karplus-Strong plucked acoustic WAV output header & non-silent payload
        var wav = GuitarAudioService.SynthesizeMixedNotes([(48, 0, 260), (52, 30, 260), (55, 60, 260)]);
        Assert.True(wav.Length > 44);
        Assert.Equal((byte)'R', wav[0]);
        Assert.Equal((byte)'I', wav[1]);
        Assert.Equal((byte)'F', wav[2]);
        Assert.Equal((byte)'F', wav[3]);
        Assert.Equal((byte)'W', wav[8]);
        Assert.Equal((byte)'A', wav[9]);
        Assert.Equal((byte)'V', wav[10]);
        Assert.Equal((byte)'E', wav[11]);
    }

    [Fact]
    public void LibraryStore_PersistsTheoryNotesRoundTrip()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "XianpuTests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var store = new LibraryStore(tempDir);
            var lib = new LibraryData();
            lib.Songs.Add(new SongModel { Title = "测试曲" });
            lib.TheoryNotes.Add(new TheoryNoteItem
            {
                Title = "G 调 E 指型五声连奏",
                Tag = "CAGED",
                TonicPitch = 7,
                ScaleId = "major_pent",
                ActiveCagedFilter = "E",
                TuningId = "standard",
                Capo = 2,
                HighlightChord = "G",
                Content = "第 3 品 E 指型接第 5 品 D 指型非常顺手。"
            });

            lib.DrillBestBpms["u2_28_disp_beat"] = 108;
            lib.DrillBpmHistory["u2_28_disp_beat"] =
            [
                new DrillBpmHistoryEntry { Bpm = 84 },
                new DrillBpmHistoryEntry { Bpm = 96 },
                new DrillBpmHistoryEntry { Bpm = 108 }
            ];
            lib.WorkoutLogs.Add(new WorkoutLogEntry { DateKey = "2026-11-27", Minutes = 15, CompletedDrills = 4 });
            lib.CompletedTheoryLessons.Add("u1_01_semitones");
            lib.CompletedTheoryLessons.Add("u8_24_ear_transcribing");

            store.Save(lib);
            var reloaded = store.Load();
            Assert.Single(reloaded.TheoryNotes);
            var note = reloaded.TheoryNotes[0];
            Assert.Equal("G 调 E 指型五声连奏", note.Title);
            Assert.Equal("CAGED", note.Tag);
            Assert.Equal(7, note.TonicPitch);
            Assert.Equal("E", note.ActiveCagedFilter);
            Assert.Equal(2, note.Capo);
            Assert.Equal("G", note.HighlightChord);
            Assert.Equal(108, reloaded.DrillBestBpms["u2_28_disp_beat"]);
            Assert.Equal([84, 96, 108], reloaded.DrillBpmHistory["u2_28_disp_beat"].Select(x => x.Bpm).ToArray());
            Assert.Single(reloaded.WorkoutLogs);
            Assert.Equal(15, reloaded.WorkoutLogs[0].Minutes);
            Assert.Equal(["u1_01_semitones", "u8_24_ear_transcribing"], reloaded.CompletedTheoryLessons);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void ScaleDrillCatalog_GeneratesValidSequencesSkipsArpeggiosAndSinglePosCircleOfFifths()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        Assert.True(ScaleDrillCatalog.Presets.Count >= 28);

        // 1. Validate every preset generates valid playable TAB bars and events
        foreach (var preset in ScaleDrillCatalog.Presets)
        {
            var scale = MusicTheoryCatalog.GetScale(preset.RecommendedScaleId);
            var drill = ScaleDrillCatalog.Generate(
                tonicPitch: 0,
                scale: scale,
                tuning: std,
                capo: 0,
                activeCagedFilter: "G",
                posMode: preset.DefaultPosMode,
                pattern: preset.Pattern,
                subdivision: preset.Subdivision,
                accentMode: preset.Accent);

            Assert.NotEmpty(drill.Section.Bars);
            Assert.NotEmpty(drill.Events);
            foreach (var ev in drill.Events)
            {
                Assert.InRange(ev.StringIdx, 0, 5);
                Assert.InRange(ev.Fret, 0, FretboardCanvas.TotalFrets);
                Assert.Equal(std.OpenMidi[ev.StringIdx] + ev.Fret, ev.Midi);
            }
        }

        // 2. Verify 3-against-4 cross-beat accent displacement (every 3rd sixteenth note accented)
        var crossDrill = ScaleDrillCatalog.Generate(
            tonicPitch: 9,
            scale: MusicTheoryCatalog.GetScale("minor_pent"),
            tuning: std,
            capo: 0,
            activeCagedFilter: "G",
            posMode: DrillPositionMode.FollowCaged,
            pattern: DrillPatternKind.Seq3,
            subdivision: DrillSubdivision.Sixteenth,
            accentMode: DrillAccentMode.GroupOf3CrossBeat);
        Assert.Equal(16, crossDrill.Section.ColumnsPerBar);
        for (var i = 0; i < Math.Min(12, crossDrill.Events.Count); i++)
            Assert.Equal(i % 3 == 0, crossDrill.Events[i].IsAccent);

        // 3. Verify Single-Position Circle of Fourths (Lesson 58): 5 distinct keys & all 5 CAGED shapes inside frets 5..9!
        var cofDrill = ScaleDrillCatalog.Generate(
            tonicPitch: 0,
            scale: MusicTheoryCatalog.GetScale("major_pent"),
            tuning: std,
            capo: 0,
            activeCagedFilter: "ALL",
            posMode: DrillPositionMode.FixedWindow5To8,
            pattern: DrillPatternKind.CircleOf4thsPentatonic,
            subdivision: DrillSubdivision.Eighth,
            accentMode: DrillAccentMode.BeatDownbeat);

        var distinctKeys = cofDrill.Events.Select(e => e.EffectiveTonicPitch).Distinct().ToList();
        var distinctCaged = cofDrill.Events.Select(e => e.EffectiveCagedLetter).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        Assert.Equal([0, 5, 10, 3, 8], distinctKeys); // C -> F -> Bb -> Eb -> Ab
        Assert.Equal(5, distinctCaged.Count);         // Covers all 5 C-A-G-E-D shapes in one position!
        Assert.All(cofDrill.Events, ev => Assert.InRange(ev.Fret, 5, 9));

        // 4. Verify single-step pluck + woodblock click audio mixer produces valid RIFF WAVE
        var stepWav = GuitarAudioService.SynthesizeDrillStepWav(midiNote: 60, isNoteAccent: true, playClick: true, isDownbeatClick: true);
        Assert.True(stepWav.Length > 44);
        Assert.Equal((byte)'R', stepWav[0]);
        Assert.Equal((byte)'W', stepWav[8]);

        // 5. Verify 3NPS 7-position engine produces strictly 3 ascending scale notes per string
        var npsBoxes = MusicTheoryCatalog.ComputeThreeNpsBoxes(tonicPitch: 7, MusicTheoryCatalog.GetScale("major"), std, maxFret: 17);
        Assert.True(npsBoxes.Count >= 5);
        foreach (var box in npsBoxes)
        {
            var prevMidi = -1;
            for (var s = 0; s < 6; s++)
            {
                Assert.Equal(3, box.StringFrets[s].Length);
                foreach (var f in box.StringFrets[s])
                {
                    var m = std.OpenMidi[s] + f;
                    Assert.True(m > prevMidi);
                    prevMidi = m;
                }
            }
        }

        // 6. Verify 12-key Grand Slam Circle of Fourths in custom window (7..10 frets) + Slide Highway slide links
        var cof12 = ScaleDrillCatalog.Generate(
            tonicPitch: 0,
            scale: MusicTheoryCatalog.GetScale("major_pent"),
            tuning: std,
            capo: 0,
            activeCagedFilter: "ALL",
            posMode: DrillPositionMode.FixedWindow5To8,
            pattern: DrillPatternKind.CircleOf4thsPentatonic,
            subdivision: DrillSubdivision.Eighth,
            accentMode: DrillAccentMode.BeatDownbeat,
            fixedWindowStartFret: 7,
            cofKeyCount: 12,
            cofBarsPerKey: 1);
        Assert.Equal(12, cof12.Events.Select(e => e.EffectiveTonicPitch).Distinct().Count());
        Assert.All(cof12.Events, ev => Assert.InRange(ev.Fret, 7, 11));

        var slideDrill = ScaleDrillCatalog.Generate(
            tonicPitch: 9,
            scale: MusicTheoryCatalog.GetScale("minor_pent"),
            tuning: std,
            capo: 0,
            activeCagedFilter: "ALL",
            posMode: DrillPositionMode.FollowCaged,
            pattern: DrillPatternKind.SlideHighwayMinorPent,
            subdivision: DrillSubdivision.Eighth,
            accentMode: DrillAccentMode.BeatDownbeat);
        Assert.Contains(slideDrill.Section.Bars.SelectMany(b => b.Notes), n => n.LinkToNext == TabLinkKind.Slide);
    }

    [Fact]
    public void MusicTheoryCatalog_Lessons_HaveComplete4Tiers28LessonsGlossaryOverlaysAndSolvableQuizzes()
    {
        var lessons = MusicTheoryCatalog.Lessons;
        Assert.Equal(28, lessons.Count);
        Assert.Equal(28, lessons.Select(l => l.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count());
        Assert.Equal(8, lessons.Select(l => l.UnitName).Distinct().Count());

        Assert.Equal(7, lessons.Count(l => l.Tier == TheoryLessonTier.Beginner));
        Assert.Equal(7, lessons.Count(l => l.Tier == TheoryLessonTier.Intermediate));
        Assert.Equal(6, lessons.Count(l => l.Tier == TheoryLessonTier.Advanced));
        Assert.Equal(8, lessons.Count(l => l.Tier == TheoryLessonTier.Master));

        // Backward compatibility: verify legacy lesson IDs remain intact so existing user completion records survive
        string[] legacyIds =
        [
            "u1_01_semitones", "u1_02_landmarks", "u1_03_octaves",
            "u2_04_intervals", "u2_05_triads_sus", "u2_06_seventh_chords",
            "u3_07_pentatonic_secret", "u3_08_relative_minor", "u3_09_blues_note", "u3_10_modes",
            "u4_11_caged_core", "u4_12_caged_five_shapes", "u4_13_minor_caged", "u4_14_caged_transpose_target",
            "u5_15_three_nps", "u5_16_hybrid_navigation",
            "u6_17_diatonic_family", "u6_18_harmonic_function", "u6_19_circle_of_fifths",
            "u7_20_slash_bassline", "u7_21_secondary_dominants", "u7_22_modal_interchange",
            "u8_23_capo_math", "u8_24_ear_transcribing"
        ];
        foreach (var legacyId in legacyIds)
            Assert.Contains(lessons, l => string.Equals(l.Id, legacyId, StringComparison.OrdinalIgnoreCase));

        var quizCount = 0;
        var compareCount = 0;
        var overlayCount = 0;

        foreach (var lesson in lessons)
        {
            Assert.True(lesson.Steps.Count >= 3, $"Lesson {lesson.Id} should have at least 3 steps.");
            Assert.NotNull(lesson.Glossary);
            Assert.True(lesson.Glossary!.Count >= 3, $"Lesson {lesson.Id} should teach at least 3 bilingual glossary terms.");
            foreach (var term in lesson.Glossary)
            {
                Assert.False(string.IsNullOrWhiteSpace(term.TermCn));
                Assert.False(string.IsNullOrWhiteSpace(term.TermEn));
                Assert.False(string.IsNullOrWhiteSpace(term.PlainMeaning));
            }

            if (!string.IsNullOrWhiteSpace(lesson.PracticeDrillId))
                Assert.Contains(ScaleDrillCatalog.Presets, p => p.Id == lesson.PracticeDrillId);

            if (!string.IsNullOrWhiteSpace(lesson.PracticeChordSymbol))
                Assert.NotNull(ChordCatalog.ByName(lesson.PracticeChordSymbol));

            if (!string.IsNullOrWhiteSpace(lesson.PracticeProgressionId))
                Assert.Contains(MusicTheoryCatalog.ProgressionPresets, p => p.Id == lesson.PracticeProgressionId);

            if (!string.IsNullOrWhiteSpace(lesson.PracticeGrooveId))
                Assert.Contains(GroovePatternCatalog.Presets, p => p.Id == lesson.PracticeGrooveId);

            if (!string.IsNullOrWhiteSpace(lesson.CustomProgressionChords))
            {
                foreach (var sym in lesson.CustomProgressionChords.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                    Assert.NotNull(ChordCatalog.ByName(sym));
            }

            foreach (var step in lesson.Steps)
            {
                Assert.False(string.IsNullOrWhiteSpace(step.KeyFormula), $"Step {lesson.Id}/{step.StepTitle} missing KeyFormula.");
                if (!string.IsNullOrWhiteSpace(step.HighlightChord))
                    Assert.NotNull(ChordCatalog.ByName(step.HighlightChord));

                if (step.Overlay is { } ov)
                {
                    overlayCount++;
                    if (ov.VisibleStrings is { Length: > 0 } vs)
                        Assert.All(vs, s => Assert.InRange(s, 0, 5));
                    if (ov.Arrows is { Count: > 0 } arrows)
                    {
                        foreach (var a in arrows)
                        {
                            Assert.InRange(a.FromStr, 0, 5);
                            Assert.InRange(a.ToStr, 0, 5);
                            Assert.InRange(a.FromFret, 0, FretboardCanvas.TotalFrets);
                            Assert.InRange(a.ToFret, 0, FretboardCanvas.TotalFrets);
                        }
                    }
                }

                if (step.CompareItems is { Count: > 0 } cmpList)
                {
                    compareCount++;
                    foreach (var cmp in cmpList)
                    {
                        if (!string.IsNullOrWhiteSpace(cmp.ChordSymbol))
                            Assert.NotNull(ChordCatalog.ByName(cmp.ChordSymbol));
                    }
                }

                if (step.Quiz is { } quiz)
                {
                    quizCount++;
                    var tuning = MusicTheoryCatalog.GetTuning(step.TuningId);
                    var solvable = false;
                    for (var s = 0; s < 6; s++)
                    {
                        if (quiz.RequiredStringIdx is { } reqS && reqS != s) continue;
                        for (var f = step.Capo; f <= FretboardCanvas.TotalFrets; f++)
                        {
                            if (quiz.MinFret is { } minF && f < minF) continue;
                            if (quiz.MaxFret is { } maxF && f > maxF) continue;
                            var pc = (tuning.OpenMidi[s] + f) % 12;
                            if (pc == ((quiz.TargetPitchClass % 12) + 12) % 12)
                            {
                                solvable = true;
                                break;
                            }
                        }
                        if (solvable) break;
                    }
                    Assert.True(solvable, $"Quiz in {lesson.Id} ({step.StepTitle}) has no valid clickable fret on neck!");
                }
            }
        }

        Assert.True(quizCount >= 22);
        Assert.True(compareCount >= 14);
        Assert.True(overlayCount >= 30);
    }

    [Fact]
    public void TabPlaybackAndPersistence_ExpandsVoltaRepeatsTiesRestsAndPreservesExtendedMarkings()
    {
        var section = new TabSection
        {
            Title = "前奏测试",
            TimeSignature = "4/4",
            ColumnsPerBar = 4,
            Bars =
            [
                // Bar 0: ||: C chord mark + fret 0 on 1e tied across barline
                new TabBar
                {
                    ColumnCount = 4,
                    RepeatStart = true,
                    ChordMarks = [new TabChordMark { Column = 0, Text = "C" }],
                    Notes =
                    [
                        new TabNote { Column = 0, StringIndex = 0, Fret = "0", Technique = TabNoteTechnique.Tap },
                        new TabNote { Column = 2, StringIndex = 0, Fret = "3", LinkToNext = TabLinkKind.Tie }
                    ],
                    ColumnMetas =
                    [
                        new TabColumnMeta { Column = 0, Accent = true, LetRing = true, TupletGroup = 3 },
                        new TabColumnMeta { Column = 1, IsRest = true, Duration = TabDuration.Quarter }
                    ]
                },
                // Bar 1: 1st ending [1. ... :||] with RepeatCount = 2, receives tie on col 0, Slap on col 2
                new TabBar
                {
                    ColumnCount = 4,
                    RepeatEnd = true,
                    RepeatCount = 2,
                    AlternateEnding = 1,
                    Notes = [new TabNote { Column = 0, StringIndex = 0, Fret = "3" }],
                    ColumnMetas = [new TabColumnMeta { Column = 2, Strum = TabStrumKind.Slap }]
                },
                // Bar 2: 2nd ending [2. ...] played on pass 2 after skipping Bar 1
                new TabBar
                {
                    ColumnCount = 4,
                    AlternateEnding = 2,
                    Notes = [new TabNote { Column = 0, StringIndex = 1, Fret = "1" }]
                }
            ]
        };

        var song = new SongModel { Title = "TAB 扩展记号持久化", ShowChordGuide = true, TabSections = [section] };
        var tempDir = Path.Combine(Path.GetTempPath(), "XianpuTabTests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var filePath = Path.Combine(tempDir, "test.xianpu.json");
            LibraryStore.SaveSongProject(song, filePath);
            var reloaded = LibraryStore.LoadSongProject(filePath);

            Assert.True(reloaded.ShowChordGuide);
            var rTab = Assert.Single(reloaded.TabSections);
            Assert.Equal(3, rTab.Bars.Count);
            Assert.Equal(TabNoteTechnique.Tap, rTab.Bars[0].Notes[0].Technique);
            Assert.True(rTab.Bars[0].ColumnMetas[0].Accent);
            Assert.True(rTab.Bars[0].ColumnMetas[0].LetRing);
            Assert.Equal(3, rTab.Bars[0].ColumnMetas[0].TupletGroup);
            Assert.Equal(1, rTab.Bars[1].AlternateEnding);
            Assert.Equal(2, rTab.Bars[2].AlternateEnding);
            Assert.Equal(TabStrumKind.Slap, rTab.Bars[1].ColumnMetas[0].Strum);

            // Verify playback expansion: Pass 1 plays Bar 0 -> Bar 1; Pass 2 plays Bar 0 -> skips Bar 1 -> plays Bar 2!
            var steps = TabPainter.BuildPlaybackSteps(rTab, MusicTheoryCatalog.Tunings[0], capo: 0);
            var visitedBars = steps.Select(s => s.BarIndex).Distinct().ToList();
            Assert.Equal([0, 1, 2], visitedBars);

            // Verify Bar 0 appears twice due to ||: ... :|| repeat
            var barSequence = new List<int>();
            foreach (var st in steps)
            {
                if (barSequence.Count == 0 || barSequence[^1] != st.BarIndex)
                    barSequence.Add(st.BarIndex);
            }
            Assert.Equal([0, 1, 0, 2], barSequence);

            // Verify rest step and percussive slap audio synthesis
            Assert.Contains(steps, s => s.IsRest);
            var slapStep = Assert.Single(steps, s => s.IsSlap);
            var slapWav = GuitarAudioService.SynthesizeTabStepWav(slapStep, 360);
            Assert.True(slapWav.Length > 44);
        }
        finally
        {
            if (Directory.Exists(tempDir))
                Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public void ScoreSurface_FourChordDiagramLine_StretchesCleanlyAndSeparatesFlowRows()
    {
        Exception? threadEx = null;
        var thread = new Thread(() =>
        {
            try
            {
                var song = new SongModel
                {
                    Title = "四和弦防拥挤测试",
                    ColumnMode = 0, // 合行紧凑
                    ChordDisplayMode = "diagram",
                    ShowChordGuide = false,
                    Lines =
                    [
                        new LyricLine
                        {
                            Text = "我把这一刻写成歌",
                            Chords =
                            [
                                new ChordPlacement { Position = 0, Name = "C" },
                                new ChordPlacement { Position = 1, Name = "G/B" }, // Adjacent character!
                                new ChordPlacement { Position = 4, Name = "Am7" },
                                new ChordPlacement { Position = 7, Name = "Fmaj7" }
                            ]
                        },
                        new LyricLine
                        {
                            Text = "风吹过安静的街",
                            Chords =
                            [
                                new ChordPlacement { Position = 0, Name = "Dm7" },
                                new ChordPlacement { Position = 2, Name = "G7" },
                                new ChordPlacement { Position = 4, Name = "Em7" },
                                new ChordPlacement { Position = 6, Name = "Am" }
                            ]
                        }
                    ]
                };

                var surface = new ScoreSurface();
                surface.SetSong(song);

                // Adjacent characters 0 and 1 must be dynamically stretched wide enough for two chord diagrams
                var rect0 = surface.GetAnchorRect(new ChordAnchor(0, 0));
                var rect1 = surface.GetAnchorRect(new ChordAnchor(0, 1));
                Assert.True((rect1.X + rect1.Width / 2) - (rect0.X + rect0.Width / 2) >= 70.0);

                // Two 4-chord lines in diagram mode must NOT be crammed onto the same horizontal row
                var line0Rect = surface.GetAnchorRect(new ChordAnchor(0, 0));
                var line1Rect = surface.GetAnchorRect(new ChordAnchor(1, 0));
                Assert.True(line1Rect.Y > line0Rect.Y + 60.0);

                // Enabling ShowChordGuide renders Top Chord Guide and shifts score body down cleanly
                var heightWithoutGuide = surface.Height;
                song.ShowChordGuide = true;
                surface.Rebuild();
                Assert.Equal(8, surface.ChordGuideCount);
                Assert.True(surface.Height > heightWithoutGuide + 60.0);

                // First-diagram mode keeps first appearance as full diagram and collapses repeated lines cleanly
                song.ShowChordGuide = false;
                for (var r = 0; r < 4; r++)
                {
                    song.Lines.Add(new LyricLine
                    {
                        Text = $"同样的旋律第{r + 1}次再次响起在安静的夜里",
                        Chords =
                        [
                            new ChordPlacement { Position = 0, Name = "C" },
                            new ChordPlacement { Position = 5, Name = "Am7" },
                            new ChordPlacement { Position = 10, Name = "Dm7" },
                            new ChordPlacement { Position = 14, Name = "G7" }
                        ]
                    });
                }
                song.ChordDisplayMode = "diagram";
                surface.Rebuild();
                var fullDiagramHeight = surface.Height;

                song.ChordDisplayMode = "first-diagram";
                surface.Rebuild();
                var firstDiagramHeight = surface.Height;
                Assert.True(firstDiagramHeight < fullDiagramHeight);
            }
            catch (Exception ex)
            {
                threadEx = ex;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();

        if (threadEx is not null)
            throw new Exception("STA ScoreSurface test failed", threadEx);
    }

    [Fact]
    public void ReverseChordFinder_AndCustomTuningVoicings_WorkAccurately()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var dropD = MusicTheoryCatalog.GetTuning("drop_d");
        var dadgad = MusicTheoryCatalog.GetTuning("dadgad");

        // 1. Standard C major open chord
        var cMatches = ChordVoicingEngine.IdentifyChordFromFrets([null, 3, 2, 0, 1, 0], std, capo: 0);
        Assert.NotEmpty(cMatches);
        Assert.Equal("C", cMatches[0].Symbol);

        // 2. First-inversion slash chord D/F#
        var dfMatches = ChordVoicingEngine.IdentifyChordFromFrets([2, 0, 0, 2, 3, 2], std, capo: 0);
        Assert.NotEmpty(dfMatches);
        Assert.Equal("D/F#", dfMatches[0].Symbol);

        // 3. Hybrid Pop/Gospel slash chord F/G (G-x-F-A-C-F)
        var fgMatches = ChordVoicingEngine.IdentifyChordFromFrets([3, null, 3, 2, 1, 1], std, capo: 0);
        Assert.Contains(fgMatches, m => m.Symbol == "F/G");

        // 4. Drop D open D major (0-0-0-2-3-2)
        var dropDMatches = ChordVoicingEngine.IdentifyChordFromFrets([0, 0, 0, 2, 3, 2], dropD, capo: 0);
        Assert.NotEmpty(dropDMatches);
        Assert.Equal("D", dropDMatches[0].Symbol);

        // 5. Custom tuning voicing solver produces 100% pitch-accurate voicings in Drop D and DADGAD
        var dInDropD = ChordVoicingEngine.DeriveCandidatesForTuning("D", dropD, capo: 0);
        Assert.NotEmpty(dInDropD);
        Assert.True(ChordVoicingEngine.TryParseChord("D", out var parsedD));
        foreach (var shape in dInDropD)
        {
            for (var s = 0; s < 6; s++)
            {
                if (shape.Frets[s] is not { } f) continue;
                var pc = ((dropD.OpenMidi[s] + f) % 12 + 12) % 12;
                Assert.Contains(pc, parsedD.AllPitches);
            }
        }

        var gInDadgad = ChordVoicingEngine.DeriveCandidatesForTuning("G", dadgad, capo: 0);
        Assert.NotEmpty(gInDadgad);
        Assert.True(ChordVoicingEngine.TryParseChord("G", out var parsedG));
        foreach (var shape in gInDadgad)
        {
            for (var s = 0; s < 6; s++)
            {
                if (shape.Frets[s] is not { } f) continue;
                var pc = ((dadgad.OpenMidi[s] + f) % 12 + 12) % 12;
                Assert.Contains(pc, parsedG.AllPitches);
            }
        }
    }

    [Fact]
    public void TriadStringSets_ShellVoicings_AndVoiceLeading_MinimizeFretMotion()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");

        var triads123 = MusicTheoryCatalog.GetVoicingsByLens("C", std, 0, VoicingLensKind.Triads123);
        Assert.True(triads123.Count >= 3);
        foreach (var v in triads123)
        {
            Assert.Null(v.Shape.Frets[0]);
            Assert.Null(v.Shape.Frets[1]);
            Assert.Null(v.Shape.Frets[2]);
            Assert.NotNull(v.Shape.Frets[3]);
            Assert.NotNull(v.Shape.Frets[4]);
            Assert.NotNull(v.Shape.Frets[5]);
        }

        var triads234 = MusicTheoryCatalog.GetVoicingsByLens("Am", std, 0, VoicingLensKind.Triads234);
        Assert.True(triads234.Count >= 3);
        foreach (var v in triads234)
        {
            Assert.NotNull(v.Shape.Frets[2]);
            Assert.NotNull(v.Shape.Frets[3]);
            Assert.NotNull(v.Shape.Frets[4]);
        }

        var shells = MusicTheoryCatalog.GetVoicingsByLens("Cmaj7", std, 0, VoicingLensKind.ShellVoicings);
        Assert.NotEmpty(shells);
        foreach (var v in shells)
            Assert.Equal(3, v.Shape.Frets.Count(f => f.HasValue));

        var voiceLed = MusicTheoryCatalog.ComputeVoiceLedProgression(
            ["C", "G", "Am", "F"],
            std,
            capo: 0,
            anchorFret: 5,
            lens: VoicingLensKind.Triads234);
        Assert.Equal(4, voiceLed.Count);
        for (var i = 1; i < voiceLed.Count; i++)
            Assert.True(voiceLed[i].FretShiftFromPrev <= 3.5);
    }

    [Fact]
    public void SongHarmonyAnalyzer_RecommendsZeroBarreCapo_AndClassifiesHarmony()
    {
        // 1. Secondary dominant & modal interchange classification in C major
        var e7InC = SongHarmonyAnalyzer.ClassifyChordInKey("E7", tonicPitch: 0, isMinorKey: false);
        Assert.Equal(HarmonicRoleKind.SecondaryDominant, e7InC.Kind);
        Assert.Contains("vi", e7InC.Roman);

        var fmInC = SongHarmonyAnalyzer.ClassifyChordInKey("Fm", tonicPitch: 0, isMinorKey: false);
        Assert.Equal(HarmonicRoleKind.ModalInterchange, fmInC.Kind);
        Assert.Equal("iv", fmInC.Roman);

        // 2. Bb Major 1-5-6-4 song without Capo (4/4 barres) -> recommends G Major + Capo 3 with ZERO barres!
        var bbSong = new SongModel
        {
            Title = "降B调测试曲",
            OriginalKey = "Bb",
            SelectedKey = "Bb",
            Capo = "不夹",
            Lines =
            [
                new LyricLine
                {
                    Text = "故事的小黄花从出生那年就飘着",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Bb" },
                        new ChordPlacement { Position = 4, Name = "F" },
                        new ChordPlacement { Position = 8, Name = "Gm" },
                        new ChordPlacement { Position = 12, Name = "Eb" }
                    ]
                }
            ]
        };

        var report = SongHarmonyAnalyzer.AnalyzeSong(bbSong, maxRecommendations: 4);
        Assert.Equal("Bb", report.ConcertKey);
        Assert.Equal(4, report.CurrentBarreOccurrences);
        Assert.Equal("G", report.CapoRecommendations[0].TargetKey);
        Assert.Equal(3, report.CapoRecommendations[0].CapoFret);
        Assert.Equal(0, report.CapoRecommendations[0].BarreOccurrences);
        Assert.NotEmpty(report.DetectedPatterns);
    }

    [Fact]
    public void DoubleStopDrills_GeneratePolyphonicDyads_AndSynthesizeDualStringWav()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var major = MusicTheoryCatalog.GetScale("major");

        (DrillPatternKind Kind, int[] AllowedSemiDiffs)[] cases =
        [
            (DrillPatternKind.DoubleStop3rds_12, [3, 4]),
            (DrillPatternKind.DoubleStop3rds_23, [3, 4]),
            (DrillPatternKind.DoubleStop6ths_13, [8, 9]),
            (DrillPatternKind.DoubleStop6ths_24, [8, 9]),
            (DrillPatternKind.DoubleStop10ths, [15, 16])
        ];

        foreach (var (kind, allowedDiffs) in cases)
        {
            var drill = ScaleDrillCatalog.Generate(
                tonicPitch: 0,
                scale: major,
                tuning: std,
                capo: 0,
                activeCagedFilter: "ALL",
                posMode: DrillPositionMode.FollowCaged,
                pattern: kind,
                subdivision: DrillSubdivision.Eighth,
                accentMode: DrillAccentMode.BeatDownbeat);

            Assert.NotEmpty(drill.Events);
            foreach (var ev in drill.Events)
            {
                Assert.NotNull(ev.SecondaryStringIdx);
                Assert.NotNull(ev.SecondaryFret);
                Assert.NotNull(ev.SecondaryMidi);
                Assert.Contains(ev.SecondaryMidi!.Value - ev.Midi, allowedDiffs);
            }
        }

        // Verify polyphonic drill WAV synthesis with secondary dyad + woodblock click
        var wav = GuitarAudioService.SynthesizeDrillStepWav(
            midiNote: 60,
            isNoteAccent: true,
            playClick: true,
            isDownbeatClick: true,
            durationMs: 360,
            masterVolume: 0.8,
            secondaryMidiNote: 64);
        Assert.True(wav.Length > 1000);
        Assert.Equal((byte)'R', wav[0]);
        Assert.Equal((byte)'W', wav[8]);
    }

    [Fact]
    public void GroovePatternCatalog_GeneratesPlayableTabSectionsAcrossAll16PresetsAndSplitBars()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var dropD = MusicTheoryCatalog.GetTuning("drop_d");

        Assert.Equal(16, GroovePatternCatalog.Presets.Count);

        var prog4 = new List<ProgressionStep>
        {
            new("C", "I", 4),
            new("G/B", "V", 4),
            new("Am7", "vi7", 4),
            new("Fmaj7", "IVmaj7", 4)
        };

        foreach (var preset in GroovePatternCatalog.Presets)
        {
            var sec = GroovePatternCatalog.GenerateTabSection(preset, prog4, std, capo: 2, TabSectionKind.Intro);
            Assert.Equal(4, sec.Bars.Count);
            Assert.Equal(preset.TimeSignature, sec.TimeSignature);
            Assert.Equal(preset.ColumnsPerBar, sec.ColumnsPerBar);

            var playback = TabPainter.BuildPlaybackSteps(sec, std, capo: 2);
            Assert.NotEmpty(playback);
            Assert.Contains(playback, s => s.MidiNotes.Count > 0 || s.IsSlap);
        }

        // Verify two consecutive 2-beat chords pair cleanly into a single 4/4 split bar!
        var splitProg = new List<ProgressionStep>
        {
            new("D", "I", 2),
            new("A/C#", "V", 2),
            new("Bm7", "vi7", 4)
        };
        var splitSec = GroovePatternCatalog.GenerateTabSection(GroovePatternCatalog.Presets[0], splitProg, dropD, capo: 0, TabSectionKind.Outro);
        Assert.Equal(2, splitSec.Bars.Count);
        Assert.Equal(2, splitSec.Bars[0].ChordMarks.Count);
    }

    [Fact]
    public void LibraryStore_PersistsEarTrainingStatsRoundTrip()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "XianpuEarTests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        try
        {
            var store = new LibraryStore(tempDir);
            var lib = new LibraryData
            {
                EarTotalAttempts = 25,
                EarTotalCorrect = 22,
                EarBestStreak = 11
            };
            store.Save(lib);

            var reloaded = store.Load();
            Assert.Equal(25, reloaded.EarTotalAttempts);
            Assert.Equal(22, reloaded.EarTotalCorrect);
            Assert.Equal(11, reloaded.EarBestStreak);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void LrcImporter_ReadFile_RejectsBinaryMp3Payload()
    {
        var tempMp3 = Path.Combine(Path.GetTempPath(), $"xianpu_fake_mp3_{Guid.NewGuid():N}.mp3");
        try
        {
            // Simulated ID3v2 header + MP3 frame bytes containing NULs
            var bytes = new byte[1024];
            bytes[0] = (byte)'I';
            bytes[1] = (byte)'D';
            bytes[2] = (byte)'3';
            bytes[3] = 0x03;
            bytes[4] = 0x00; // NUL byte
            bytes[10] = 0xFF;
            bytes[11] = 0xFB;
            File.WriteAllBytes(tempMp3, bytes);

            var ex = Assert.Throws<InvalidDataException>(() => LrcImporter.ReadFile(tempMp3));
            Assert.Contains("二进制", ex.Message);
        }
        finally
        {
            if (File.Exists(tempMp3)) File.Delete(tempMp3);
        }
    }

    [Fact]
    public void PartAnalyzer_HandlesAbnormallyLargeLineCountWithoutCpuSpike()
    {
        var lines = Enumerable.Range(0, 1500)
            .Select(i => new LyricLine { Text = $"测试歌词第 {i} 行内容" })
            .ToList();

        var sw = System.Diagnostics.Stopwatch.StartNew();
        PartAnalyzer.AutoSegment(lines);
        var parts = PartAnalyzer.BuildParts(lines);
        sw.Stop();

        Assert.NotEmpty(parts);
        Assert.True(sw.ElapsedMilliseconds < 1500, $"PartAnalyzer took too long: {sw.ElapsedMilliseconds}ms");
    }

    [Fact]
    public void ChordCatalog_Resolve_PreservesEnharmonicDisplayNameAndSlashAliases()
    {
        var dbFromCSharp = ChordCatalog.Resolve("barre-A-C#", "Db");
        Assert.NotNull(dbFromCSharp);
        Assert.Equal("Db", dbFromCSharp!.Name);

        var slashGb = ChordCatalog.ByName("D/Gb");
        Assert.NotNull(slashGb);
        Assert.Equal("D/Gb", slashGb!.Name);

        var halfDim = ChordCatalog.ByName("Bm7b5");
        Assert.NotNull(halfDim);
        Assert.Equal("Bm7b5", halfDim!.Name);
    }

    [Fact]
    public void ChordVoicingEngine_DerivesClean13thChordsWithoutNatural11AvoidNote()
    {
        var g13 = ChordVoicingEngine.DeriveCandidates("G13", 6);
        Assert.NotEmpty(g13);
        var e13 = ChordVoicingEngine.DeriveCandidates("E13", 6);
        Assert.NotEmpty(e13);
        // E13 open template [0, 2, 0, 1, 2, 0] contains E(4), B(11), D(2), G#(8), C#(1) — no natural 11th A(9)
        Assert.Contains(e13, s => s.Frets.SequenceEqual(new int?[] { 0, 2, 0, 1, 2, 0 }));
    }

    [Fact]
    public void SongHarmonyAnalyzer_ClassifiesSus4AndMinorNumeralsAndExcludesMiniBarre()
    {
        var (_, kindSus, _, _) = SongHarmonyAnalyzer.ClassifyChordInKey("Dsus4", 0, isMinorKey: false);
        Assert.Equal(HarmonicRoleKind.Diatonic, kindSus);

        var (romanB3, kindB3, _, _) = SongHarmonyAnalyzer.ClassifyChordInKey("C", 9, isMinorKey: true);
        Assert.Equal("bIII", romanB3);
        Assert.Equal(HarmonicRoleKind.Diatonic, kindB3);

        var (romanB7, _, _, _) = SongHarmonyAnalyzer.ClassifyChordInKey("G", 9, isMinorKey: true);
        Assert.Equal("bVII", romanB7);

        // Dm7 uses a 2-string open mini-barre (strings 4-5), which should NOT be counted as a full barre chord
        var song = new SongModel
        {
            Title = "迷你横按测试",
            OriginalKey = "C",
            SelectedKey = "C",
            Lines =
            [
                new LyricLine
                {
                    Text = "轻轻弹起这和弦",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C" },
                        new ChordPlacement { Position = 2, Name = "Dm7" },
                        new ChordPlacement { Position = 4, Name = "G" }
                    ]
                }
            ]
        };
        var report = SongHarmonyAnalyzer.AnalyzeSong(song);
        Assert.Equal(0, report.CurrentBarreOccurrences);
    }

    [Fact]
    public void GuitarAudioService_ParseCapoFret_SupportsChineseNumeralsAndHighFrets()
    {
        Assert.Equal(4, GuitarAudioService.ParseCapoFret("四品"));
        Assert.Equal(10, GuitarAudioService.ParseCapoFret("十品"));
        Assert.Equal(12, GuitarAudioService.ParseCapoFret("十二品"));
        Assert.Equal(11, GuitarAudioService.ParseCapoFret("Capo 11"));
        Assert.Equal(0, GuitarAudioService.ParseCapoFret("不夹"));
    }

    [Fact]
    public void GuitarAudioService_KarplusStrongPitch_MatchesConcertA4Within10Cents()
    {
        // MIDI 69 = A4 (440.0 Hz)
        var wav = GuitarAudioService.SynthesizeMixedNotes([(69, 0, 700)]);
        using var reader = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
        var pcm = new byte[reader.Length];
        reader.ReadExactly(pcm);
        var samples = new float[reader.SampleCount];
        for (var i = 0; i < samples.Length; i++)
            samples[i] = BitConverter.ToInt16(pcm, i * reader.WaveFormat.BlockAlign) / 32768f;

        // Measure fundamental via Goertzel scan around 440 Hz on steady sustain (120ms..450ms at 44100 Hz)
        const int sr = 44100;
        const int start = (int)(sr * 0.12);
        const int len = (int)(sr * 0.30);
        double bestFreq = 440;
        double bestPower = -1;
        for (var f = 430.0; f <= 455.0; f += 0.25)
        {
            var omega = 2.0 * Math.PI * f / sr;
            var coeff = 2.0 * Math.Cos(omega);
            double s0 = 0, s1 = 0, s2 = 0;
            for (var i = 0; i < len; i++)
            {
                s0 = samples[start + i] + coeff * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            var power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
            if (power > bestPower)
            {
                bestPower = power;
                bestFreq = f;
            }
        }
        var centsErr = Math.Abs(1200.0 * Math.Log2(bestFreq / 440.0));
        Assert.True(centsErr < 10.0, $"Expected A4 pitch error < 10 cents, got {centsErr:F2} cents (peak={bestFreq:F2} Hz)");
    }

    [Fact]
    public void TabPainter_BuildPlaybackSteps_HandlesLeadingRestCarriedChordTiesAndMultipleRepeats()
    {
        var section = new TabSection
        {
            Title = "前奏",
            TimeSignature = "4/4",
            ColumnsPerBar = 8,
            Bars =
            [
                new TabBar
                {
                    ColumnCount = 8,
                    ChordMarks = [new TabChordMark { Column = 0, Text = "G" }],
                    Notes =
                    [
                        // Leading pickup rests at cols 0..1; bass note tied on string 5 from col 2 -> col 4 while melody plays at col 3
                        new TabNote { Column = 2, StringIndex = 5, Fret = "3", LinkToNext = TabLinkKind.Tie },
                        new TabNote { Column = 3, StringIndex = 0, Fret = "3" },
                        new TabNote { Column = 4, StringIndex = 5, Fret = "3" }
                    ]
                },
                new TabBar
                {
                    ColumnCount = 8,
                    // No chord mark in bar 2: pure strum must carry "G" from bar 1 instead of resetting to "C"
                    ColumnMetas = [new TabColumnMeta { Column = 0, Strum = TabStrumKind.Down }]
                }
            ]
        };

        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], capo: 0);
        // Step 0 must be a 2-column leading rest for cols 0..1
        Assert.True(steps[0].IsRest);
        Assert.Equal(2.0, steps[0].StepColumns, precision: 2);

        // Step at col 4 in bar 0 should NOT re-pluck the tied bass string (empty Midis)
        var col4Step = steps.First(s => s.BarIndex == 0 && s.Column == 4);
        Assert.Empty(col4Step.MidiNotes);

        // Bar 1 strum should play G major (includes G2 = MIDI 43), NOT C major (whose lowest note is C3 = MIDI 48)
        var bar1Strum = steps.First(s => s.BarIndex == 1 && !s.IsRest);
        Assert.Contains(43, bar1Strum.MidiNotes);
    }

    [Fact]
    public void LrcImporter_PreservesUntimedLinesInMixedLrc_AndAiAppendConvertsIntroToInterlude()
    {
        var mixed = """
            [00:05.00]第一句有时间戳
            第二句漏标时间戳
            [00:12.00]第三句有时间戳
            """;
        var imported = LrcImporter.ImportText(mixed, "混排测试");
        Assert.Equal(3, imported.Lines.Count);
        Assert.Equal("第二句漏标时间戳", imported.Lines[1].Text);

        var target = new SongModel
        {
            Title = "第一页",
            Lines = [new LyricLine { Text = "第一页歌词" }]
        };
        var page2 = new SongModel
        {
            Title = "第二页",
            Lines = [new LyricLine { Text = "第二页歌词" }],
            TabSections = [new TabSection { Kind = TabSectionKind.Intro, InsertAfterLineIndex = -1, Title = "间奏片段" }]
        };
        AiScoreImporter.MergeIntoSong(target, page2);
        Assert.Single(target.TabSections);
        Assert.Equal(TabSectionKind.Interlude, target.TabSections[0].Kind);
        Assert.Equal(0, target.TabSections[0].InsertAfterLineIndex);
    }

    [Fact]
    public void AiScoreImporter_ParsesExtendedVocalAndFingerstyleFields_IncludingArtistBpmSlapTapVoltaAndFallbackLink()
    {
        const string vocalJson = """
            {
              "mode": "vocal",
              "title": "夜空中最亮的星",
              "artist": "逃跑计划",
              "bpm": 76,
              "originalKey": "B",
              "selectedKey": "G",
              "capo": "4品",
              "parts": [
                {
                  "title": "副歌",
                  "repeat": 2,
                  "lines": [
                    { "main": "[Em]给我再去相[C]信的勇气" }
                  ]
                }
              ]
            }
            """;

        var vocal = AiScoreImporter.Parse(vocalJson);
        Assert.Equal("夜空中最亮的星", vocal.Song.Title);
        Assert.Equal("逃跑计划", vocal.Song.Artist);
        Assert.Equal(76, vocal.Song.Bpm);
        Assert.Equal("B", vocal.Song.OriginalKey);
        Assert.Equal("G", vocal.Song.SelectedKey);
        Assert.Equal("4品", vocal.Song.Capo);

        const string fingerJson = """
            {
              "mode": "fingerstyle",
              "title": "指弹全特性测试",
              "artist": "测试编曲",
              "bpm": "84 BPM",
              "sections": [
                {
                  "title": "A段 (1-2小节)",
                  "time": "4/4",
                  "cols": 8,
                  "bars": [
                    {
                      "repeatStart": true,
                      "repeatEnd": true,
                      "repeatCount": 3,
                      "ending": 1,
                      "chords": [[0, "C"]],
                      "notes": [
                        [0, 1, "5", "h"],
                        [1, 1, "7", "t"],
                        [2, 2, "5", "", "p"]
                      ],
                      "metas": [
                        { "col": 0, "dur": "8", "strum": "slap", "accent": true, "letRing": true, "tuplet": 3 }
                      ]
                    }
                  ]
                }
              ]
            }
            """;

        var fs = AiScoreImporter.Parse(fingerJson);
        Assert.Equal("指弹谱", fs.DetectedKind);
        Assert.Equal("测试编曲", fs.Song.Artist);
        Assert.Equal(84, fs.Song.Bpm);
        var bar = Assert.Single(fs.Song.TabSections[0].Bars);
        Assert.True(bar.RepeatStart);
        Assert.True(bar.RepeatEnd);
        Assert.Equal(3, bar.RepeatCount);
        Assert.Equal(1, bar.AlternateEnding);
        // 4-item [0, 1, "5", "h"] falls back cleanly to LinkToNext = HammerOn
        Assert.Equal(TabLinkKind.HammerOn, bar.Notes[0].LinkToNext);
        Assert.Equal(TabNoteTechnique.Tap, bar.Notes[1].Technique);
        Assert.Equal(TabLinkKind.PullOff, bar.Notes[2].LinkToNext);
        var meta = Assert.Single(bar.ColumnMetas);
        Assert.Equal(TabStrumKind.Slap, meta.Strum);
        Assert.True(meta.Accent);
        Assert.True(meta.LetRing);
        Assert.Equal(3, meta.TupletGroup);
    }

    [Fact]
    public void AiScoreImporter_ParsesElectricSoloJson_MergesDegreesRefingersExtremeLeapAndDetectsOutOfKey()
    {
        // In B major (standard tuning):
        // col 0: 2nd string (B3=59) fret 7 => F#4 (MIDI 66, in B major)
        // col 2: 3rd string (G3=55) fret 18 => C#5 (MIDI 73, in B major) -> 11-fret jump from fret 7!
        //        Same MIDI 73 exists on 1st string (E4=64) fret 9 (|9-7|=2, inside 5-12 range)!
        // col 4: 1st string (E4=64) fret 10 => D5 (MIDI 74, pitch class D = 2 -> OUT of B major & G#m!)
        const string soloJson = """
            ```json
            {
              "mode": "electric_solo",
              "title": "夜空中最亮的星 (电吉他 Solo)",
              "artist": "逃跑计划",
              "originalKey": "B",
              "selectedKey": "B",
              "capo": "",
              "bpm": 76,
              "style": "流行抒情",
              "positionRange": "5-12品",
              "sections": [
                {
                  "title": "主歌 Solo",
                  "time": "4/4",
                  "cols": 8,
                  "bars": [
                    {
                      "lyric": "夜空中最亮的星",
                      "chords": [[0, "B"], [4, "G#m"]],
                      "degrees": [[0, "I"], [4, "vi"]],
                      "melody": "5 2 3 -",
                      "notes": [
                        [0, 2, "7"],
                        [2, 3, "18"],
                        [4, 1, "10", "~"]
                      ],
                      "metas": [
                        { "col": 0, "dur": "4", "accent": true },
                        { "col": 4, "dur": "4" }
                      ]
                    }
                  ]
                }
              ]
            }
            ```
            """;

        var result = AiScoreImporter.Parse(soloJson);
        Assert.Equal("电吉他编排", result.DetectedKind);
        Assert.Equal("B", result.Song.SelectedKey);
        Assert.Equal("", result.Song.Capo);
        Assert.Equal(76, result.Song.Bpm);

        var bar = Assert.Single(result.Song.TabSections[0].Bars);
        Assert.Equal("B (I)", bar.ChordMarks[0].Text);
        Assert.Equal("G#m (vi)", bar.ChordMarks[1].Text);
        Assert.Equal("B", TabPainter.ExtractBaseChordSymbol(bar.ChordMarks[0].Text));

        // Verify extreme un-slid leap was auto-refingered while preserving exact MIDI 73 (C#5)
        Assert.Equal(1, result.RefingeredCount);
        var std = MusicTheoryCatalog.GetTuning("standard");
        var movedNote = bar.Notes.First(n => n.Column == 2);
        var actualMidi = std.OpenMidi[5 - movedNote.StringIndex] + int.Parse(movedNote.Fret);
        Assert.Equal(73, actualMidi);
        Assert.InRange(int.Parse(movedNote.Fret), 5, 12);

        // Verify out-of-key note D5 (1st string fret 10) triggered advisory diagnostic warning
        Assert.NotNull(result.Warnings);
        Assert.Contains(result.Warnings!, w => w.Contains("调内音体检") && w.Contains("1弦10品"));
    }

    [Fact]
    public void AiScoreImporter_BuildElectricSoloPrompt_EmbedsGuitaristReferenceConversationalFlowAndFretboardContext()
    {
        var fbCtx = new ElectricSoloFretboardContext(
            TonicPitch: 11,
            KeyLabel: "B",
            IsMinor: false,
            ScaleName: "大调五声音阶",
            TuningId: "standard",
            TuningName: "标准调弦 (EADGBE)",
            PositionLabel: "CAGED E 形 (7–10品)",
            MinFret: 7,
            MaxFret: 10,
            SourceSongTitle: "夜空中最亮的星",
            ProgressionChords: ["B", "F#", "G#m", "E"]);

        var prompt = AiScoreImporter.BuildElectricSoloPrompt(new ElectricSoloPromptOptions(
            GuitaristReference: "john_mayer",
            FretboardContext: fbCtx));

        Assert.Contains("\"mode\": \"electric_solo\"", prompt);
        Assert.Contains("John Mayer", prompt);
        Assert.Contains("第一阶段：先检索分析原曲并追问确认", prompt);
        Assert.Contains("第二阶段：敲定方向后，严格按《弦笺》电吉他 JSON 结构出谱", prompt);
        Assert.Contains("CAGED E 形 (7–10品)", prompt);
        Assert.Contains("B → F# → G#m → E", prompt);
        Assert.Contains("《夜空中最亮的星》", prompt);
        Assert.Contains("chords", prompt);
        Assert.Contains("小节上方保留原曲和弦标记", prompt);

        // Verify ElectricTab OCR prompt & faithful parsing (no auto-refinger rewrite!)
        Assert.Contains("\"mode\": \"electric_tab\"", AiScoreImporter.ElectricTabPrompt);
        Assert.Contains("纯忠实识谱抄录", AiScoreImporter.ElectricTabPrompt);

        const string tabJson = """
        {
          "mode": "electric_tab",
          "title": "Fade To Black Intro",
          "artist": "Metallica",
          "originalKey": "Bm",
          "bpm": 112,
          "sections": [
            {
              "kind": "intro",
              "title": "Solo (1小节)",
              "time": "4/4",
              "cols": 8,
              "bars": [
                {
                  "chords": [[0, "Bm"]],
                  "notes": [[0, 1, "14", "b~"], [4, 2, "15", "~"]]
                }
              ]
            }
          ]
        }
        """;
        var parsedTab = AiScoreImporter.Parse(tabJson);
        Assert.Equal("电吉他谱", parsedTab.DetectedKind);
        Assert.Equal(0, parsedTab.RefingeredCount);
        Assert.Single(parsedTab.Song.TabSections);
        Assert.Equal("Bm", parsedTab.Song.TabSections[0].Bars[0].ChordMarks[0].Text);
    }

    [Fact]
    public void TabPainter_TryShiftNoteSameMidiString_PreservesExactPitchAndBlocksCollisions()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        // 2nd string (StringIndex 1, B3=59) fret 7 => F#4 (MIDI 66), with grace 5s7 (E4=64)
        var note = new TabNote { Column = 0, StringIndex = 1, Fret = "7", GraceFret = "5", GraceLink = TabLinkKind.Slide };
        var bar = new TabBar { ColumnCount = 8, Notes = [note] };

        // Shift UP toward 1st string (StringIndex 0, E4=64) -> fret 2 (MIDI 66), grace 0 (MIDI 64)
        Assert.True(TabPainter.TryShiftNoteSameMidiString(bar, note, deltaStringIndex: -1, std));
        Assert.Equal(0, note.StringIndex);
        Assert.Equal("2", note.Fret);
        Assert.Equal("0", note.GraceFret);
        Assert.Equal(66, std.OpenMidi[5 - note.StringIndex] + int.Parse(note.Fret));

        // Cannot shift further up past 1st string
        Assert.False(TabPainter.TryShiftNoteSameMidiString(bar, note, deltaStringIndex: -1, std));

        // Shift DOWN twice: 1st str fret 2 -> 2nd str fret 7 -> 3rd str fret 11 (G3=55 + 11 = 66)
        Assert.True(TabPainter.TryShiftNoteSameMidiString(bar, note, deltaStringIndex: +1, std));
        Assert.True(TabPainter.TryShiftNoteSameMidiString(bar, note, deltaStringIndex: +1, std));
        Assert.Equal(2, note.StringIndex);
        Assert.Equal("11", note.Fret);
        Assert.Equal(66, std.OpenMidi[5 - note.StringIndex] + int.Parse(note.Fret));

        // Block collision if another note already exists on target string at same column
        bar.Notes.Add(new TabNote { Column = 0, StringIndex = 3, Fret = "16" });
        Assert.False(TabPainter.TryShiftNoteSameMidiString(bar, note, deltaStringIndex: +1, std));
        Assert.Equal(2, note.StringIndex);
    }

    [Fact]
    public void GuitarAudioService_ElectricOverdriveAndPitchBend_ProducesValidNonSilentWav()
    {
        var bendStep = new TabPlaybackStep(
            BarIndex: 0,
            Column: 0,
            MidiNotes: [69], // A4
            IsStrum: false,
            IsSlap: false,
            IsRest: false,
            IsAccent: true,
            StepColumns: 2.0,
            LeadTechnique: TabNoteTechnique.BendFull);

        var acousticWav = GuitarAudioService.SynthesizeTabStepWav(bendStep, durationMs: 520, masterVolume: 0.8, tone: GuitarToneKind.Acoustic);
        var overdriveWav = GuitarAudioService.SynthesizeTabStepWav(bendStep, durationMs: 520, masterVolume: 0.8, tone: GuitarToneKind.ElectricOverdrive);

        Assert.True(acousticWav.Length > 44);
        Assert.True(overdriveWav.Length > 44);
        Assert.Equal((byte)'R', overdriveWav[0]);
        Assert.Equal((byte)'W', overdriveWav[8]);
        Assert.NotEqual(acousticWav, overdriveWav);

        // Verify non-silent waveform energy
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(overdriveWav, out var pcm));
        var maxSample = 0;
        for (var i = 0; i < pcm.Length; i += 2)
        {
            var amp = Math.Abs((int)BitConverter.ToInt16(pcm, i));
            if (amp > maxSample) maxSample = amp;
        }
        Assert.True(maxSample > 2000, $"Expected audible electric bend output, peak={maxSample}");
    }

    [Fact]
    public void AiScoreImporter_ExtractCurrentSongSoloSource_TransposesCapoToConcertKeyAndBuildsNoImageInterludePrompt()
    {
        var song = new SongModel
        {
            Title = "夜空中最亮的星",
            Artist = "逃跑计划",
            OriginalKey = "B",
            SelectedKey = "G",
            Capo = "4品",
            Bpm = 76,
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "副歌",
                    Text = "给我再去相信的勇气越过谎言去拥抱你",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Em" },
                        new ChordPlacement { Position = 4, Name = "C" },
                        new ChordPlacement { Position = 8, Name = "G" },
                        new ChordPlacement { Position = 12, Name = "D" }
                    ]
                }
            ]
        };

        var src = AiScoreImporter.ExtractCurrentSongSoloSource(song);
        Assert.NotNull(src);
        Assert.Equal("B", src!.ConcertKey);
        Assert.Equal(["G#m", "E", "B", "F#"], src.ConcertChordProgression);

        var prompt = AiScoreImporter.BuildElectricSoloPrompt(new ElectricSoloPromptOptions(
            GuitaristReference: "Slash",
            CurrentSongSource: src));

        Assert.Contains("免传图也可直接编配", prompt);
        Assert.Contains("\"kind\": \"interlude\"", prompt);
        Assert.Contains("G#m → E → B → F#", prompt);
        Assert.Contains("Slash", prompt);
        Assert.Contains("精准指板品格速查表", prompt);
    }

    [Fact]
    public void PitchDetector_DetectsExactGuitarStringsAcrossStandardAndDropDTuningsWithin2Cents()
    {
        const int sr = 44100;
        static float[] MakeRichGuitarWave(double freqHz, int len = 4096)
        {
            var buf = new float[len];
            for (var i = 0; i < len; i++)
            {
                var t = (double)i / sr;
                var val = 0.55 * Math.Sin(2.0 * Math.PI * freqHz * t)
                          + 0.25 * Math.Sin(2.0 * Math.PI * freqHz * 2.0 * t)
                          + 0.12 * Math.Sin(2.0 * Math.PI * freqHz * 3.0 * t);
                buf[i] = (float)(val * 0.6);
            }
            return buf;
        }

        // Silence rejected cleanly
        Assert.Null(Xianpu.Desktop.Services.PitchDetector.Detect(new float[4096], sr));

        // Standard 6th string E2 = 82.4069 Hz (MIDI 40)
        var std = MusicTheoryCatalog.GetTuning("standard");
        var e2 = Xianpu.Desktop.Services.PitchDetector.Detect(MakeRichGuitarWave(82.4069), sr, 440.0, std);
        Assert.NotNull(e2);
        Assert.Equal(40, e2!.NearestMidi);
        Assert.Equal(0, e2.MatchedTuningStringIndex);
        Assert.True(Math.Abs(e2.TargetStringCentsError!.Value) < 2.0, $"E2 cents error too high: {e2.TargetStringCentsError:F2}");

        // Drop D 6th string D2 = 73.4162 Hz (MIDI 38)
        var dropD = MusicTheoryCatalog.GetTuning("drop_d");
        var d2 = Xianpu.Desktop.Services.PitchDetector.Detect(MakeRichGuitarWave(73.4162), sr, 440.0, dropD);
        Assert.NotNull(d2);
        Assert.Equal(38, d2!.NearestMidi);
        Assert.Equal(0, d2.MatchedTuningStringIndex);
        Assert.True(Math.Abs(d2.TargetStringCentsError!.Value) < 2.0, $"Drop D2 cents error too high: {d2.TargetStringCentsError:F2}");

        // +14 cents sharp G3 (MIDI 55, 196 Hz * 2^(14/1200) = 197.591 Hz)
        var sharpG3 = Xianpu.Desktop.Services.PitchDetector.Detect(MakeRichGuitarWave(196.0 * Math.Pow(2.0, 14.0 / 1200.0)), sr, 440.0, std);
        Assert.NotNull(sharpG3);
        Assert.Equal(3, sharpG3!.MatchedTuningStringIndex);
        Assert.InRange(sharpG3.TargetStringCentsError!.Value, 11.5, 16.5);
    }

    [Fact]
    public void MidiExporter_WritesValidSmfFormat1ForTabSectionAndSong_IncludingPitchBendAndChords()
    {
        var section = new TabSection
        {
            Title = "电吉他 Solo",
            TimeSignature = "4/4",
            ColumnsPerBar = 8,
            Bars =
            [
                new TabBar
                {
                    ColumnCount = 8,
                    ChordMarks = [new TabChordMark { Column = 0, Text = "A (I)" }],
                    Notes =
                    [
                        new TabNote { Column = 0, StringIndex = 0, Fret = "5", Technique = TabNoteTechnique.BendFull },
                        new TabNote { Column = 4, StringIndex = 1, Fret = "5" }
                    ]
                }
            ]
        };

        var tabMidi = Xianpu.Desktop.Services.MidiExporter.ExportTabSection(section, bpm: 100, capo: 0, tone: GuitarToneKind.ElectricOverdrive);
        // Header MThd + length 6 + format 1 + 2 tracks + 480 TPQN (0x01E0)
        Assert.Equal((byte)'M', tabMidi[0]);
        Assert.Equal((byte)'T', tabMidi[1]);
        Assert.Equal((byte)'h', tabMidi[2]);
        Assert.Equal((byte)'d', tabMidi[3]);
        Assert.Equal(1, (tabMidi[8] << 8) | tabMidi[9]);    // Format 1
        Assert.Equal(2, (tabMidi[10] << 8) | tabMidi[11]);  // 2 tracks (conductor + TAB)
        Assert.Equal(480, (tabMidi[12] << 8) | tabMidi[13]);

        using var tabMidiStream = new MemoryStream(tabMidi);
        var parsed = new NAudio.Midi.MidiFile(tabMidiStream, true);
        var conductor = parsed.Events[0];
        var name = Assert.Single(conductor.OfType<NAudio.Midi.TextEvent>());
        Assert.Equal(section.Title, System.Text.Encoding.UTF8.GetString(name.Data));
        Assert.Equal(600000, Assert.Single(conductor.OfType<NAudio.Midi.TempoEvent>()).MicrosecondsPerQuarterNote);
        var meter = Assert.Single(conductor.OfType<NAudio.Midi.TimeSignatureEvent>());
        Assert.Equal(4, meter.Numerator);
        Assert.Equal(2, meter.Denominator);
        Assert.Contains(parsed.Events[1].OfType<NAudio.Midi.PitchWheelChangeEvent>(), bend => bend.Pitch == 16383);

        // Contains Program Change ch0 = 29 (Overdriven Guitar) and Pitch Bend status 0xE0
        var hasOverdriveProgram = false;
        var hasPitchBend = false;
        for (var i = 14; i + 1 < tabMidi.Length; i++)
        {
            if (tabMidi[i] == 0xC0 && tabMidi[i + 1] == 29) hasOverdriveProgram = true;
            if (tabMidi[i] == 0xE0) hasPitchBend = true;
        }
        Assert.True(hasOverdriveProgram);
        Assert.True(hasPitchBend);

        // Full song export with chords + TAB -> 3 tracks (conductor + chords + TAB)
        var song = new SongModel
        {
            Title = "MIDI 测试曲",
            Bpm = 90,
            Lines = [new LyricLine { Text = "测试歌词", Chords = [new ChordPlacement { Position = 0, Name = "C" }, new ChordPlacement { Position = 2, Name = "G" }] }],
            TabSections = [section]
        };
        var songMidi = Xianpu.Desktop.Services.MidiExporter.ExportSong(song);
        Assert.Equal(3, (songMidi[10] << 8) | songMidi[11]);

        // Empty song throws InvalidDataException cleanly
        Assert.Throws<InvalidDataException>(() => Xianpu.Desktop.Services.MidiExporter.ExportSong(new SongModel { Title = "空歌" }));
    }

    [Fact]
    public void TabPainter_ComputeBarsPerRow_AdaptsTo16ColHighFretSolosAndBalancesRows()
    {
        // Truly dense 16-column high-fret electric guitar Solo (every column populated + graces) on ~900px page -> drops to 2 bars/row
        var denseSolo = new TabSection
        {
            Title = "副歌高潮 Solo",
            ColumnsPerBar = 16,
            Bars = Enumerable.Range(0, 8).Select(_ => new TabBar
            {
                ColumnCount = 16,
                Notes = Enumerable.Range(0, 14).Select(c => new TabNote
                {
                    Column = c,
                    StringIndex = c % 2,
                    Fret = (11 + (c % 4)).ToString(),
                    GraceFret = c is 0 or 5 or 10 ? "11" : "",
                    GraceLink = c is 0 or 5 or 10 ? TabLinkKind.Slide : TabLinkKind.None
                }).ToList()
            }).ToList()
        };
        Assert.Equal(2, TabPainter.ComputeBarsPerRow(900, denseSolo));

        // Standard 8-column open-fret folk section (4 bars) stays compact 4 bars/row
        var folk4 = new TabSection
        {
            Title = "前奏",
            ColumnsPerBar = 8,
            Bars = Enumerable.Range(0, 4).Select(_ => new TabBar
            {
                ColumnCount = 8,
                Notes = [new TabNote { Column = 0, StringIndex = 4, Fret = "3" }]
            }).ToList()
        };
        Assert.Equal(4, TabPainter.ComputeBarsPerRow(920, folk4));

        // 6-bar folk section balances symmetrically as 3+3 instead of 4+2 without adding rows
        var folk6 = new TabSection
        {
            Title = "间奏",
            ColumnsPerBar = 8,
            Bars = Enumerable.Range(0, 6).Select(_ => new TabBar
            {
                ColumnCount = 8,
                Notes = [new TabNote { Column = 0, StringIndex = 4, Fret = "0" }]
            }).ToList()
        };
        Assert.Equal(3, TabPainter.ComputeBarsPerRow(920, folk6));
        var folk6Rows = TabPainter.ComputeSectionRows(920, folk6);
        Assert.Equal([3, 3], folk6Rows.Select(r => r.Bars.Count).ToArray());

        // First-column grace note gets extra inner left padding so it never touches opening barline
        var graceBar = denseSolo.Bars[0];
        var plainBar = new TabBar { ColumnCount = 16, Notes = [new TabNote { Column = 0, StringIndex = 0, Fret = "5" }] };
        TabPainter.GetBarColumnMetrics(graceBar, 100, 500, 1.0, out var graceInnerLeft, out _);
        TabPainter.GetBarColumnMetrics(plainBar, 100, 500, 1.0, out var plainInnerLeft, out _);
        Assert.True(graceInnerLeft > plainInnerLeft + 5.0);
    }

    [Fact]
    public void TabPainter_ComputeSectionRows_PacksDynamicallyByBarDensityAndBalancesRows()
    {
        TabBar MakeSparsePickupBar() => new()
        {
            ColumnCount = 16,
            ColumnMetas = [new TabColumnMeta { Column = 0, Duration = TabDuration.Half, Dotted = true, IsRest = true }],
            Notes =
            [
                new TabNote { Column = 12, StringIndex = 4, Fret = "13" },
                new TabNote { Column = 13, StringIndex = 3, Fret = "11" },
                new TabNote { Column = 14, StringIndex = 3, Fret = "13" },
                new TabNote { Column = 15, StringIndex = 2, Fret = "11" }
            ]
        };

        TabBar MakeMediumGraceBar() => new()
        {
            ColumnCount = 16,
            Notes =
            [
                new TabNote { Column = 0, StringIndex = 2, Fret = "13" },
                new TabNote { Column = 2, StringIndex = 2, Fret = "13", GraceFret = "15", GraceLink = TabLinkKind.Slide },
                new TabNote { Column = 3, StringIndex = 2, Fret = "11" },
                new TabNote { Column = 4, StringIndex = 2, Fret = "13" },
                new TabNote { Column = 5, StringIndex = 2, Fret = "15", GraceFret = "13", GraceLink = TabLinkKind.Slide },
                new TabNote { Column = 7, StringIndex = 2, Fret = "11", LinkToNext = TabLinkKind.Slide },
                new TabNote { Column = 8, StringIndex = 2, Fret = "13" },
                new TabNote { Column = 10, StringIndex = 2, Fret = "6" },
                new TabNote { Column = 14, StringIndex = 2, Fret = "6", Technique = TabNoteTechnique.Vibrato }
            ]
        };

        TabBar MakeDenseTripletBar() => new()
        {
            ColumnCount = 16,
            ColumnMetas = Enumerable.Range(4, 12)
                .Select(c => new TabColumnMeta { Column = c, Duration = TabDuration.Sixteenth, TupletGroup = 3 })
                .Prepend(new TabColumnMeta { Column = 2, Duration = TabDuration.Eighth, IsRest = true })
                .ToList(),
            Notes = Enumerable.Range(4, 12)
                .Select(c => new TabNote { Column = c, StringIndex = 2, Fret = (11 + (c % 3)).ToString() })
                .Prepend(new TabNote { Column = 3, StringIndex = 4, Fret = "13", Technique = TabNoteTechnique.SlideIn })
                .Prepend(new TabNote { Column = 1, StringIndex = 2, Fret = "8" })
                .Prepend(new TabNote { Column = 0, StringIndex = 2, Fret = "6" })
                .ToList()
        };

        var solo9 = new TabSection
        {
            Title = "Solo (1-9小节)",
            TimeSignature = "4/4",
            ColumnsPerBar = 16,
            ShowRhythmStems = true,
            Bars =
            [
                MakeSparsePickupBar(),
                MakeMediumGraceBar(),
                MakeMediumGraceBar(),
                MakeDenseTripletBar(),
                MakeDenseTripletBar(),
                MakeMediumGraceBar(),
                MakeMediumGraceBar(),
                MakeDenseTripletBar(),
                MakeSparsePickupBar()
            ]
        };

        // Flow page width (~1008px): packs cleanly into 3+3+3 (no trailing orphan bar)
        var flowRows = TabPainter.ComputeSectionRows(1008, solo9);
        Assert.Equal([3, 3, 3], flowRows.Select(r => r.Bars.Count).ToArray());

        // Proportional widths within Row 1: denser grace bar gets noticeably more width than sparse pickup bar
        Assert.True(flowRows[0].Bars[1].BarWidth > flowRows[0].Bars[0].BarWidth + 40.0);

        // Adjacent 2-digit note (col 4) and 2-digit grace slide (col 5) stay collision-free in adaptive layout
        var bar3Layout = flowRows[0].Bars[2].ColumnLayout;
        Assert.True(bar3Layout.GetCenter(5) - bar3Layout.GetCenter(4) >= 26.0);

        // MeasureSectionHeight matches ComputeSectionRows + per-row dynamic top height exactly
        var expectedHeight = TabPainter.HeaderHeight
            + flowRows.Sum(r => TabPainter.BarHeadingRowHeight + TabPainter.ComputeRowTopHeight(solo9, r) + TabPainter.StaffHeight + TabPainter.RhythmRowHeight + TabPainter.RowBottomGap)
            + TabPainter.SectionBottomGap;
        Assert.Equal(expectedHeight, TabPainter.MeasureSectionHeight(solo9, 1008), precision: 3);

        // SingleColumn width (~800px): compact nonlinear sustain spacing fits all 9 bars cleanly into 3+3+3!
        var singleColRows = TabPainter.ComputeSectionRows(800, solo9);
        Assert.Equal([3, 3, 3], singleColRows.Select(r => r.Bars.Count).ToArray());

        // Narrower width (~640px): denser rows drop to 2 bars without creating a 1-bar orphan
        var narrowRows = TabPainter.ComputeSectionRows(640, solo9);
        Assert.DoesNotContain(1, narrowRows.Select(r => r.Bars.Count));

        // Narrow TwoColumn width (~460px): rows never overflow availableWidth
        var colRows = TabPainter.ComputeSectionRows(460, solo9);
        Assert.All(colRows, r => Assert.True(r.PrefixWidth + r.ContentWidth <= 460.5));
    }

    [Fact]
    public void TabPlayback_ExactTripletRhythm_SlidesAndWideRpnPitchBend_WorkEndToEnd()
    {
        var std = MusicTheoryCatalog.Tunings[0];

        // Bar 0: packed 16-event bar (dotted 8th + 16th + 8th rest + 8th /13 + four 16th-note triplets)
        var tripletBar = new TabBar
        {
            ColumnCount = 16,
            Notes =
            [
                new TabNote { Column = 0, StringIndex = 2, Fret = "6" },
                new TabNote { Column = 1, StringIndex = 2, Fret = "8" },
                new TabNote { Column = 3, StringIndex = 4, Fret = "13", Technique = TabNoteTechnique.SlideIn },
                .. Enumerable.Range(4, 12).Select(c => new TabNote { Column = c, StringIndex = c % 2 == 0 ? 3 : 2, Fret = (11 + (c % 3)).ToString() })
            ],
            ColumnMetas =
            [
                new TabColumnMeta { Column = 0, Duration = TabDuration.Eighth, Dotted = true },
                new TabColumnMeta { Column = 1, Duration = TabDuration.Sixteenth },
                new TabColumnMeta { Column = 2, Duration = TabDuration.Eighth, IsRest = true },
                new TabColumnMeta { Column = 3, Duration = TabDuration.Eighth },
                .. Enumerable.Range(4, 12).Select(c => new TabColumnMeta { Column = c, Duration = TabDuration.Sixteenth, TupletGroup = 3 })
            ]
        };

        // Bar 1: grace slide (13/15), long 7-fret slide (13\6), hammer-on (11-H-13), and 8th-note triplet (cols 12,13,14)
        var slideBar = new TabBar
        {
            ColumnCount = 16,
            Notes =
            [
                new TabNote { Column = 0, StringIndex = 2, Fret = "15", GraceFret = "13", GraceLink = TabLinkKind.Slide },
                new TabNote { Column = 4, StringIndex = 2, Fret = "13", LinkToNext = TabLinkKind.Slide },
                new TabNote { Column = 8, StringIndex = 2, Fret = "6" },
                new TabNote { Column = 10, StringIndex = 2, Fret = "11", LinkToNext = TabLinkKind.HammerOn },
                new TabNote { Column = 12, StringIndex = 2, Fret = "13" },
                new TabNote { Column = 13, StringIndex = 2, Fret = "11" },
                new TabNote { Column = 14, StringIndex = 2, Fret = "13" }
            ],
            ColumnMetas =
            [
                new TabColumnMeta { Column = 0, Duration = TabDuration.Quarter },
                new TabColumnMeta { Column = 4, Duration = TabDuration.Quarter },
                new TabColumnMeta { Column = 8, Duration = TabDuration.Eighth },
                new TabColumnMeta { Column = 10, Duration = TabDuration.Eighth },
                new TabColumnMeta { Column = 12, Duration = TabDuration.Eighth, TupletGroup = 3 },
                new TabColumnMeta { Column = 13, Duration = TabDuration.Eighth, TupletGroup = 3 },
                new TabColumnMeta { Column = 14, Duration = TabDuration.Eighth, TupletGroup = 3 }
            ]
        };

        var section = new TabSection
        {
            Title = "三连音与滑音验证",
            TimeSignature = "4/4",
            ColumnsPerBar = 16,
            Bars = [tripletBar, slideBar]
        };

        var steps = TabPainter.BuildPlaybackSteps(section, std, capo: 0);

        // Bar 0: exact 16 events (ZERO fake trailing rests inserted between triplet notes!) and total = 16.0 columns
        var bar0Steps = steps.Where(s => s.BarIndex == 0).ToList();
        Assert.Equal(16, bar0Steps.Count);
        Assert.Equal(16.0, bar0Steps.Sum(s => s.StepColumns), precision: 3);
        Assert.Equal(3.0, bar0Steps[0].StepColumns, precision: 3); // dotted 8th
        Assert.Equal(1.0, bar0Steps[1].StepColumns, precision: 3); // 16th
        Assert.True(bar0Steps[2].IsRest);
        Assert.Equal(2.0, bar0Steps[2].StepColumns, precision: 3); // 8th rest
        Assert.Equal(2.0, bar0Steps[3].StepColumns, precision: 3); // 8th /13
        Assert.All(bar0Steps.Skip(4), s =>
        {
            Assert.False(s.IsRest);
            Assert.Equal(2.0 / 3.0, s.StepColumns, precision: 3); // exact 16th-note triplets
        });

        // Bar 1: exact slide/grace/legato metadata & even 8th-note triplets (4/3 col each = 4 cols total)
        var bar1Steps = steps.Where(s => s.BarIndex == 1).ToList();
        Assert.Equal(16.0, bar1Steps.Sum(s => s.StepColumns), precision: 3);
        var graceNote = Assert.Single(bar1Steps[0].DetailedNotes!);
        Assert.Equal(graceNote.Midi - 2, graceNote.GraceFromMidi); // 13/15 = -2 semitones grace
        Assert.Equal(TabLinkKind.Slide, graceNote.GraceLink);

        var longSlideNote = Assert.Single(bar1Steps[1].DetailedNotes!);
        Assert.Equal(longSlideNote.Midi - 7, longSlideNote.SlideTargetMidi); // 13\6 = -7 semitones
        var slideArrival = Assert.Single(bar1Steps[2].DetailedNotes!);
        Assert.True(slideArrival.IsSlideArrival);

        var hammerArrival = Assert.Single(bar1Steps[4].DetailedNotes!);
        Assert.True(hammerArrival.IsLegatoArrival);
        Assert.All(bar1Steps.Skip(4), s => Assert.Equal(4.0 / 3.0, s.StepColumns, precision: 3));

        // Full-section continuous stereo render at 75 BPM: 2 bars = 6400 ms exact, triplets = 133 ms each!
        var rendered = GuitarAudioService.SynthesizeTabSectionPlayback(section, steps, bpm: 75, masterVolume: 0.8, GuitarToneKind.ElectricClean);
        Assert.True(rendered.WavBytes.Length > 44100 * 4);
        Assert.InRange(rendered.TotalDurationMs, 6390, 6410);
        Assert.Equal(steps.Count, rendered.PlayheadTimeline.Count);
        Assert.InRange(rendered.PlayheadTimeline[4].DurationMs, 130, 136); // true 16th-note triplet @ 75 BPM = 133ms!

        // Verify wide ±12-semitone MIDI RPN pitch bend actually bends audio pitch by > 4 semitones on a 7-fret downward slide
        if (Xianpu.Desktop.Services.SoundFontGuitarEngine.IsAvailableForTone(GuitarToneKind.ElectricClean))
        {
            var slideEv = new Xianpu.Desktop.Services.SoundFontNoteEvent(
                Midi: 68, // G#4 (3rd string 13th fret)
                OffsetMs: 0,
                DurationMs: 700,
                Velocity: 108,
                StringChannel: 2,
                SlideEndSemitones: -7.0,
                SlideOutMs: 300);
            Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.TryRenderEventsStereo([slideEv], GuitarToneKind.ElectricClean, 800, out var slL, out _));

            var earlySlice = slL.Skip(4410).Take(4096).Select(v => (float)v).ToArray();     // ~100..193ms (before slide, ~415 Hz G#4)
            var lateSlice = slL.Skip(27500).Take(4096).Select(v => (float)v).ToArray();     // ~623..716ms (at bottom of -7 slide, ~277 Hz C#4)
            var earlyPitch = Xianpu.Desktop.Services.PitchDetector.Detect(earlySlice, Xianpu.Desktop.Services.SoundFontGuitarEngine.SampleRate);
            var latePitch = Xianpu.Desktop.Services.PitchDetector.Detect(lateSlice, Xianpu.Desktop.Services.SoundFontGuitarEngine.SampleRate);
            Assert.NotNull(earlyPitch);
            Assert.NotNull(latePitch);
            var semitoneDrop = 12.0 * Math.Log2(earlyPitch!.FrequencyHz / latePitch!.FrequencyHz);
            Assert.True(semitoneDrop >= 4.5, $"Expected wide RPN slide pitch drop >= 4.5 semitones, got {semitoneDrop:F2} (early={earlyPitch.FrequencyHz:F1}Hz, late={latePitch.FrequencyHz:F1}Hz)");

            // Verify fretted guitar vibrato stays strictly upward (>= 0 semitones, never flat below fret!)
            for (var step = 0; step <= 40; step++)
            {
                var u = step / 40.0;
                var t = step * 0.025;
                Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.ComputeBendSemitonesForTest(TabNoteTechnique.Vibrato, u, t) >= -1e-6);
                Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.ComputeBendSemitonesForTest(TabNoteTechnique.WideVibrato, u, t) >= -1e-6);
            }

            // Verify CC11 fast-release cleanly mutes short solo notes so fast triplets never smear into overdrive distortion
            var shortFast = new Xianpu.Desktop.Services.SoundFontNoteEvent(Midi: 68, OffsetMs: 0, DurationMs: 130, Velocity: 104, FastReleaseMs: 24);
            Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.TryRenderEventsStereo([shortFast], GuitarToneKind.ElectricClean, 400, out var frL, out _));
            var peakDuring = frL.Skip(1500).Take(3000).Max(Math.Abs);
            var peakAfter = frL.Skip((int)(44100 * 0.21)).Take(3000).Max(Math.Abs); // 80ms after note end (56ms after CC11 fade)
            Assert.True(peakDuring > 0.08, $"Expected clear note body during 130ms pluck, got {peakDuring:F3}");
            Assert.True(peakAfter < peakDuring * 0.25, $"Expected fast-release damping < 25% of peak, got after={peakAfter:F3} vs during={peakDuring:F3}");
        }
    }

    [Fact]
    public void LibraryCategories_ProtectDefaultsAndCleanUncategorized_AndScoreShareCodecRoundTripsTokenAndPng()
    {
        // 1. Default 3 categories are protected; stray "未分类" and empty strings are cleaned
        Assert.True(LibraryData.IsDefaultCategory("弹唱"));
        Assert.True(LibraryData.IsDefaultCategory("指弹"));
        Assert.True(LibraryData.IsDefaultCategory("电吉他solo"));
        Assert.False(LibraryData.IsDefaultCategory("自己玩"));
        Assert.False(LibraryData.IsDefaultCategory("民谣"));

        var cats = new List<string> { "", "未分类", "自己玩", "民谣" };
        LibraryData.EnsureDefaultCategories(cats);
        Assert.DoesNotContain("未分类", cats);
        Assert.DoesNotContain("", cats);
        Assert.Equal("弹唱", cats[0]);
        Assert.Equal("指弹", cats[1]);
        Assert.Equal("电吉他solo", cats[2]);
        Assert.Contains("自己玩", cats);

        // 2. ScoreShareCodec compact token round-trip (including wrapped WeChat-style message text)
        var song = new SongModel
        {
            Title = "还是会寂寞",
            Artist = "陈绮贞",
            OriginalKey = "F#",
            SelectedKey = "F#",
            Bpm = 75,
            Category = "电吉他solo",
            Lines = [new LyricLine { Text = "同样是一个人", Chords = [new ChordPlacement { Position = 0, Name = "F#" }] }],
            TabSections =
            [
                new TabSection
                {
                    Title = "Solo",
                    TimeSignature = "4/4",
                    ColumnsPerBar = 16,
                    Bars =
                    [
                        new TabBar
                        {
                            ColumnCount = 16,
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 2, Fret = "15", GraceFret = "13", GraceLink = TabLinkKind.Slide },
                                new TabNote { Column = 4, StringIndex = 2, Fret = "13", Technique = TabNoteTechnique.BendFullVibrato }
                            ],
                            ColumnMetas =
                            [
                                new TabColumnMeta { Column = 0, Duration = TabDuration.Eighth },
                                new TabColumnMeta { Column = 4, Duration = TabDuration.Quarter }
                            ]
                        }
                    ]
                }
            ]
        };

        var message = Xianpu.Desktop.Services.ScoreShareCodec.FormatShareMessage(song);
        Assert.Contains("【弦笺曲谱】", message);
        Assert.Contains("XIANPU://v1/", message);

        // Simulate chat app inserting a line break inside the token
        var wrappedMessage = message.Insert(message.Length - 20, "\r\n");
        Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryDecodeSongFromText(wrappedMessage, out var decoded, out var err), err);
        Assert.NotNull(decoded);
        Assert.Equal("还是会寂寞", decoded!.Title);
        Assert.Equal("陈绮贞", decoded.Artist);
        Assert.Equal("F#", decoded.SelectedKey);
        Assert.Equal(75, decoded.Bpm);
        Assert.Single(decoded.Lines);
        Assert.Equal("F#", decoded.Lines[0].Chords[0].Name);
        Assert.Single(decoded.TabSections);
        Assert.Equal("13", decoded.TabSections[0].Bars[0].Notes[0].GraceFret);
        Assert.Equal(TabNoteTechnique.BendFullVibrato, decoded.TabSections[0].Bars[0].Notes[1].Technique);

        // Garbage text fails gracefully
        Assert.False(Xianpu.Desktop.Services.ScoreShareCodec.TryDecodeSongFromText("随便聊两句", out _, out _));

        // 3. Invisible PNG tEXt metadata chunk embed & extract (valid 1x1 PNG)
        byte[] minimalPng =
        [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE,
            0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54,
            0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00, 0x00,
            0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0,
            0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
            0xAE, 0x42, 0x60, 0x82
        ];

        Assert.False(Xianpu.Desktop.Services.ScoreShareCodec.TryExtractSongFromPngBytes(minimalPng, out _));
        var embeddedPng = Xianpu.Desktop.Services.ScoreShareCodec.EmbedSongIntoPngBytes(minimalPng, song);
        Assert.True(embeddedPng.Length > minimalPng.Length);
        Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryExtractSongFromPngBytes(embeddedPng, out var fromPng));
        Assert.NotNull(fromPng);
        Assert.Equal("还是会寂寞", fromPng!.Title);
        Assert.Single(fromPng.TabSections);
        Assert.Equal("15", fromPng.TabSections[0].Bars[0].Notes[0].Fret);
    }

    [Fact]
    public void AiScoreImporter_ParsesNewElectricTechniques_BuildsExactFretboardLookupAndDetectsMechanicalRepeats()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        // B major (tonic 11) in 7-12 fret window -> must list exact frets & borrowed iv target b6=G
        var lut = AiScoreImporter.BuildFretboardLookupTable(11, isMinor: false, std, 7, 12);
        Assert.Contains("1弦(e):", lut);
        Assert.Contains("7品=B(1)", lut);
        Assert.Contains("11品=D#(3)", lut);
        Assert.Contains("14品=F#(5)", lut);
        Assert.Contains("b6=G", lut);

        const string json = """
            {
              "mode": "electric_solo",
              "title": "技巧与乐句体检测试",
              "originalKey": "B",
              "selectedKey": "B",
              "capo": "",
              "sections": [
                {
                  "title": "Solo",
                  "time": "4/4",
                  "cols": 8,
                  "bars": [
                    {
                      "chords": [[0, "B"]],
                      "notes": [
                        [0, 1, "11", "b~"],
                        [1, 1, "11", "pb"],
                        [2, 1, "11", "pbr"],
                        [3, 1, "11", "w~"],
                        [4, 2, "12", "ph"]
                      ]
                    }
                  ]
                }
              ]
            }
            """;

        var parsed = AiScoreImporter.Parse(json);
        var notes = parsed.Song.TabSections[0].Bars[0].Notes;
        Assert.Equal(TabNoteTechnique.BendFullVibrato, notes[0].Technique);
        Assert.Equal(TabNoteTechnique.PreBend, notes[1].Technique);
        Assert.Equal(TabNoteTechnique.PreBendRelease, notes[2].Technique);
        Assert.Equal(TabNoteTechnique.WideVibrato, notes[3].Technique);
        Assert.Equal(TabNoteTechnique.PinchHarmonic, notes[4].Technique);

        // 4 consecutive identical (1st string, fret 11) notes trigger phrasing audit warning
        Assert.NotNull(parsed.Warnings);
        Assert.Contains(parsed.Warnings!, w => w.Contains("乐句体检") && w.Contains("连续 4 次以上同品重复"));

        // Verify audio synthesis works cleanly for new expressive lead techniques
        foreach (var tech in new[] { TabNoteTechnique.BendFullVibrato, TabNoteTechnique.PreBend, TabNoteTechnique.PreBendRelease, TabNoteTechnique.WideVibrato })
        {
            var wav = GuitarAudioService.SynthesizeTabStepWav(
                new TabPlaybackStep(0, 0, [69], false, false, false, false, 2.0, tech),
                durationMs: 420,
                masterVolume: 0.8,
                tone: GuitarToneKind.ElectricOverdrive);
            Assert.True(wav.Length > 44);
        }
    }

    [Fact]
    public void SoundFontGuitarEngine_LoadsAll4StudioGuitarSf2BanksAndRendersDistinctStereoWav()
    {
        Xianpu.Desktop.Services.SoundFontGuitarEngine.CustomSoundFontPath = null;
        Xianpu.Desktop.Services.SoundFontGuitarEngine.ClearCache();

        var toneBuffers = new Dictionary<GuitarToneKind, byte[]>();
        foreach (var (tone, _) in GuitarAudioService.AllTones)
        {
            Assert.True(
                Xianpu.Desktop.Services.SoundFontGuitarEngine.IsAvailableForTone(tone),
                $"Bundled SoundFont should be available for tone {tone}");

            var wav = GuitarAudioService.SynthesizeMixedNotes(
                [(48, 0, 520), (52, 28, 520), (55, 56, 520), (60, 84, 520)],
                masterVolume: 0.82,
                tone: tone);

            Assert.True(wav.Length > 44000, $"Expected stereo WAV payload for {tone}");
            using var reader = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
            Assert.Equal(2, reader.WaveFormat.Channels);
            Assert.Equal(44100, reader.WaveFormat.SampleRate);
            Assert.Equal(16, reader.WaveFormat.BitsPerSample);
            var pcm = new byte[reader.Length];
            reader.ReadExactly(pcm);

            // Ensure waveform is genuinely non-silent
            short maxAbs = 0;
            for (var i = 0; i < pcm.Length; i += 2)
            {
                var sample = Math.Abs((int)BitConverter.ToInt16(pcm, i));
                if (sample > maxAbs) maxAbs = (short)Math.Min(short.MaxValue, sample);
            }
            Assert.True(maxAbs > 1500, $"Tone {tone} SoundFont render should not be silent (peak={maxAbs})");
            toneBuffers[tone] = wav;
        }

        // All 4 real guitar SoundFonts must produce acoustically distinct PCM buffers
        Assert.NotEqual(toneBuffers[GuitarToneKind.Acoustic], toneBuffers[GuitarToneKind.ClassicalNylon]);
        Assert.NotEqual(toneBuffers[GuitarToneKind.Acoustic], toneBuffers[GuitarToneKind.ElectricClean]);
        Assert.NotEqual(toneBuffers[GuitarToneKind.ElectricClean], toneBuffers[GuitarToneKind.ElectricOverdrive]);
        Assert.NotEqual(toneBuffers[GuitarToneKind.ClassicalNylon], toneBuffers[GuitarToneKind.ElectricOverdrive]);
    }

    [Fact]
    public void SoundFontGuitarEngine_MartinAndFenderCoverHighFretsAndSupportToneShapingAndPerToneSlots()
    {
        Xianpu.Desktop.Services.SoundFontGuitarEngine.CustomSoundFontPath = null;
        Xianpu.Desktop.Services.SoundFontGuitarEngine.ClearPerToneCustomSoundFonts();
        Xianpu.Desktop.Services.SoundFontGuitarEngine.EnableToneShaping = true;
        Xianpu.Desktop.Services.SoundFontGuitarEngine.ClearCache();

        // Verify high-fret notes (MIDI 86 = 1st string 22nd fret) & Drop C (MIDI 36) ring cleanly on Martin & Fender
        foreach (var tone in new[] { GuitarToneKind.Acoustic, GuitarToneKind.ElectricClean, GuitarToneKind.ElectricOverdrive })
        {
            Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.TryRenderEventsStereo(
                [new Xianpu.Desktop.Services.SoundFontNoteEvent(36, 0, 420, 108), new Xianpu.Desktop.Services.SoundFontNoteEvent(86, 120, 420, 112)],
                tone,
                650,
                out var l,
                out var r));

            Assert.True(l.Length > 20000);
            var peak = 0.0;
            for (var i = 0; i < l.Length; i++)
            {
                Assert.False(double.IsNaN(l[i]) || double.IsInfinity(l[i]));
                Assert.False(double.IsNaN(r[i]) || double.IsInfinity(r[i]));
                peak = Math.Max(peak, Math.Max(Math.Abs(l[i]), Math.Abs(r[i])));
            }
            Assert.InRange(peak, 0.05, 1.0);
        }

        // Verify EnableToneShaping measurably shapes Martin Acoustic output
        Xianpu.Desktop.Services.SoundFontGuitarEngine.EnableToneShaping = false;
        Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.TryRenderEventsStereo(
            [new Xianpu.Desktop.Services.SoundFontNoteEvent(52, 0, 380, 104)],
            GuitarToneKind.Acoustic,
            450,
            out var dryL,
            out _));

        Xianpu.Desktop.Services.SoundFontGuitarEngine.EnableToneShaping = true;
        Assert.True(Xianpu.Desktop.Services.SoundFontGuitarEngine.TryRenderEventsStereo(
            [new Xianpu.Desktop.Services.SoundFontNoteEvent(52, 0, 380, 104)],
            GuitarToneKind.Acoustic,
            450,
            out var shapedL,
            out _));

        var maxDiff = 0.0;
        for (var i = 0; i < Math.Min(dryL.Length, shapedL.Length); i++)
            maxDiff = Math.Max(maxDiff, Math.Abs(dryL[i] - shapedL[i]));
        Assert.True(maxDiff > 0.01, "Martin Dreadnought tone shaping should audibly refine dry output");

        // Verify per-tone custom slot isolation
        Xianpu.Desktop.Services.SoundFontGuitarEngine.SetCustomSoundFontPath(GuitarToneKind.Acoustic, @"C:\fake\martin_custom.sf2");
        Assert.Equal(@"C:\fake\martin_custom.sf2", Xianpu.Desktop.Services.SoundFontGuitarEngine.GetCustomSoundFontPath(GuitarToneKind.Acoustic));
        Assert.Null(Xianpu.Desktop.Services.SoundFontGuitarEngine.GetCustomSoundFontPath(GuitarToneKind.ElectricClean));
        Xianpu.Desktop.Services.SoundFontGuitarEngine.ClearPerToneCustomSoundFonts();
    }

    [Fact]
    public void GuitarAudioService_SynthesizeGrooveBarWav_RendersFullStrumFingerstyleAndSlapBars()
    {
        var tuning = MusicTheoryCatalog.Tunings[0];
        var presets = new[]
        {
            GroovePatternCatalog.GetById("st_campfire"),
            GroovePatternCatalog.GetById("fs_53231323"),
            GroovePatternCatalog.GetById("st_slap_groove")
        };

        var wavs = new List<byte[]>();
        foreach (var preset in presets)
        {
            var wav = GuitarAudioService.SynthesizeGrooveBarWav(
                preset,
                "G",
                beats: 4,
                tuning: tuning,
                capo: 0,
                bpm: 96,
                masterVolume: 0.82,
                tone: GuitarToneKind.Acoustic);

            // 4 beats @ 96 BPM = 2.5s stereo 44.1kHz 16-bit -> > 400 KB
            Assert.True(wav.Length > 380_000, $"Expected full 4-beat stereo groove WAV for {preset.Id}, got {wav.Length} bytes");
            using var reader = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
            Assert.Equal(2, reader.WaveFormat.Channels);
            Assert.Equal(44100, reader.WaveFormat.SampleRate);
            var pcm = new byte[reader.Length];
            reader.ReadExactly(pcm);

            // Verify second half of the bar (beats 3 & 4) still has strong musical energy (not silent after beat 1!)
            var halfOffset = (int)(reader.SampleCount / 2) * reader.WaveFormat.BlockAlign;
            short latePeak = 0;
            for (var i = halfOffset; i + 1 < pcm.Length - 4000; i += 2)
            {
                var s = Math.Abs((int)BitConverter.ToInt16(pcm, i));
                if (s > latePeak) latePeak = (short)Math.Min(short.MaxValue, s);
            }
            Assert.True(latePeak > 2000, $"Groove {preset.Id} should continue playing strongly in beats 3-4 (latePeak={latePeak})");
            wavs.Add(wav);
        }

        Assert.NotEqual(wavs[0], wavs[1]);
        Assert.NotEqual(wavs[0], wavs[2]);
    }

    [Fact]
    public void MusicTheoryCatalog_SuggestChordReharmonizations_GeneratesTemporaryKey251AndPreservesTotalBeats()
    {
        // Classic Canon in C: C -> G -> Am -> Em -> F -> [C] -> F -> G
        var canon = new List<ProgressionStep>
        {
            new("C", "I", 4), new("G", "V", 4), new("Am", "vi", 4), new("Em", "iii", 4),
            new("F", "IV", 4), new("C", "I", 4), new("F", "IV", 4), new("G", "V", 4)
        };

        // Target index 5 (C right before F) -> auto-detects F Major (pitch=5) as temporary home key
        var (tempPc, tempMin, nextLbl) = MusicTheoryCatalog.ResolveDefaultTemporaryKey(canon, 5, songTonicPitch: 0, songIsMinor: false);
        Assert.Equal(5, tempPc);
        Assert.False(tempMin);
        Assert.Equal("F", nextLbl);

        var options = MusicTheoryCatalog.SuggestChordReharmonizations(canon, 5, songTonicPitch: 0, songIsMinor: false, tempPc, tempMin);
        Assert.True(options.Count >= 5);

        // 1. Secondary II-V-I in temporary F major: Gm7 (2b) -> C7 (2b)
        var iiV = options.First(o => o.ReplacementSteps.Count == 2 && o.ReplacementSteps[0].ChordName == "Gm7" && o.ReplacementSteps[1].ChordName == "C7");
        Assert.Equal(2, iiV.ReplacementSteps[0].Beats);
        Assert.Equal(2, iiV.ReplacementSteps[1].Beats);
        Assert.Equal("ii7/F", iiV.ReplacementSteps[0].Roman);
        Assert.Equal("V7/F", iiV.ReplacementSteps[1].Roman);
        Assert.Equal(32, iiV.FullSteps.Sum(s => s.Beats));
        Assert.Equal(8, canon.Count); // Original progression must remain completely untouched!

        // 2. Tritone sub: Gm7 -> Gb7; Passing Dim7: C -> Edim7; Slash bass: C/E
        Assert.Contains(options, o => o.ReplacementSteps.Count == 2 && o.ReplacementSteps[1].ChordName == "Gb7");
        Assert.Contains(options, o => o.ReplacementSteps.Count == 2 && o.ReplacementSteps[1].ChordName == "Edim7");
        Assert.Contains(options, o => o.ReplacementSteps.Count == 1 && o.ReplacementSteps[0].ChordName == "C/E");

        // 3. Minor temporary tonic (targeting G before Am -> index 1) produces Bm7b5 -> E7
        var (minPc, isMin, _) = MusicTheoryCatalog.ResolveDefaultTemporaryKey(canon, 1, songTonicPitch: 0, songIsMinor: false);
        Assert.Equal(9, minPc);
        Assert.True(isMin);
        var minorOpts = MusicTheoryCatalog.SuggestChordReharmonizations(canon, 1, songTonicPitch: 0, songIsMinor: false, minPc, isMin);
        Assert.Contains(minorOpts, o => o.ReplacementSteps.Count == 2 && o.ReplacementSteps[0].ChordName == "Bm7b5" && o.ReplacementSteps[1].ChordName == "E7");

        // 4. Custom user input "Gm9, C7" splits 4 beats cleanly into 2+2
        var custom = MusicTheoryCatalog.BuildCustomChordReharm(canon, 5, "Gm9, C7", 0, false, 5, false);
        Assert.NotNull(custom);
        Assert.Equal(2, custom!.ReplacementSteps.Count);
        Assert.Equal("Gm9", custom.ReplacementSteps[0].ChordName);
        Assert.Equal("C7", custom.ReplacementSteps[1].ChordName);
        Assert.Equal(32, custom.FullSteps.Sum(s => s.Beats));
    }

    [Fact]
    public void LyricLineEditHelper_CompactSpacedCjkLyrics_CompactsPerCharSpacesPreservesChordsAndEnglish()
    {
        var song = new SongModel
        {
            Title = "十万嬉皮",
            Lines =
            [
                new LyricLine
                {
                    Text = "大 梦 一 场 的 董 二 千 先 生",
                    AltLyrics =
                    [
                        "敌 视 现 实 虚 构 远 方",
                        "喜 欢 养 狗 不 爱 洗 头",
                        "借 酒 消 愁 不 太 能 喝"
                    ],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "E" },   // 大
                        new ChordPlacement { Position = 4, Name = "C#m" }, // 一
                        new ChordPlacement { Position = 10, Name = "A" },  // 董
                        new ChordPlacement { Position = 16, Name = "E" }   // 先
                    ]
                },
                new LyricLine
                {
                    Text = "推 开 窗 户   举 起 望 远 镜",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "E" },   // 推
                        new ChordPlacement { Position = 10, Name = "A" }   // 举
                    ]
                },
                new LyricLine
                {
                    Text = "oh Honey 我脑海里全都是你",
                    AltLyrics = ["   Honey 你目光里充满忧郁"],
                    Chords =
                    [
                        new ChordPlacement { Position = 3, Name = "B" } // Honey
                    ]
                },
                new LyricLine
                {
                    Text = "给我再去相信的勇气 越过谎言去拥抱你",
                    Chords =
                    [
                        new ChordPlacement { Position = 10, Name = "G" } // 越
                    ]
                }
            ]
        };

        var compacted = LyricLineEditHelper.CompactSpacedCjkLyrics(song);
        Assert.Equal(2, compacted);

        // Line 0: per-char spaces removed & chords stay locked to 大 / 一 / 董 / 先
        var l0 = song.Lines[0];
        Assert.Equal("大梦一场的董二千先生", l0.Text);
        Assert.Equal(["敌视现实虚构远方", "喜欢养狗不爱洗头", "借酒消愁不太能喝"], l0.AltLyrics);
        Assert.Equal(4, l0.Chords.Count);
        Assert.Equal('大', l0.Text[l0.Chords[0].Position]);
        Assert.Equal('一', l0.Text[l0.Chords[1].Position]);
        Assert.Equal('董', l0.Text[l0.Chords[2].Position]);
        Assert.Equal('先', l0.Text[l0.Chords[3].Position]);

        // Line 1: multi-space phrase pause preserved as 1 space while single inter-char spaces removed
        var l1 = song.Lines[1];
        Assert.Equal("推开窗户 举起望远镜", l1.Text);
        Assert.Equal('推', l1.Text[l1.Chords[0].Position]);
        Assert.Equal('举', l1.Text[l1.Chords[1].Position]);

        // Line 2: English words & stacked leading pickup spaces untouched
        var l2 = song.Lines[2];
        Assert.Equal("oh Honey 我脑海里全都是你", l2.Text);
        Assert.Equal(["   Honey 你目光里充满忧郁"], l2.AltLyrics);
        Assert.Equal(3, l2.Chords[0].Position);

        // Line 3: normal Chinese phrase pause untouched
        var l3 = song.Lines[3];
        Assert.Equal("给我再去相信的勇气 越过谎言去拥抱你", l3.Text);
        Assert.Equal('越', l3.Text[l3.Chords[0].Position]);
    }

    [Fact]
    public void AiScoreImporter_AutoAssignsDefaultCategoriesAndCompactsSpacedCjkOnImport()
    {
        var vocalJson = """
        {
          "mode": "vocal",
          "title": "十万嬉皮",
          "artist": "万能青年旅店",
          "originalKey": "E",
          "selectedKey": "E",
          "parts": [
            {
              "title": "主歌 1",
              "lines": [
                {
                  "main": "[E]大 梦 [C#m]一 场 的 [A]董 二 千 [E]先 生",
                  "alt": ["敌 视 现 实 虚 构 远 方"]
                }
              ]
            }
          ],
          "tabs": []
        }
        """;

        var vocal = AiScoreImporter.Parse(vocalJson);
        Assert.Equal(LibraryData.CategoryVocal, vocal.Song.Category);
        Assert.Equal(1, vocal.CompactedLineCount);
        Assert.Equal("大梦一场的董二千先生", vocal.Song.Lines[0].Text);
        Assert.Equal(["敌视现实虚构远方"], vocal.Song.Lines[0].AltLyrics);
        Assert.Equal('董', vocal.Song.Lines[0].Text[vocal.Song.Lines[0].Chords[2].Position]);

        // Ensure VocalPrompt includes full tabs[] bar schema so LLMs don't drop intro/interlude/outro TABs
        Assert.Contains("\"insertAfterLine\"", AiScoreImporter.VocalPrompt);
        Assert.Contains("\"bars\"", AiScoreImporter.VocalPrompt);
        Assert.Contains("\"notes\"", AiScoreImporter.VocalPrompt);

        var fingerstyleJson = """
        {
          "mode": "fingerstyle",
          "title": "风之诗",
          "originalKey": "G",
          "sections": [
            { "title": "前奏", "time": "4/4", "cols": 8, "bars": [ { "notes": [[0, 6, "3"], [2, 3, "0"]] } ] }
          ]
        }
        """;
        var fingerstyle = AiScoreImporter.Parse(fingerstyleJson);
        Assert.Equal(LibraryData.CategoryFingerstyle, fingerstyle.Song.Category);

        var electricTabJson = """
        {
          "mode": "electric_tab",
          "title": "Slow Dancing",
          "originalKey": "E",
          "sections": [
            { "title": "Intro", "time": "4/4", "cols": 8, "bars": [ { "chords": [[0, "C#m7"]], "notes": [[0, 3, "9"]] } ] }
          ]
        }
        """;
        var electricTab = AiScoreImporter.Parse(electricTabJson);
        Assert.Equal(LibraryData.CategoryElectricSolo, electricTab.Song.Category);

        var electricSoloJson = """
        {
          "mode": "electric_solo",
          "title": "爱我还是他 Solo",
          "originalKey": "B",
          "sections": [
            { "title": "间奏", "time": "4/4", "cols": 8, "bars": [ { "chords": [[0, "B"]], "notes": [[0, 3, "8", "~"]] } ] }
          ]
        }
        """;
        var electricSolo = AiScoreImporter.Parse(electricSoloJson);
        Assert.Equal(LibraryData.CategoryElectricSolo, electricSolo.Song.Category);
    }

    [Fact]
    public void LibraryData_EnsureDefaultCategories_AddsThreeDefaultsWithoutRemovingUserCategories()
    {
        var existing = new List<string> { "自己玩", "民谣" };
        LibraryData.EnsureDefaultCategories(existing);

        Assert.Equal(["弹唱", "指弹", "电吉他solo", "自己玩", "民谣"], existing);

        // Idempotent & case-insensitive check
        LibraryData.EnsureDefaultCategories(existing);
        Assert.Equal(["弹唱", "指弹", "电吉他solo", "自己玩", "民谣"], existing);
    }

    [Theory]
    [InlineData("vocal", "tabs")]
    [InlineData("fingerstyle", "sections")]
    [InlineData("electric_tab", "sections")]
    [InlineData("electric_solo", "sections")]
    public void AiScoreImporter_PromptsAndCompactJsonPreserveBarDetails(string mode, string sectionKey)
    {
        var prompt = mode switch
        {
            "vocal" => AiScoreImporter.VocalPrompt,
            "fingerstyle" => AiScoreImporter.FingerstylePrompt,
            "electric_tab" => AiScoreImporter.ElectricTabPrompt,
            _ => AiScoreImporter.ElectricSoloPrompt
        };
        Assert.Contains("`bars[].marker`", prompt);
        Assert.Contains("\"bendCurve\"", prompt);
        Assert.Contains("\"dur\": \"64\"", prompt);

        var json = $$"""
        { "mode": "{{mode}}", "title": "样例", "{{sectionKey}}": [{ "time": "4/4", "bars": [
            { "time": "3/4", "marker": " 间奏 Solo A ", "notes": [
                [0, 2, "13", "b"],
                { "col": 4, "str": 2, "fret": "15", "tech": "br", "bendCurve": [
                    { "position": 0, "semitones": 0 }, { "position": 0.5, "semitones": 2.5 },
                    { "position": 1, "semitones": 0 }, { "position": 2, "semitones": 3 },
                    { "semitones": 4 }
                ] }
            ] },
            { "notes": [[63, 1, "5"]], "metas": [{ "col": 63, "dur": "64" }] }
        ] }] }
        """;

        var song = AiScoreImporter.Parse(json).Song;
        var section = Assert.Single(song.TabSections);
        var first = section.Bars[0];
        Assert.Equal("间奏 Solo A", first.Marker);
        Assert.Equal("3/4", TabPainter.GetBarTimeSignature(section, 0));
        Assert.Equal("4/4", TabPainter.GetBarTimeSignature(section, 1));
        Assert.Equal(TabNoteTechnique.BendFull, first.Notes[0].Technique);
        Assert.Null(first.Notes[0].BendCurve);
        TabBendPoint[] expected = [new(0, 0), new(0.5, 2.5), new(1, 0)];
        Assert.Equal(expected, first.Notes[1].BendCurve);
        Assert.Equal(64, section.Bars[1].ColumnCount);
        Assert.Equal(63, Assert.Single(section.Bars[1].Notes).Column);
        Assert.Equal(TabDuration.SixtyFourth, Assert.Single(section.Bars[1].ColumnMetas).Duration);

        var native = AiScoreImporter.Parse(LibraryStore.SerializeSongSnapshot(song)).Song;
        Assert.Equal(first.Marker, native.TabSections[0].Bars[0].Marker);
        Assert.Equal(expected, native.TabSections[0].Bars[0].Notes[1].BendCurve);
    }

    [Fact]
    public void AiScoreImporter_DenseBars_Preserves24And32ColumnsAndThirtySecondDurations()
    {
        var bar1Notes = new List<string>();
        var bar1Metas = new List<string> { """{ "col": 0, "dur": "2", "rest": true }""" };
        for (var i = 0; i < 6; i++)
        {
            var col = 16 + i;
            bar1Notes.Add($"[{col}, 3, \"{11 + (i % 3)}\"]");
            bar1Metas.Add($"{{ \"col\": {col}, \"dur\": \"16\", \"tuplet\": 6 }}");
        }
        for (var i = 0; i < 8; i++)
        {
            var col = 24 + i;
            bar1Notes.Add($"[{col}, 2, \"{11 + (i % 4)}\"]");
            bar1Metas.Add($"{{ \"col\": {col}, \"dur\": \"32\" }}");
        }

        var bar2Notes = Enumerable.Range(0, 24).Select(c => $"[{c}, 1, \"{12 + (c % 5)}\"]");
        var bar2Metas = Enumerable.Range(0, 24).Select(c => $"{{ \"col\": {c}, \"dur\": \"16\", \"tuplet\": 6 }}");

        var bar3Notes = Enumerable.Range(0, 24).Select(c => $"[{c}, 2, \"{10 + (c % 4)}\"]");

        var json = $$"""
        {
          "mode": "electric_tab",
          "title": "慢冷",
          "artist": "李荣浩",
          "originalKey": "B",
          "bpm": 92,
          "sections": [
            {
              "kind": "interlude",
              "title": "Solo",
              "time": "4/4",
              "cols": 8,
              "bars": [
                {
                  "cols": 32,
                  "notes": [{{string.Join(",", bar1Notes)}}],
                  "metas": [{{string.Join(",", bar1Metas)}}]
                },
                {
                  "cols": 24,
                  "notes": [{{string.Join(",", bar2Notes)}}],
                  "metas": [{{string.Join(",", bar2Metas)}}]
                },
                {
                  "notes": [{{string.Join(",", bar3Notes)}}]
                }
              ]
            }
          ]
        }
        """;

        var result = AiScoreImporter.Parse(json);
        LibraryStore.NormalizeSong(result.Song);

        var sec = Assert.Single(result.Song.TabSections);
        Assert.Equal(3, sec.Bars.Count);

        // Bar 1: 32-column bar with half rest + 6 sextuplets + 8 thirty-second notes
        var b1 = sec.Bars[0];
        Assert.Equal(32, b1.ColumnCount);
        Assert.Equal(14, b1.Notes.Count);
        Assert.Equal(14, b1.Notes.Select(n => n.Column).Distinct().Count());
        Assert.Equal(TabDuration.ThirtySecond, b1.ColumnMetas.First(m => m.Column == 24).Duration);
        Assert.Equal(6, b1.ColumnMetas.First(m => m.Column == 16).TupletGroup);

        // Bar 2: 24-column bar with 24 continuous sextuplets, zero stacking
        var b2 = sec.Bars[1];
        Assert.Equal(24, b2.ColumnCount);
        Assert.Equal(24, b2.Notes.Count);
        Assert.Equal(24, b2.Notes.Select(n => n.Column).Distinct().Count());
        Assert.All(b2.ColumnMetas, m => Assert.Equal(6, m.TupletGroup));

        // Bar 3: omitted per-bar cols auto-expands from section default 8 to 24 instead of clamping notes
        var b3 = sec.Bars[2];
        Assert.Equal(24, b3.ColumnCount);
        Assert.Equal(24, b3.Notes.Select(n => n.Column).Distinct().Count());
    }

    [Fact]
    public void TabPainter_SextupletsThirtySecondNotesAndGraceLinks_PlaybackAndLayoutRemainAccurate()
    {
        var bar1 = new TabBar { ColumnCount = 32 };
        bar1.ColumnMetas.Add(new TabColumnMeta { Column = 0, Duration = TabDuration.Half, IsRest = true });
        for (var i = 0; i < 6; i++)
        {
            var col = 16 + i;
            bar1.Notes.Add(new TabNote { Column = col, StringIndex = 2, Fret = (11 + (i % 3)).ToString() });
            bar1.ColumnMetas.Add(new TabColumnMeta { Column = col, Duration = TabDuration.Sixteenth, TupletGroup = 6 });
        }
        for (var i = 0; i < 8; i++)
        {
            var col = 24 + i;
            bar1.Notes.Add(new TabNote { Column = col, StringIndex = 1, Fret = (11 + (i % 4)).ToString() });
            bar1.ColumnMetas.Add(new TabColumnMeta { Column = col, Duration = TabDuration.ThirtySecond });
        }

        var bar2 = new TabBar { ColumnCount = 24 };
        for (var c = 0; c < 24; c++)
        {
            bar2.Notes.Add(new TabNote
            {
                Column = c,
                StringIndex = c < 12 ? 1 : 0,
                Fret = (12 + (c % 5)).ToString(),
                LinkToNext = c == 5 ? TabLinkKind.Slide : TabLinkKind.None,
                GraceFret = c == 6 ? "15" : "",
                GraceLink = c == 6 ? TabLinkKind.Slide : TabLinkKind.None
            });
            bar2.ColumnMetas.Add(new TabColumnMeta { Column = c, Duration = TabDuration.Sixteenth, TupletGroup = 6 });
        }

        var section = new TabSection
        {
            Title = "Solo",
            TimeSignature = "4/4",
            ColumnsPerBar = 16,
            ShowRhythmStems = true,
            Bars = [bar1, bar2]
        };

        // 1. Playback timing sums to exact bar column counts (4.0 quarter beats each)
        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
        var bar1Steps = steps.Where(s => s.BarIndex == 0).ToList();
        var bar2Steps = steps.Where(s => s.BarIndex == 1).ToList();
        Assert.Equal(15, bar1Steps.Count);
        Assert.True(bar1Steps[0].IsRest);
        Assert.InRange(bar1Steps[0].StepColumns, 15.99, 16.01);
        Assert.InRange(bar1Steps[1].StepColumns, 1.32, 1.34); // 16th sextuplet = 1/6 beat = 4/3 of a 32nd col
        Assert.InRange(bar1Steps[7].StepColumns, 0.99, 1.01); // 32nd note = 1/8 beat = 1.0 of a 32nd col
        Assert.InRange(bar1Steps.Sum(s => s.StepColumns), 31.95, 32.05);

        Assert.Equal(24, bar2Steps.Count);
        Assert.All(bar2Steps, s => Assert.InRange(s.StepColumns, 0.99, 1.01));
        Assert.InRange(bar2Steps.Sum(s => s.StepColumns), 23.95, 24.05);

        // 2. Auto duration inference distinguishes 32nd grid (32 cols) from 16th-sextuplet grid (24 cols)
        var auto32Bar = new TabBar
        {
            ColumnCount = 32,
            Notes = Enumerable.Range(0, 32).Select(c => new TabNote { Column = c, StringIndex = 0, Fret = "12" }).ToList()
        };
        var auto24Bar = new TabBar
        {
            ColumnCount = 24,
            Notes = Enumerable.Range(0, 24).Select(c => new TabNote { Column = c, StringIndex = 0, Fret = "12" }).ToList()
        };
        Assert.Equal(TabDuration.ThirtySecond, TabPainter.ResolveBarDurations(auto32Bar, "4/4")[0]);
        Assert.Equal(TabDuration.Sixteenth, TabPainter.ResolveBarDurations(auto24Bar, "4/4")[0]);

        // 3. Adaptive layout keeps every dense bar within availableWidth and monotonic column centers
        var rows = TabPainter.ComputeSectionRows(820, section);
        Assert.NotEmpty(rows);
        foreach (var row in rows)
        {
            Assert.True(row.ContentWidth <= 820.5);
            foreach (var bl in row.Bars)
            {
                for (var c = 1; c < bl.ColumnLayout.ColumnCount; c++)
                    Assert.True(bl.ColumnLayout.GetCenter(c) > bl.ColumnLayout.GetCenter(c - 1));
            }
        }
    }

    [Fact]
    public void ScoreShareCodec_V2BinaryAndStealthVariationSelectors_RoundTripLosslesslyAndBeatV1Size()
    {
        var barTemplate = new TabBar
        {
            ColumnCount = 16,
            RepeatStart = true,
            RepeatEnd = true,
            RepeatCount = 3,
            AlternateEnding = 1,
            Notes =
            [
                new TabNote { Column = 0, StringIndex = 5, Fret = "3", LinkToNext = TabLinkKind.HammerOn },
                new TabNote { Column = 2, StringIndex = 4, Fret = "5", Technique = TabNoteTechnique.Vibrato },
                new TabNote { Column = 4, StringIndex = 2, Fret = "15", GraceFret = "13", GraceLink = TabLinkKind.Slide },
                new TabNote { Column = 6, StringIndex = 1, Fret = "X" },
                new TabNote { Column = 8, StringIndex = 0, Fret = "12", Technique = TabNoteTechnique.BendFullVibrato }
            ],
            ChordMarks = [new TabChordMark { Column = 0, Text = "G" }, new TabChordMark { Column = 8, Text = "D/F#" }],
            ColumnMetas =
            [
                new TabColumnMeta { Column = 0, Duration = TabDuration.Eighth, Dotted = true, PalmMute = true, Accent = true },
                new TabColumnMeta { Column = 2, Duration = TabDuration.Sixteenth, Strum = TabStrumKind.Down, LetRing = true },
                new TabColumnMeta { Column = 4, Duration = TabDuration.Sixteenth, TupletGroup = 3 },
                new TabColumnMeta { Column = 8, Duration = TabDuration.Quarter, IsRest = false }
            ]
        };

        var song = new SongModel
        {
            Title = "晴天路口",
            Artist = "测试吉他手",
            OriginalKey = "G",
            SelectedKey = "C",
            Capo = "夹2品",
            Bpm = 84,
            Category = "民谣原创",
            ChordDisplayMode = "first-diagram",
            ColumnMode = 2,
            ShowChordGuide = true,
            ShowTabSections = true,
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "主歌 A",
                    Text = "风吹过旧街口 路灯把影子拉长",
                    AltLyrics = ["第二段主歌 夕阳染红了窗台"],
                    RepeatCount = 2,
                    Chords =
                    [
                        new ChordPlacement { Position = 0, BeforeChar = true, Name = "C", ShapeId = "C_open" },
                        new ChordPlacement { Position = 7, BeforeChar = false, Name = "G", ShapeId = "" }
                    ]
                },
                new LyricLine
                {
                    Text = "如果时间能倒流 回到相遇的路口",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Am" },
                        new ChordPlacement { Position = 8, Name = "Em" }
                    ]
                },
                new LyricLine
                {
                    Text = "如果时间能倒流 回到相遇的路口",
                    IsReferenceLine = true,
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "F" },
                        new ChordPlacement { Position = 8, Name = "G" }
                    ]
                }
            ],
            TabSections =
            [
                new TabSection
                {
                    Kind = TabSectionKind.Interlude,
                    Title = "间奏 Solo",
                    InsertAfterLineIndex = 1,
                    TimeSignature = "6/8",
                    ColumnsPerBar = 16,
                    ShowRhythmStems = false,
                    Bars = [barTemplate.Clone(), barTemplate.Clone(), barTemplate.Clone(), barTemplate.Clone()]
                }
            ]
        };

        // 1. v2 compact token must be significantly shorter than v1 JSON token
        var v1Token = Xianpu.Desktop.Services.ScoreShareCodec.EncodeSongToToken(song);
        var v2Token = Xianpu.Desktop.Services.ScoreShareCodec.EncodeSongToCompactToken(song);
        Assert.StartsWith("XIANPU://v2/", v2Token);
        Assert.True(v2Token.Length < v1Token.Length * 0.70, $"Expected v2 ({v2Token.Length}) < 70% of v1 ({v1Token.Length})");

        // 2. Visible v2 message round-trip (with simulated chat line break)
        var visibleMsg = Xianpu.Desktop.Services.ScoreShareCodec.FormatVisibleShareMessage(song);
        var wrappedVisible = visibleMsg.Insert(visibleMsg.Length - 15, "\r\n");
        Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryDecodeSongFromText(wrappedVisible, out var decodedV2, out var errV2), errV2);
        Assert.NotNull(decodedV2);
        AssertFullSongFidelity(song, decodedV2!);

        // 3. Stealth Variation-Selector share message: zero visible gibberish + survives extra surrounding emojis (U+FE0F)
        var stealthMsg = Xianpu.Desktop.Services.ScoreShareCodec.FormatStealthShareMessage(song);
        Assert.Contains("【弦笺曲谱】", stealthMsg);
        Assert.DoesNotContain("XIANPU://", stealthMsg);
        var noisyChatMsg = "❤️ 分享一首超好弹的谱子\r\n" + stealthMsg + "\r\n✌️ 收到回我";
        Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryExtractToken(noisyChatMsg, out var stealthFp));
        Assert.StartsWith("XIANPU://stealth/", stealthFp);
        Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryDecodeSongFromText(noisyChatMsg, out var decodedStealth, out var errStealth), errStealth);
        Assert.NotNull(decodedStealth);
        AssertFullSongFidelity(song, decodedStealth!);

        // 4. Truncated/corrupted stealth payload is rejected cleanly by CRC32
        var truncated = stealthMsg[..^Math.Min(40, stealthMsg.Length / 3)];
        Assert.False(Xianpu.Desktop.Services.ScoreShareCodec.TryDecodeSongFromText(truncated, out _, out _));

        static void AssertFullSongFidelity(SongModel expected, SongModel actual)
        {
            Assert.Equal(expected.Title, actual.Title);
            Assert.Equal(expected.Artist, actual.Artist);
            Assert.Equal(expected.OriginalKey, actual.OriginalKey);
            Assert.Equal(expected.SelectedKey, actual.SelectedKey);
            Assert.Equal(expected.Capo, actual.Capo);
            Assert.Equal(expected.Bpm, actual.Bpm);
            Assert.Equal(expected.Category, actual.Category);
            Assert.Equal(expected.ChordDisplayMode, actual.ChordDisplayMode);
            Assert.Equal(expected.ColumnMode, actual.ColumnMode);
            Assert.Equal(expected.ShowChordGuide, actual.ShowChordGuide);
            Assert.Equal(expected.ShowTabSections, actual.ShowTabSections);

            Assert.Equal(expected.Lines.Count, actual.Lines.Count);
            Assert.Equal("主歌 A", actual.Lines[0].PartTitle);
            Assert.Equal(2, actual.Lines[0].RepeatCount);
            Assert.Single(actual.Lines[0].AltLyrics);
            Assert.Equal("第二段主歌 夕阳染红了窗台", actual.Lines[0].AltLyrics[0]);
            Assert.True(actual.Lines[0].Chords[0].BeforeChar);
            Assert.Equal("C_open", actual.Lines[0].Chords[0].ShapeId);
            Assert.True(actual.Lines[2].IsReferenceLine);

            Assert.Single(actual.TabSections);
            var sec = actual.TabSections[0];
            Assert.Equal(TabSectionKind.Interlude, sec.Kind);
            Assert.Equal("间奏 Solo", sec.Title);
            Assert.Equal(1, sec.InsertAfterLineIndex);
            Assert.Equal("6/8", sec.TimeSignature);
            Assert.Equal(16, sec.ColumnsPerBar);
            Assert.False(sec.ShowRhythmStems);
            Assert.Equal(4, sec.Bars.Count);
            var b3 = sec.Bars[3];
            Assert.True(b3.RepeatStart);
            Assert.True(b3.RepeatEnd);
            Assert.Equal(3, b3.RepeatCount);
            Assert.Equal(1, b3.AlternateEnding);
            Assert.Equal(5, b3.Notes.Count);
            Assert.Equal("13", b3.Notes[2].GraceFret);
            Assert.Equal(TabLinkKind.Slide, b3.Notes[2].GraceLink);
            Assert.Equal("X", b3.Notes[3].Fret);
            Assert.Equal(TabNoteTechnique.BendFullVibrato, b3.Notes[4].Technique);
            Assert.Equal(2, b3.ChordMarks.Count);
            Assert.Equal("D/F#", b3.ChordMarks[1].Text);
            Assert.Equal(3, b3.ColumnMetas[2].TupletGroup);
            Assert.Equal(TabStrumKind.Down, b3.ColumnMetas[1].Strum);
        }
    }

    [Fact]
    public void ScoreShareCardService_QrCardSurvivesWeChatLossyJpegCompressionAndResize()
    {
        Exception? threadEx = null;
        var thread = new Thread(() =>
        {
            try
            {
                var song = new SongModel
                {
                    Title = "蓝调名片测试",
                    Artist = "弦笺乐手",
                    OriginalKey = "Am",
                    SelectedKey = "Am",
                    Capo = "夹3品",
                    Bpm = 96,
                    Category = LibraryData.CategoryVocal,
                    Lines =
                    [
                        new LyricLine
                        {
                            PartTitle = "副歌",
                            Text = "弹一首不需要原图也能传的吉他谱",
                            Chords =
                            [
                                new ChordPlacement { Position = 0, Name = "Am7" },
                                new ChordPlacement { Position = 6, Name = "Dm7" },
                                new ChordPlacement { Position = 12, Name = "G7" }
                            ]
                        }
                    ],
                    TabSections =
                    [
                        new TabSection
                        {
                            Title = "前奏",
                            ColumnsPerBar = 8,
                            Bars =
                            [
                                new TabBar
                                {
                                    ColumnCount = 8,
                                    Notes =
                                    [
                                        new TabNote { Column = 0, StringIndex = 4, Fret = "0" },
                                        new TabNote { Column = 2, StringIndex = 2, Fret = "2", LinkToNext = TabLinkKind.HammerOn },
                                        new TabNote { Column = 4, StringIndex = 1, Fret = "1" }
                                    ]
                                }
                            ]
                        }
                    ]
                };

                // 1. Render studio QR share card PNG
                Assert.True(
                    Xianpu.Desktop.Services.ScoreShareCardService.TryRenderShareCard(
                        song,
                        out var pngBytes,
                        out var previewBitmap,
                        out var payloadBytes,
                        out var renderErr),
                    renderErr);
                Assert.NotNull(previewBitmap);
                Assert.True(pngBytes.Length > 2000);
                Assert.True(payloadBytes > 20 && payloadBytes < 400);

                // 2. PNG tEXt fast-path succeeds
                Assert.True(Xianpu.Desktop.Services.ScoreShareCodec.TryExtractSongFromPngBytes(pngBytes, out var fromText));
                Assert.Equal("蓝调名片测试", fromText!.Title);

                // 3. Simulate WeChat non-original image: strip PNG metadata, scale down to 85%, and re-encode as lossy JPEG (Quality=72)
                var scaled = new System.Windows.Media.Imaging.TransformedBitmap(
                    previewBitmap!,
                    new System.Windows.Media.ScaleTransform(0.85, 0.85));
                var jpgEncoder = new System.Windows.Media.Imaging.JpegBitmapEncoder { QualityLevel = 72 };
                jpgEncoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(scaled));
                using var jpgMs = new MemoryStream();
                jpgEncoder.Save(jpgMs);
                var jpgBytes = jpgMs.ToArray();

                // Verify PNG tEXt is completely gone in JPEG
                Assert.False(Xianpu.Desktop.Services.ScoreShareCodec.TryExtractSongFromPngBytes(jpgBytes, out _));

                // Save temporary JPG and verify ScoreShareCardService decodes QR seamlessly!
                var tmpJpg = Path.Combine(Path.GetTempPath(), $"stringnote_qr_test_{Guid.NewGuid():N}.jpg");
                try
                {
                    File.WriteAllBytes(tmpJpg, jpgBytes);
                    Assert.True(
                        Xianpu.Desktop.Services.ScoreShareCardService.TryDecodeSongFromImageFile(
                            tmpJpg,
                            out var decodedFromJpg,
                            out var sourceLabel,
                            out var decodeErr),
                        decodeErr);
                    Assert.NotNull(decodedFromJpg);
                    Assert.Equal("弦笺曲谱二维码", sourceLabel);
                    Assert.Equal("蓝调名片测试", decodedFromJpg!.Title);
                    Assert.Equal("Am", decodedFromJpg.SelectedKey);
                    Assert.Equal("夹3品", decodedFromJpg.Capo);
                    Assert.Equal(96, decodedFromJpg.Bpm);
                    Assert.Single(decodedFromJpg.Lines);
                    Assert.Equal("Am7", decodedFromJpg.Lines[0].Chords[0].Name);
                    Assert.Single(decodedFromJpg.TabSections);
                    Assert.Equal(TabLinkKind.HammerOn, decodedFromJpg.TabSections[0].Bars[0].Notes[1].LinkToNext);
                }
                finally
                {
                    if (File.Exists(tmpJpg)) File.Delete(tmpJpg);
                }
            }
            catch (Exception ex)
            {
                threadEx = ex;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();

        if (threadEx is not null)
            throw new Exception("STA QR Share Card test failed", threadEx);
    }

    [Fact]
    public void LyricLineEditHelper_MergeAdjacentLines_PreservesMultipleTrailingAndLeadingChordsWithoutSwallowing()
    {
        // Exact real-world scenario: first line has TWO trailing chords at line end (Em7 BeforeChar + G5/D trailing)
        var song = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "整理一遍又一遍又一遍",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, BeforeChar = true, Name = "D/C", ShapeId = "D/C" },
                        new ChordPlacement { Position = 4, BeforeChar = true, Name = "Bm7", ShapeId = "Bm7" },
                        new ChordPlacement { Position = 10, BeforeChar = true, Name = "Em7", ShapeId = "Em7" },
                        new ChordPlacement { Position = 10, BeforeChar = false, Name = "G5/D", ShapeId = "G5/D" }
                    ]
                },
                new LyricLine
                {
                    Text = "爱情是你的抗体我的病原",
                    Chords =
                    [
                        new ChordPlacement { Position = 3, BeforeChar = false, Name = "Csus2", ShapeId = "Csus2" },
                        new ChordPlacement { Position = 7, BeforeChar = false, Name = "Bm7", ShapeId = "Bm7" }
                    ]
                }
            ]
        };

        var mergedIdx = LyricLineEditHelper.MergeAdjacentLines(song, 0);
        Assert.Equal(0, mergedIdx);
        Assert.Single(song.Lines);

        var merged = song.Lines[0];
        Assert.Equal(["D/C", "Bm7", "Em7", "G5/D", "Csus2", "Bm7"], merged.Chords.Select(c => c.Name).ToArray());

        var aiIdx = merged.Text.IndexOf('爱');
        Assert.True(aiIdx >= 14, $"Expected generous seam space before '爱', got '{merged.Text}'");
        Assert.Equal(10, merged.Chords[2].Position); // Em7
        Assert.Equal(12, merged.Chords[3].Position); // G5/D
        Assert.Equal('你', merged.Text[merged.Chords[4].Position]);
        Assert.Equal('我', merged.Text[merged.Chords[5].Position]);

        // Round-trip split right before '爱' must also keep all 4 chords on line 0 without swallowing G5/D
        LyricLineEditHelper.SplitLineAt(song, 0, merged.Text, aiIdx);
        Assert.Equal(2, song.Lines.Count);
        Assert.Equal(["D/C", "Bm7", "Em7", "G5/D"], song.Lines[0].Chords.Select(c => c.Name).ToArray());
        Assert.Equal(["Csus2", "Bm7"], song.Lines[1].Chords.Select(c => c.Name).ToArray());
        Assert.Equal('你', song.Lines[1].Text[song.Lines[1].Chords[0].Position]);
        Assert.Equal('我', song.Lines[1].Text[song.Lines[1].Chords[1].Position]);

        // Additional edge case: first has 2 trailing chords + second has leading-space chord + chord on char 0
        var songSeamDense = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "晚风吹过  ",
                    Chords =
                    [
                        new ChordPlacement { Position = 4, Name = "F", ShapeId = "F" },
                        new ChordPlacement { Position = 5, Name = "G", ShapeId = "G" }
                    ]
                },
                new LyricLine
                {
                    Text = "  夜色",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Am", ShapeId = "Am" },
                        new ChordPlacement { Position = 2, Name = "Em", ShapeId = "Em" }
                    ]
                }
            ]
        };

        LyricLineEditHelper.MergeAdjacentLines(songSeamDense, 0);
        Assert.Equal(["F", "G", "Am", "Em"], songSeamDense.Lines[0].Chords.Select(c => c.Name).ToArray());
        Assert.Equal(4, songSeamDense.Lines[0].Chords.Select(c => (c.Position, c.BeforeChar)).Distinct().Count());
        Assert.Equal('夜', songSeamDense.Lines[0].Text[songSeamDense.Lines[0].Chords[3].Position]);

        // Merging a lyric line with trailing chords into a chord-only empty line preserves all chords
        var songEmptyTail = new SongModel
        {
            Lines =
            [
                new LyricLine
                {
                    Text = "尾奏",
                    Chords =
                    [
                        new ChordPlacement { Position = 2, BeforeChar = true, Name = "C", ShapeId = "C" },
                        new ChordPlacement { Position = 2, BeforeChar = false, Name = "G", ShapeId = "G" }
                    ]
                },
                new LyricLine
                {
                    Text = "",
                    Chords = [new ChordPlacement { Position = 0, Name = "Am", ShapeId = "Am" }]
                }
            ]
        };
        LyricLineEditHelper.MergeAdjacentLines(songEmptyTail, 0);
        Assert.Equal(["C", "G", "Am"], songEmptyTail.Lines[0].Chords.Select(c => c.Name).ToArray());
    }

    [Fact]
    public void Pcm16WaveWriter_FinalizesStereoFormatAndPreservesSamplesAcrossBlocks()
    {
        var left = new double[1025];
        var right = new double[1025];
        left[0] = 3;
        right[0] = -3;
        left[^1] = -0.5;
        right[^1] = 0.5;
        var wav = Xianpu.Desktop.Services.Pcm16WaveWriter.Stereo(44100, left, right, 0.5);
        using var reader = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
        Assert.Equal(NAudio.Wave.WaveFormatEncoding.Pcm, reader.WaveFormat.Encoding);
        Assert.Equal(2, reader.WaveFormat.Channels);
        Assert.Equal(16, reader.WaveFormat.BitsPerSample);
        Assert.Equal(44100, reader.WaveFormat.SampleRate);
        Assert.Equal(1025, reader.SampleCount);

        var pcm = new byte[reader.Length];
        reader.ReadExactly(pcm);
        Assert.Equal(short.MaxValue, BitConverter.ToInt16(pcm, 0));
        Assert.Equal(-short.MaxValue, BitConverter.ToInt16(pcm, 2));
        Assert.All(pcm[4..^4], value => Assert.Equal(0, value));
        Assert.Equal(-8191, BitConverter.ToInt16(pcm, pcm.Length - 4));
        Assert.Equal(8191, BitConverter.ToInt16(pcm, pcm.Length - 2));
    }

    [Fact]
    public void WinWaveOutPlayer_StreamsAnIntroAndRepeatsLoopWithoutAddingFrames()
    {
        var source = new Xianpu.Desktop.Services.WinWaveOutPlayer.PcmPlaybackSource();
        var intro = new byte[] { 1, 2, 3, 4 };
        var loop = new byte[] { 5, 6, 7, 8, 9, 10, 11, 12 };
        var buffer = new byte[24];

        source.Reset(intro, loop);
        Assert.Equal(24, source.Read(buffer));
        Assert.Equal(new byte[] { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 5, 6, 7, 8, 9, 10, 11, 12, 5, 6, 7, 8 }, buffer);
        Assert.Equal(4, source.Read(buffer.AsSpan(0, 4)));
        Assert.Equal(loop[4..], buffer[..4]);

        source.Reset(loop.AsMemory(4), null);
        Array.Clear(buffer);
        Assert.Equal(4, source.Read(buffer));
        Assert.Equal(loop[4..], buffer[..4]);
        Assert.All(buffer[4..], value => Assert.Equal(0, value));
        Assert.Equal(0, source.Read(buffer));
    }

    [Fact]
    public async Task WinWaveOutPlayer_ExtractsStereoAndUpmixesMonoWav_AndHandlesConcurrentToneSwitches()
    {
        // 1. Mono count-in click WAV upmixes cleanly to stereo PCM-16 (L == R) with non-zero audio
        var clickWav = GuitarAudioService.SynthesizeDrillStepWav(
            midiNote: null,
            isNoteAccent: false,
            playClick: true,
            isDownbeatClick: true,
            durationMs: 140,
            masterVolume: 0.78);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(clickWav, out var clickStereo));
        Assert.True(clickStereo.Length > 0 && clickStereo.Length % 4 == 0);
        var clickPeak = 0;
        for (var i = 0; i < clickStereo.Length; i += 4)
        {
            var l = BitConverter.ToInt16(clickStereo, i);
            var r = BitConverter.ToInt16(clickStereo, i + 2);
            Assert.Equal(l, r);
            clickPeak = Math.Max(clickPeak, Math.Abs((int)l));
        }
        Assert.True(clickPeak > 1000, $"Expected audible click peak, got {clickPeak}");

        // 2. Concurrent synthesis across all 4 tones (simulating mid-playback tone switching) yields non-silent stereo PCM
        var tones = new[]
        {
            GuitarToneKind.Acoustic,
            GuitarToneKind.ClassicalNylon,
            GuitarToneKind.ElectricClean,
            GuitarToneKind.ElectricOverdrive
        };

        var tasks = tones.Select((tone, idx) => Task.Run(() =>
        {
            var wav = GuitarAudioService.SynthesizeDrillStepWav(
                midiNote: 60 + idx * 2,
                isNoteAccent: idx % 2 == 0,
                playClick: true,
                isDownbeatClick: idx == 0,
                durationMs: 320,
                masterVolume: 0.78,
                tone: tone);
            Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(wav, out var pcm));
            var peak = 0;
            for (var i = 0; i < pcm.Length; i += 2)
                peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(pcm, i)));
            Assert.True(peak > 1500, $"Tone {tone} produced near-silent PCM peak={peak}");
        })).ToArray();

        await Task.WhenAll(tasks);
    }

    [Fact]
    public void GuitarAudioService_SlowBpmLongTabSection_Exceeding49Seconds_RendersWithoutIntOverflow()
    {
        // 9 bars of 4/4 at BPM 30 = 72 seconds (> int.MaxValue / 44100 ≈ 48.7s, which previously overflowed int32!)
        var bars = new List<TabBar>();
        for (var b = 0; b < 9; b++)
        {
            var bar = new TabBar { ColumnCount = 8 };
            if (b == 0)
            {
                // Dotted half rest (6 seconds at BPM 30) + 2 eighth pickup notes
                bar.ColumnMetas.Add(new TabColumnMeta { Column = 0, Duration = TabDuration.Half, Dotted = true, IsRest = true });
                bar.Notes.Add(new TabNote { Column = 6, StringIndex = 3, Fret = "13" });
                bar.Notes.Add(new TabNote { Column = 7, StringIndex = 2, Fret = "11" });
            }
            else
            {
                bar.Notes.Add(new TabNote { Column = 0, StringIndex = 2, Fret = "11" });
                bar.Notes.Add(new TabNote { Column = 4, StringIndex = 1, Fret = "12" });
            }
            bars.Add(bar);
        }

        var section = new TabSection
        {
            Title = "Slow Practice Solo",
            TimeSignature = "4/4",
            ColumnsPerBar = 8,
            Bars = bars
        };

        var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0]);
        var rendered = GuitarAudioService.SynthesizeTabSectionPlayback(section, steps, bpm: 30, masterVolume: 0.78, tone: GuitarToneKind.ElectricClean);

        Assert.True(rendered.TotalDurationMs >= 70_000, $"Expected >= 70s at BPM 30, got {rendered.TotalDurationMs}ms");
        Assert.True(rendered.WavBytes.Length > 10_000_000, $"Expected > 10MB stereo WAV, got {rendered.WavBytes.Length} bytes");
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(rendered.WavBytes, out var pcm));

        // Verify audio in bar 8 (past the old 48.7s overflow cliff!) is genuinely audible
        var bar8OffsetSamples = (int)(44100L * 64); // ~64s
        var bar8ByteStart = Math.Min(pcm.Length - 4000, bar8OffsetSamples * 4);
        var latePeak = 0;
        for (var i = bar8ByteStart; i < Math.Min(pcm.Length, bar8ByteStart + 44100 * 4); i += 2)
            latePeak = Math.Max(latePeak, Math.Abs((int)BitConverter.ToInt16(pcm, i)));
        Assert.True(latePeak > 1000, $"Expected audible note near bar 9 (~64s), got peak={latePeak}");

        // Verify EvaluatePlayheadAt coalesces note + trailing-rest steps at the same (Bar, Col) without snapping backwards
        var syntheticTimeline = new List<TabScheduledPlayhead>
        {
            new(0, 4, 1000, 1000), // note at col 4 (1000..2000ms)
            new(0, 4, 2000, 1000), // trailing rest at col 4 (2000..3000ms)
            new(0, 8, 3000, 1000)  // next note at col 8 (3000..4000ms)
        };
        var cursorIdx = -1;
        var phAt1500 = TabPainter.EvaluatePlayheadAt(syntheticTimeline, 1500, ref cursorIdx)!;
        var phAt2500 = TabPainter.EvaluatePlayheadAt(syntheticTimeline, 2500, ref cursorIdx)!;
        Assert.Equal(4, phAt1500.ActiveColumn);
        Assert.Equal(8, phAt1500.NextSameBarColumn); // Must target col 8, NOT -1 (barRight)!
        Assert.InRange(phAt1500.StepProgress, 0.24, 0.26);
        Assert.Equal(4, phAt2500.ActiveColumn);
        Assert.Equal(8, phAt2500.NextSameBarColumn);
        Assert.InRange(phAt2500.StepProgress, 0.74, 0.76);
    }

    [Fact]
    public void MetronomeService_BuildsFullTailClicksAndContinuousBarLoopWavWithAudibleBeats()
    {
        var singleClick = MetronomeService.BuildWoodblockWav(1320.0, totalDurationMs: 180, amplitude: 0.92);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(singleClick, out var singlePcm));
        Assert.True(singlePcm.Length >= 44100 * 4 * 170 / 1000, "Single metronome click should include >=170ms tail");

        var loopWav = MetronomeService.BuildBarLoopWav(bpm: 45, beatsPerBar: 4);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(loopWav, out var loopPcm));
        // 4 beats at 45 BPM = 5.333s -> ~940,800 bytes of 44.1kHz stereo 16-bit PCM
        var samplesPerBeat = (int)Math.Round(44100 * (60.0 / 45.0));
        Assert.Equal(samplesPerBeat * 4 * 4, loopPcm.Length);

        for (var beat = 0; beat < 4; beat++)
        {
            var byteStart = beat * samplesPerBeat * 4;
            var peak = 0;
            for (var i = byteStart; i < byteStart + 44100 / 20 * 4; i += 2)
                peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(loopPcm, i)));
            Assert.True(peak > 12000, $"Expected punchy woodblock peak on beat {beat + 1}, got {peak}");
        }
    }

    [Fact]
    public void PitchDetector_ResistsLaptopMicOctaveUpErrorsHumAndNoise()
    {
        const int sr = 44100;
        var std = MusicTheoryCatalog.GetTuning("standard");

        static float[] MakeLaptopMicLowString(double f0Hz, double fundAmp, double harm2Amp, double harm3Amp, double hum50Amp, double noiseAmp, int len = 6144)
        {
            var rng = new Random(2026);
            var buf = new float[len];
            for (var i = 0; i < len; i++)
            {
                var t = (double)i / sr;
                var sig = fundAmp * Math.Sin(2.0 * Math.PI * f0Hz * t)
                        + harm2Amp * Math.Sin(2.0 * Math.PI * f0Hz * 2.0 * t)
                        + harm3Amp * Math.Sin(2.0 * Math.PI * f0Hz * 3.0 * t)
                        + hum50Amp * Math.Sin(2.0 * Math.PI * 50.0 * t)
                        + noiseAmp * (rng.NextDouble() * 2.0 - 1.0);
                buf[i] = (float)(sig * 0.45);
            }
            return buf;
        }

        // 1. Bass-starved laptop mic on 6th string E2 (82.4069 Hz): 2nd harmonic is ~4.8x louder than fundamental + 50Hz mains hum + noise
        var weakE2 = MakeLaptopMicLowString(82.4069, fundAmp: 0.16, harm2Amp: 0.78, harm3Amp: 0.28, hum50Amp: 0.22, noiseAmp: 0.04);
        var e2 = Xianpu.Desktop.Services.PitchDetector.Detect(weakE2, sr, 440.0, std);
        Assert.NotNull(e2);
        Assert.Equal(40, e2!.NearestMidi);
        Assert.Equal(0, e2.MatchedTuningStringIndex);
        Assert.True(Math.Abs(e2.TargetStringCentsError!.Value) < 3.0, $"Weak-fundamental E2 error too high: {e2.TargetStringCentsError:F2}¢ (freq={e2.FrequencyHz:F2}Hz)");

        // 2. Bass-starved laptop mic on 5th string A2 (110.0 Hz)
        var weakA2 = MakeLaptopMicLowString(110.0, fundAmp: 0.18, harm2Amp: 0.80, harm3Amp: 0.25, hum50Amp: 0.18, noiseAmp: 0.04);
        var a2 = Xianpu.Desktop.Services.PitchDetector.Detect(weakA2, sr, 440.0, std);
        Assert.NotNull(a2);
        Assert.Equal(45, a2!.NearestMidi);
        Assert.Equal(1, a2.MatchedTuningStringIndex);
        Assert.True(Math.Abs(a2.TargetStringCentsError!.Value) < 3.0, $"Weak-fundamental A2 error too high: {a2.TargetStringCentsError:F2}¢ (freq={a2.FrequencyHz:F2}Hz)");

        // 3. Genuine E3 (164.8138 Hz) must NOT falsely drop an octave down to E2!
        var genuineE3 = MakeLaptopMicLowString(164.8138, fundAmp: 0.55, harm2Amp: 0.25, harm3Amp: 0.12, hum50Amp: 0.05, noiseAmp: 0.02);
        var e3 = Xianpu.Desktop.Services.PitchDetector.Detect(genuineE3, sr, 440.0, tuning: null);
        Assert.NotNull(e3);
        Assert.Equal(52, e3!.NearestMidi);
        Assert.True(Math.Abs(e3.CentsError) < 3.0, $"Genuine E3 must not octave-drop, got {e3.FrequencyHz:F2}Hz");

        // 4. Locked-string mode narrows search around target string cleanly
        var lockedE2 = Xianpu.Desktop.Services.PitchDetector.Detect(weakE2, sr, 440.0, std, lockedTuningStringIndex: 0);
        Assert.NotNull(lockedE2);
        Assert.Equal(0, lockedE2!.MatchedTuningStringIndex);
        Assert.True(Math.Abs(lockedE2.TargetStringCentsError!.Value) < 3.0);
    }

    [Fact]
    public void IndependentAudioVolumes_ScalePcmProportionallyWithoutCrosstalk()
    {
        // 1. Metronome bar loop scales proportionally with volume (independent of GuitarAudioService.Volume)
        var fullLoop = MetronomeService.BuildBarLoopWav(bpm: 80, beatsPerBar: 4, volume: 1.0);
        var quarterLoop = MetronomeService.BuildBarLoopWav(bpm: 80, beatsPerBar: 4, volume: 0.25);
        var mutedLoop = MetronomeService.BuildBarLoopWav(bpm: 80, beatsPerBar: 4, volume: 0.0);

        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(fullLoop, out var fullPcm));
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(quarterLoop, out var quarterPcm));
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(mutedLoop, out var mutedPcm));
        Assert.Equal(fullPcm.Length, mutedPcm.Length); // Muted loop preserves exact length for visual beat clock

        static int MeasurePeak(byte[] pcm)
        {
            var peak = 0;
            for (var i = 0; i < Math.Min(pcm.Length, 44100 / 10 * 4); i += 2)
                peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(pcm, i)));
            return peak;
        }

        var fullPeak = MeasurePeak(fullPcm);
        var quarterPeak = MeasurePeak(quarterPcm);
        var mutedPeak = MeasurePeak(mutedPcm);
        Assert.True(fullPeak > 15000);
        Assert.InRange(quarterPeak / (double)fullPeak, 0.22, 0.28);
        Assert.Equal(0, mutedPeak);

        // 2. WinWaveOutPlayer software PCM16 gain scaling works independently per stream
        var scaledPcm = (byte[])fullPcm.Clone();
        Xianpu.Desktop.Services.WinWaveOutPlayer.ApplyPcm16GainInPlace(scaledPcm, 0.5);
        var halfPeak = MeasurePeak(scaledPcm);
        Assert.InRange(halfPeak / (double)fullPeak, 0.47, 0.53);

        Xianpu.Desktop.Services.WinWaveOutPlayer.ApplyPcm16GainInPlace(scaledPcm, 0.0);
        Assert.Equal(0, MeasurePeak(scaledPcm));
    }

    [Fact]
    public void ScaleDrillAudioEngine_RendersSampleExactLoopCountInAndIndependentDemoMetronomeMix()
    {
        var std = MusicTheoryCatalog.GetTuning("standard");
        var chromatic = MusicTheoryCatalog.GetScale("chromatic");
        var drill = ScaleDrillCatalog.Generate(
            tonicPitch: 0,
            scale: chromatic,
            tuning: std,
            capo: 0,
            activeCagedFilter: "ALL",
            posMode: DrillPositionMode.FixedWindow5To8,
            pattern: DrillPatternKind.Spider1234,
            subdivision: DrillSubdivision.Sixteenth,
            accentMode: DrillAccentMode.BeatDownbeat,
            fixedWindowStartFret: 5);

        Assert.Equal(48, drill.Events.Count); // 6 strings up + 6 strings down = 48 sixteenth notes = 3 bars
        var tracks = GuitarAudioService.RenderDrillGuitarTracks(drill.Events, bpm: 76, notesPerBeat: drill.NotesPerBeat, GuitarToneKind.Acoustic);
        Assert.Equal(48 * tracks.StepSamples, tracks.TotalSamples);

        // 1. 4-beat count-in matches drill beat sample grid with 0-sample drift
        var countInWav = GuitarAudioService.BuildDrillCountInWav(tracks.StepSamples, tracks.NotesPerBeat, metronomeVolume: 0.9, beats: 4);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(countInWav, out var countInPcm));
        Assert.Equal(4 * tracks.NotesPerBeat * tracks.StepSamples * 4, countInPcm.Length);

        // 2. Click-only mix has uniform sample-exact clicks on ALL 12 beats (including turnaround Beat 3 of Bar 2)
        var clickOnlyFull = GuitarAudioService.MixDrillLoopWav(tracks, playGuitarDemo: false, guitarVolume: 0.8, metronomeMode: 1, metronomeVolume: 1.0);
        var clickOnlySoft = GuitarAudioService.MixDrillLoopWav(tracks, playGuitarDemo: false, guitarVolume: 0.8, metronomeMode: 1, metronomeVolume: 0.3);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(clickOnlyFull, out var clickFullPcm));
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(clickOnlySoft, out var clickSoftPcm));
        Assert.Equal(tracks.TotalSamples * 4, clickFullPcm.Length);

        var beatSamples = tracks.StepSamples * tracks.NotesPerBeat;
        var beatPeaks = new int[12];
        for (var b = 0; b < 12; b++)
        {
            var startByte = b * beatSamples * 4;
            var peak = 0;
            for (var i = startByte; i < startByte + 44100 / 25 * 4; i += 2)
                peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(clickFullPcm, i)));
            beatPeaks[b] = peak;
            Assert.True(peak > 14000, $"Beat {b + 1} click should be crisp and steady, got {peak}");
        }
        // Normal beats (e.g., Bar 1 Beat 2 vs Bar 2 Beat 3 turnaround) must have identical peak (zero normalization pumping!)
        Assert.InRange(Math.Abs(beatPeaks[1] - beatPeaks[6]), 0, 2);

        // Metronome volume scales click peak proportionally without affecting guitar-only mix
        var softBeat1Peak = 0;
        for (var i = 0; i < 44100 / 25 * 4; i += 2)
            softBeat1Peak = Math.Max(softBeat1Peak, Math.Abs((int)BitConverter.ToInt16(clickSoftPcm, i)));
        Assert.InRange(softBeat1Peak / (double)beatPeaks[0], 0.27, 0.33);

        // 3. Demo-only mix is completely unaffected by metronomeVolume
        var demoOnlyA = GuitarAudioService.MixDrillLoopWav(tracks, playGuitarDemo: true, guitarVolume: 0.75, metronomeMode: 0, metronomeVolume: 1.0);
        var demoOnlyB = GuitarAudioService.MixDrillLoopWav(tracks, playGuitarDemo: true, guitarVolume: 0.75, metronomeMode: 0, metronomeVolume: 0.0);
        Assert.Equal(demoOnlyA, demoOnlyB);

        // 4. Mid-cycle live remix remainder matches exact remaining sample count
        var midOffset = tracks.TotalSamples / 2;
        var remWav = GuitarAudioService.MixDrillLoopWav(tracks, playGuitarDemo: true, guitarVolume: 0.75, metronomeMode: 1, metronomeVolume: 0.8, startSampleOffset: midOffset);
        Assert.True(Xianpu.Desktop.Services.WinWaveOutPlayer.TryExtractStereoPcm16(remWav, out var remPcm));
        Assert.Equal((tracks.TotalSamples - midOffset) * 4, remPcm.Length);
    }

    [Fact]
    public void TrayService_BuildsDynamicStatusTooltipWithinWinFormsLimit()
    {
        var idle = TrayService.BuildTooltipText(new TrayMenuState(
            MetronomeRunning: false,
            MetronomeBpm: 80,
            ActiveTone: GuitarToneKind.Acoustic,
            AutoMetronomeOnTabPreview: false,
            MinimizeToTrayOnClose: false,
            IsAudioMuted: false));
        Assert.Equal("弦笺 · StringNote", idle);
        Assert.True(idle.Length <= 63);

        var running = TrayService.BuildTooltipText(new TrayMenuState(
            MetronomeRunning: true,
            MetronomeBpm: 92,
            ActiveTone: GuitarToneKind.ElectricClean,
            AutoMetronomeOnTabPreview: true,
            MinimizeToTrayOnClose: true,
            IsAudioMuted: false));
        Assert.Contains("92 BPM", running);
        Assert.True(running.Length <= 63);

        var muted = TrayService.BuildTooltipText(new TrayMenuState(
            MetronomeRunning: true,
            MetronomeBpm: 92,
            ActiveTone: GuitarToneKind.Acoustic,
            AutoMetronomeOnTabPreview: false,
            MinimizeToTrayOnClose: false,
            IsAudioMuted: true));
        Assert.Contains("已静音", muted);
        Assert.True(muted.Length <= 63);
    }

    [Fact]
    public void TrayService_RegistersUpdatesAndDisposesCleanlyOnStaThread()
    {
        Exception? threadEx = null;
        bool registeredBeforeDispose = false;
        bool registeredAfterDispose = true;

        var thread = new Thread(() =>
        {
            try
            {
                var callbacks = new TrayMenuCallbacks(
                    OnShowRequested: () => { },
                    OnOpenTunerRequested: () => { },
                    OnToggleMetronomeRequested: () => { },
                    OnSetMetronomeBpmRequested: _ => { },
                    OnSwitchWorkspaceRequested: _ => { },
                    OnSelectToneRequested: _ => { },
                    OnToggleAutoMetronomeOnTabPreview: _ => { },
                    OnToggleMinimizeToTrayOnClose: _ => { },
                    OnToggleMuteAllRequested: () => { },
                    OnOpenSettingsRequested: () => { },
                    OnOpenDataDirRequested: () => { },
                    OnCheckUpdateRequested: () => { },
                    OnExitRequested: () => { });

                var owner = new System.Windows.Window
                {
                    Width = 100,
                    Height = 100,
                    ShowInTaskbar = false,
                    WindowStyle = System.Windows.WindowStyle.None,
                    Opacity = 0
                };
                var initial = new TrayMenuState(false, 80, GuitarToneKind.Acoustic, false, false, false);
                using (var tray = new TrayService(owner, callbacks, initial))
                {
                    // Constructed before SourceInitialized (just like MainWindow ctor) without throwing!
                    Assert.False(tray.IsRegistered);
                    owner.Show();
                    registeredBeforeDispose = tray.IsRegistered;
                    tray.UpdateState(new TrayMenuState(true, 96, GuitarToneKind.ElectricOverdrive, true, true, false));
                    tray.UpdateState(new TrayMenuState(false, 80, GuitarToneKind.ClassicalNylon, false, false, true));
                    tray.ShowMinimizedTipOnce();
                    tray.Dispose();
                    registeredAfterDispose = tray.IsRegistered;
                }
                owner.Close();
            }
            catch (Exception ex)
            {
                threadEx = ex;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();

        Assert.Null(threadEx);
        Assert.True(registeredBeforeDispose);
        Assert.False(registeredAfterDispose);
    }

    [Fact]
    public void BackingSyncTimeline_AndSyncOffsetSecPersistence_WorkCleanly()
    {
        // 1. Lightweight playhead timeline matches exact BPM math without SoundFont synthesis
        var sec = new TabSection
        {
            Title = "Solo",
            TimeSignature = "4/4",
            ColumnsPerBar = 8,
            Bars =
            [
                new TabBar
                {
                    ColumnCount = 8,
                    Notes =
                    [
                        new TabNote { StringIndex = 1, Column = 0, Fret = "11" },
                        new TabNote { StringIndex = 1, Column = 4, Fret = "13" }
                    ]
                }
            ]
        };
        var steps = TabPainter.BuildPlaybackSteps(sec, MusicTheoryCatalog.Tunings[0], capo: 0);
        var (timeline, totalMs, beatsPerBar, beatDen) = GuitarAudioService.BuildTabPlayheadTimeline(sec, steps, bpm: 75);
        Assert.Equal(4, beatsPerBar);
        Assert.Equal(4, beatDen);
        Assert.Equal(3200, totalMs); // 1 bar of 4/4 at 75 BPM = 4 * 800ms = 3200ms
        Assert.NotEmpty(timeline);
        Assert.Equal(0, timeline[0].OffsetMs);

        // 2. SyncOffsetSec round-trips cleanly through SQLite audio_deck_tracks
        var tmpDir = Path.Combine(Path.GetTempPath(), "XianpuSyncOffsetTest_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tmpDir);
        try
        {
            var store = new LibraryStore(tmpDir);
            var dummyWav = MetronomeService.BuildWoodblockWav(920, 120, 0.5);
            var srcWavPath = Path.Combine(tmpDir, "backing.wav");
            File.WriteAllBytes(srcWavPath, dummyWav);
            var (asset, _, _) = store.MediaAssets.ImportAudioFile(srcWavPath);

            var rec = new AudioDeckTrackRecord(
                Id: "trk-sync-1",
                AssetId: asset.Id,
                SongId: "song-solo-1",
                Title: "Solo 伴奏",
                LoopASec: 0.0,
                LoopBSec: 32.0,
                SpeedRatio: 0.70,
                DetectedKey: "F#",
                UserKey: "F#",
                IsMinor: false,
                LastPlayedAt: DateTime.Now,
                RelativePath: asset.RelativePath,
                SizeBytes: asset.SizeBytes,
                SyncOffsetSec: 1.45,
                BaseBpm: 75);
            Xianpu.Desktop.Services.SqliteLibraryRepository.UpsertAudioDeckTrack(store.LibraryPath, rec);

            var loaded = Xianpu.Desktop.Services.SqliteLibraryRepository.ListAudioDeckTracks(store.LibraryPath);
            var match = Assert.Single(loaded, t => t.Id == "trk-sync-1");
            Assert.Equal(1.45, match.SyncOffsetSec, precision: 2);
            Assert.Equal(0.70, match.SpeedRatio, precision: 2);
            Assert.Equal(75, match.BaseBpm);

            // 3. Bidirectional BPM <-> continuous SpeedRatio coupling math
            var (spd55, eff55) = MainWindow.ComputeCoupledBackingSpeed(baseBpm: 75, targetBpm: 55);
            Assert.InRange(spd55, 0.73, 0.74);
            Assert.Equal(55, eff55);

            var (spdFloor, effFloor) = MainWindow.ComputeCoupledBackingSpeed(baseBpm: 75, targetBpm: 30);
            Assert.Equal(0.50, spdFloor, precision: 2);
            Assert.Equal(38, effFloor);

            var (spdFull, effFull) = MainWindow.ComputeCoupledBackingSpeed(baseBpm: 75, targetBpm: 75);
            Assert.Equal(1.00, spdFull, precision: 2);
            Assert.Equal(75, effFull);
        }
        finally
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            try { Directory.Delete(tmpDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void SoundTouchSampleProvider_StreamsHalfSpeedAndPitchShiftAccurately()
    {
        const int sr = 44100;
        const int srcFrames = sr * 2; // 2.0s stereo
        const double freqHz = 440.0;
        var interleaved = new float[srcFrames * 2];
        for (var i = 0; i < srcFrames; i++)
        {
            var s = (float)(0.65 * Math.Sin(2.0 * Math.PI * freqHz * i / sr));
            interleaved[i * 2] = s;
            interleaved[i * 2 + 1] = s;
        }

        // 1. 0.50x tempo doubles output frames while preserving 440 Hz pitch
        var src1 = new MemoryFloatSampleProvider(interleaved, sr, 2);
        var st1 = new Xianpu.Desktop.Services.SoundTouchSampleProvider(src1) { Tempo = 0.50 };
        var out1 = DrainSamples(st1);
        var outFrames1 = out1.Length / 2;
        Assert.InRange(outFrames1, (int)(srcFrames * 1.92), (int)(srcFrames * 2.08));

        var monoSlice1 = new float[8192];
        var mid1 = outFrames1 / 2 - 4096;
        for (var i = 0; i < monoSlice1.Length; i++)
            monoSlice1[i] = out1[(mid1 + i) * 2];
        var p1 = Xianpu.Desktop.Services.PitchDetector.Detect(monoSlice1, sr);
        Assert.NotNull(p1);
        Assert.InRange(Math.Abs(1200.0 * Math.Log2(p1!.FrequencyHz / freqHz)), 0.0, 15.0);

        // 2. +2 semitones pitch shift at 1.00x tempo shifts A4 (440 Hz) to B4 (493.88 Hz)
        var src2 = new MemoryFloatSampleProvider(interleaved, sr, 2);
        var st2 = new Xianpu.Desktop.Services.SoundTouchSampleProvider(src2) { Tempo = 1.0, PitchSemiTones = 2.0 };
        var out2 = DrainSamples(st2);
        var outFrames2 = out2.Length / 2;
        var monoSlice2 = new float[8192];
        var mid2 = outFrames2 / 2 - 4096;
        for (var i = 0; i < monoSlice2.Length; i++)
            monoSlice2[i] = out2[(mid2 + i) * 2];
        var p2 = Xianpu.Desktop.Services.PitchDetector.Detect(monoSlice2, sr);
        Assert.NotNull(p2);
        Assert.InRange(Math.Abs(1200.0 * Math.Log2(p2!.FrequencyHz / 493.883)), 0.0, 20.0);
    }

    private static float[] DrainSamples(NAudio.Wave.ISampleProvider provider)
    {
        var result = new List<float>(44100 * 8);
        var chunk = new float[4096];
        while (true)
        {
            var n = provider.Read(chunk.AsSpan());
            if (n <= 0) break;
            for (var i = 0; i < n; i++)
                result.Add(chunk[i]);
        }
        return [.. result];
    }

    private sealed class MemoryFloatSampleProvider(float[] data, int sampleRate, int channels) : NAudio.Wave.ISampleProvider
    {
        private int _pos;
        public NAudio.Wave.WaveFormat WaveFormat { get; } = NAudio.Wave.WaveFormat.CreateIeeeFloatWaveFormat(sampleRate, channels);

        public int Read(Span<float> buffer)
        {
            var avail = Math.Min(buffer.Length, data.Length - _pos);
            if (avail <= 0) return 0;
            data.AsSpan(_pos, avail).CopyTo(buffer);
            _pos += avail;
            return avail;
        }
    }
}
