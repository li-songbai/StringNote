using System.IO;
using System.Text.Json;
using Xianpu.Desktop;
using Xianpu.Desktop.Services;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class SqliteStorageTests
{
    private static string CreateIsolatedDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), "StringNoteSqliteTests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void LegacyJsonLibrary_AutoMigratesToSqlite_WithPreMigrationBackupAndFullFidelity()
    {
        var tempDir = CreateIsolatedDir();
        try
        {
            var store = new LibraryStore(tempDir);

            // Write a realistic legacy library.json before stringnote.db exists
            var legacy = new LibraryData
            {
                Categories = ["民谣", "指弹"],
                Songs =
                [
                    new SongModel
                    {
                        Title = "南山南",
                        Artist = "马頔",
                        OriginalKey = "G",
                        SelectedKey = "G",
                        Capo = "2 品",
                        Bpm = 76,
                        Category = "民谣",
                        Favorite = true,
                        Lines =
                        [
                            new LyricLine
                            {
                                Text = "你在南方的艳阳里大雪纷飞",
                                AltLyrics = ["我在北方的寒夜里四季如春"],
                                PartTitle = "主歌",
                                Chords =
                                [
                                    new ChordPlacement { Position = 0, Name = "G" },
                                    new ChordPlacement { Position = 6, Name = "Em7" }
                                ]
                            }
                        ],
                        TabSections =
                        [
                            new TabSection
                            {
                                Kind = TabSectionKind.Intro,
                                Title = "前奏",
                                Bars = [new TabBar { Notes = [new TabNote { Column = 0, StringIndex = 5, Fret = "3" }] }]
                            }
                        ]
                    }
                ],
                CustomChordsByKey = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase)
                {
                    ["G"] = ["Gadd9"]
                },
                CustomChordShapes =
                [
                    new CustomChordDefinition { Name = "Gadd9", BaseFret = 1, Frets = [3, 0, 0, 2, 0, 3], Fingers = [2, 0, 0, 1, 0, 3], Label = "自定义" }
                ],
                TheoryNotes =
                [
                    new TheoryNoteItem { Title = "CAGED 笔记", Tag = "CAGED", Content = "重点把位", TonicPitch = 7, ScaleId = "major", ShowCaged = true }
                ],
                EarTotalCorrect = 18,
                EarTotalAttempts = 20,
                EarBestStreak = 9,
                EarStatsByMode = new Dictionary<string, EarModeStat>(StringComparer.OrdinalIgnoreCase)
                {
                    ["KeyFinder"] = new EarModeStat { Correct = 8, Attempts = 9 },
                    ["ChordQualityQuiz"] = new EarModeStat { Correct = 10, Attempts = 11 }
                },
                DrillBestBpms = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase) { ["spider-1234"] = 128 },
                DrillBpmHistory = new Dictionary<string, List<DrillBpmHistoryEntry>>(StringComparer.OrdinalIgnoreCase)
                {
                    ["spider-1234"] = [new DrillBpmHistoryEntry { RecordedAt = new DateTime(2026, 5, 1, 20, 0, 0), Bpm = 110 }, new DrillBpmHistoryEntry { RecordedAt = new DateTime(2026, 5, 8, 20, 0, 0), Bpm = 128 }]
                },
                WorkoutLogs =
                [
                    new WorkoutLogEntry { DateKey = "2026-05-08", Minutes = 15, CompletedDrills = 4 }
                ],
                CompletedTheoryLessons = ["L01", "L02"]
            };
            File.WriteAllText(store.LegacyJsonLibraryPath, JsonSerializer.Serialize(legacy));

            var loaded = store.Load();
            Assert.True(store.MigratedFromLegacyJsonOnLastLoad);
            Assert.True(File.Exists(store.LibraryPath));
            Assert.True(SqliteLibraryRepository.IsSqliteFile(store.LibraryPath));
            Assert.Single(loaded.Songs);
            Assert.Equal("南山南", loaded.Songs[0].Title);
            Assert.Equal(18, loaded.EarTotalCorrect);
            Assert.Equal(8, loaded.EarStatsByMode["KeyFinder"].Correct);
            Assert.Equal(128, loaded.DrillBestBpms["spider-1234"]);

            // Safety archive of original library.json must exist in backups/ and original library.json stays intact
            Assert.True(File.Exists(store.LegacyJsonLibraryPath));
            Assert.True(Directory.Exists(store.BackupsDirectory));
            var preMigrateBackups = Directory.GetFiles(store.BackupsDirectory, "library-pre-sqlite-*.json");
            Assert.NotEmpty(preMigrateBackups);

            // Second load reads directly from SQLite and preserves 100% of historical fields
            var reloaded = store.Load();
            Assert.False(store.MigratedFromLegacyJsonOnLastLoad);
            Assert.Single(reloaded.Songs);
            Assert.Equal("Em7", reloaded.Songs[0].Lines[0].Chords[1].Name);
            Assert.Single(reloaded.Songs[0].Lines[0].AltLyrics);
            Assert.Equal("我在北方的寒夜里四季如春", reloaded.Songs[0].Lines[0].AltLyrics[0]);
            Assert.Single(reloaded.Songs[0].TabSections);
            Assert.Equal("3", reloaded.Songs[0].TabSections[0].Bars[0].Notes[0].Fret);
            Assert.Contains("Gadd9", reloaded.CustomChordsByKey["G"]);
            Assert.Single(reloaded.CustomChordShapes);
            Assert.Single(reloaded.TheoryNotes);
            Assert.Equal("CAGED 笔记", reloaded.TheoryNotes[0].Title);
            Assert.Equal(2, reloaded.DrillBpmHistory["spider-1234"].Count);
            Assert.Equal(110, reloaded.DrillBpmHistory["spider-1234"][0].Bpm);
            Assert.Single(reloaded.WorkoutLogs);
            Assert.Equal(15, reloaded.WorkoutLogs[0].Minutes);
            Assert.Equal(["L01", "L02"], reloaded.CompletedTheoryLessons.OrderBy(x => x).ToArray());
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void IncrementalSongUpsertDelete_EarStatsAndFtsSearch_WorkCorrectly()
    {
        var tempDir = CreateIsolatedDir();
        try
        {
            var store = new LibraryStore(tempDir);

            var song1 = new SongModel
            {
                Title = "晴天",
                Artist = "周杰伦",
                SelectedKey = "G",
                Lines =
                [
                    new LyricLine
                    {
                        Text = "故事的小黄花从出生那年就飘着",
                        Chords = [new ChordPlacement { Position = 0, Name = "G" }, new ChordPlacement { Position = 4, Name = "Em7" }]
                    }
                ]
            };
            var song2 = new SongModel
            {
                Title = "蓝莲花",
                Artist = "许巍",
                SelectedKey = "C",
                Lines =
                [
                    new LyricLine
                    {
                        Text = "没有什么能够阻挡你对自由的向往",
                        Chords = [new ChordPlacement { Position = 0, Name = "C" }, new ChordPlacement { Position = 5, Name = "Am" }]
                    }
                ]
            };

            var lib = new LibraryData { Songs = [song1, song2] };
            store.Save(lib);

            // Incremental O(1) song update
            song1.Bpm = 136;
            song1.Lines[0].Text = "故事的小黄花修改版";
            store.SaveSong(song1, lib, sortOrder: 0);

            // Incremental O(1) ear stats update
            lib.EarTotalAttempts = 5;
            lib.EarTotalCorrect = 4;
            lib.EarStatsByMode["ScaleDegreeHunt"] = new EarModeStat { Correct = 4, Attempts = 5 };
            store.SaveEarStats(lib);

            // FTS5 / LIKE search across lyrics, title, and chord symbols
            var hitLyric = store.SearchSongIds("小黄花修改版");
            Assert.Contains(song1.Id, hitLyric);
            Assert.DoesNotContain(song2.Id, hitLyric);

            var hitChord = store.SearchSongIds("Em7");
            Assert.Contains(song1.Id, hitChord);

            // Delete single song
            store.DeleteSong(song2.Id);
            var reloaded = store.Load();
            Assert.Single(reloaded.Songs);
            Assert.Equal(136, reloaded.Songs[0].Bpm);
            Assert.Equal(4, reloaded.EarStatsByMode["ScaleDegreeHunt"].Correct);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void MediaAssetStore_DeduplicatesAudio_PersistsDeckTrackState_AndCleansOrphans()
    {
        var tempDir = CreateIsolatedDir();
        var externalDir = CreateIsolatedDir();
        try
        {
            var store = new LibraryStore(tempDir);
            store.Save(new LibraryData());

            var wavBytes = GuitarAudioService.SynthesizeMixedNotes([(48, 0, 500), (52, 0, 500), (55, 0, 500)]);
            var srcA = Path.Combine(externalDir, "晴天_原曲.wav");
            var srcB = Path.Combine(externalDir, "晴天_副本.wav");
            File.WriteAllBytes(srcA, wavBytes);
            File.WriteAllBytes(srcB, wavBytes);

            // Import first copy
            var track1 = store.MediaAssets.ImportAndRegisterAudioDeckTrack(srcA);
            var managedPath = store.MediaAssets.ResolveAssetPath(track1.RelativePath);
            Assert.True(File.Exists(managedPath));

            // Import identical second file -> SHA-256 deduplicates into same managed asset
            var (asset2, abs2, wasDedup) = store.MediaAssets.ImportAudioFile(srcB);
            Assert.True(wasDedup);
            Assert.Equal(track1.AssetId, asset2.Id);
            Assert.Equal(managedPath, abs2);

            // Persist A-B loop, speed, and detected key
            var updatedTrack = track1 with
            {
                LoopASec = 42.5,
                LoopBSec = 58.0,
                SpeedRatio = 0.85,
                DetectedKey = "C 大调",
                UserKey = "C 大调"
            };
            store.MediaAssets.SaveDeckTrack(updatedTrack);

            // Full library save must NOT wipe media_assets or audio_deck_tracks
            store.Save(new LibraryData { Songs = [new SongModel { Title = "共存校验曲" }] });
            var tracks = store.MediaAssets.ListDeckTracks();
            Assert.Single(tracks);
            Assert.Equal(42.5, tracks[0].LoopASec);
            Assert.Equal(58.0, tracks[0].LoopBSec);
            Assert.Equal(0.85, tracks[0].SpeedRatio);
            Assert.Equal("C 大调", tracks[0].UserKey);

            // Deleting track turns its audio file into an orphan; cleanup reclaims space
            store.MediaAssets.DeleteDeckTrack(track1.Id);
            var summaryBefore = store.MediaAssets.GetStorageSummary();
            Assert.Equal(1, summaryBefore.OrphanCount);
            Assert.True(summaryBefore.OrphanBytes > 0);

            var (removed, freed) = store.MediaAssets.CleanupOrphanedAssets();
            Assert.Equal(1, removed);
            Assert.Equal(wavBytes.Length, freed);
            Assert.False(File.Exists(managedPath));

            var summaryAfter = store.MediaAssets.GetStorageSummary();
            Assert.Equal(0, summaryAfter.AssetCount);
            Assert.Equal(0, summaryAfter.OrphanCount);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
            try { if (Directory.Exists(externalDir)) Directory.Delete(externalDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void SqliteOnlineSnapshotBackup_ExportsAndRestoresCleanly()
    {
        var tempDir = CreateIsolatedDir();
        try
        {
            var store = new LibraryStore(tempDir);
            store.Save(new LibraryData { Songs = [new SongModel { Title = "快照测试曲", SelectedKey = "D" }] });

            var exportDb = Path.Combine(tempDir, "exported-snapshot.db");
            store.ExportSqliteSnapshot(exportDb);
            Assert.True(File.Exists(exportDb));
            Assert.Equal(1, LibraryStore.PeekLibrarySongCount(exportDb));

            var restored = LibraryStore.LoadLibraryBackup(exportDb);
            Assert.Single(restored.Songs);
            Assert.Equal("快照测试曲", restored.Songs[0].Title);
            Assert.Equal("D", restored.Songs[0].SelectedKey);

            var (dirFile, dirCount) = LibraryStore.PeekDirectoryLibrary(tempDir);
            Assert.Equal(store.LibraryPath, dirFile);
            Assert.Equal(1, dirCount);
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void MediaAssetStore_CopyAssetsAndTracksFrom_MigratesFilesAndLoopBookmarks()
    {
        var dirA = CreateIsolatedDir();
        var dirB = CreateIsolatedDir();
        var externalDir = CreateIsolatedDir();
        try
        {
            var storeA = new LibraryStore(dirA);
            storeA.Save(new LibraryData());

            var wavBytes = GuitarAudioService.SynthesizeMixedNotes([(52, 0, 400), (55, 0, 400)]);
            var srcWav = Path.Combine(externalDir, "迁移测试曲.wav");
            File.WriteAllBytes(srcWav, wavBytes);

            var trackA = storeA.MediaAssets.ImportAndRegisterAudioDeckTrack(srcWav);
            storeA.MediaAssets.SaveDeckTrack(trackA with { LoopASec = 12.0, LoopBSec = 28.5, UserKey = "G 大调" });

            var storeB = new LibraryStore(dirB);
            storeB.Save(new LibraryData());
            var copied = storeB.MediaAssets.CopyAssetsAndTracksFrom(storeA.DataDirectory, storeA.LibraryPath);

            Assert.Equal(1, copied);
            var tracksB = storeB.MediaAssets.ListDeckTracks();
            Assert.Single(tracksB);
            Assert.Equal(12.0, tracksB[0].LoopASec);
            Assert.Equal(28.5, tracksB[0].LoopBSec);
            Assert.Equal("G 大调", tracksB[0].UserKey);
            Assert.True(File.Exists(storeB.MediaAssets.ResolveAssetPath(tracksB[0].RelativePath)));
        }
        finally
        {
            try { if (Directory.Exists(dirA)) Directory.Delete(dirA, recursive: true); } catch { }
            try { if (Directory.Exists(dirB)) Directory.Delete(dirB, recursive: true); } catch { }
            try { if (Directory.Exists(externalDir)) Directory.Delete(externalDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void SqliteRepository_RejectsSelfOverwriteBackup_AndMediaStoreBlocksPathTraversal()
    {
        var dir = CreateIsolatedDir();
        try
        {
            var store = new LibraryStore(dir);
            var lib = new LibraryData { Songs = [new SongModel { Title = "防删库测试曲" }] };
            store.Save(lib);

            // Exporting online backup onto the live DB path must be rejected and leave DB intact
            Assert.Throws<InvalidOperationException>(() =>
                SqliteLibraryRepository.CreateOnlineBackup(store.LibraryPath, store.LibraryPath));
            Assert.Equal(1, LibraryStore.PeekLibrarySongCount(store.LibraryPath));

            // Read-only backup inspection must not modify backup file timestamp
            var backupPath = Path.Combine(dir, "snapshot.db");
            SqliteLibraryRepository.CreateOnlineBackup(store.LibraryPath, backupPath);
            var stampBefore = File.GetLastWriteTimeUtc(backupPath);
            var loaded = LibraryStore.LoadLibraryBackup(backupPath);
            Assert.Single(loaded.Songs);
            Assert.Equal(stampBefore, File.GetLastWriteTimeUtc(backupPath));

            // MediaAssetStore must block rooted & traversal paths outside assets/
            Assert.Equal("", store.MediaAssets.ResolveAssetPath(@"..\stringnote.db"));
            Assert.Equal("", store.MediaAssets.ResolveAssetPath(store.LibraryPath));
            Assert.Equal("", store.MediaAssets.ResolveAssetPath(""));
        }
        finally
        {
            try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void SqliteBackupRestore_RestoresAudioBindings_ArchivesLegacyJson_AndToleratesFutureEnums()
    {
        var dir = CreateIsolatedDir();
        var dstDir = CreateIsolatedDir();
        try
        {
            // 1. Legacy library.json migrates once; deleting stringnote.db later must NOT re-migrate ancient library.json
            var legacyJsonPath = Path.Combine(dir, "library.json");
            var legacyJson = """{"Categories":["弹唱"],"Songs":[{"Id":"leg-1","Title":"旧版迁移曲"}]}""";
            File.WriteAllText(legacyJsonPath, legacyJson);
            var store = new LibraryStore(dir);
            var migrated = store.Load();
            Assert.Single(migrated.Songs);
            Assert.True(store.MigratedFromLegacyJsonOnLastLoad);

            // Simulate stringnote.db being quarantined while obsolete library.json still sits on disk
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            File.Delete(store.LibraryPath);
            var afterQuarantine = store.Load();
            Assert.False(store.MigratedFromLegacyJsonOnLastLoad);
            Assert.Empty(afterQuarantine.Songs);
            store.Save(migrated);

            // 2. Create a backup DB containing a song + bound backing track
            var song = new SongModel { Id = "solo-1", Title = "电吉他伴奏曲", Bpm = 75, Category = LibraryData.CategoryElectricSolo };
            store.SaveSong(song);
            var wavPath = Path.Combine(dir, "clip.wav");
            File.WriteAllBytes(wavPath, MetronomeService.BuildWoodblockWav(880, 180, 0.5));
            var (asset, _, _) = store.MediaAssets.ImportAudioFile(wavPath);
            var track = new AudioDeckTrackRecord(
                "trk-1", asset.Id, song.Id, "伴奏", 2.0, 20.0, 1.0, "F#", "F#", false, DateTime.Now,
                asset.RelativePath, asset.SizeBytes, SyncOffsetSec: 0.75, BaseBpm: 75);
            SqliteLibraryRepository.UpsertAudioDeckTrack(store.LibraryPath, track);

            var backupPath = Path.Combine(dir, "full-backup.db");
            SqliteLibraryRepository.CreateOnlineBackup(store.LibraryPath, backupPath);

            // 3. Restoring that backup into a clean target store restores BOTH songs AND audio_deck_tracks
            var dstStore = new LibraryStore(dstDir);
            var preloaded = LibraryStore.LoadLibraryBackup(backupPath);
            var (restoredLib, restoredTracks) = dstStore.RestoreFromBackupFile(backupPath, preloaded);
            Assert.Equal(2, restoredLib.Songs.Count);
            Assert.Equal(1, restoredTracks);
            var loadedTracks = SqliteLibraryRepository.ListAudioDeckTracks(dstStore.LibraryPath);
            var restoredTrack = Assert.Single(loadedTracks);
            Assert.Equal(song.Id, restoredTrack.SongId);
            Assert.Equal(75, restoredTrack.BaseBpm);
            Assert.Equal(0.75, restoredTrack.SyncOffsetSec, precision: 2);

            // 4. Unknown future enum strings in content_json deserialize leniently instead of quarantining DB
            using (var conn = SqliteLibraryRepository.OpenConnection(dstStore.LibraryPath, readOnly: false))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = """
                    UPDATE songs SET content_json = '{"Lines":[],"TabSections":[{"Title":"Solo","TimeSignature":"4/4","Bars":[{"ColumnCount":8,"ColumnMetas":[{"Column":0,"Duration":"FutureTwoFiftySixth","Dotted":true}],"Notes":[]}]}]}'
                    WHERE id = 'solo-1';
                    """;
                cmd.ExecuteNonQuery();
            }

            var forwardCompat = dstStore.Load();
            var solo = Assert.Single(forwardCompat.Songs, s => s.Id == "solo-1");
            Assert.Equal(TabDuration.Auto, solo.TabSections[0].Bars[0].ColumnMetas[0].Duration);
            Assert.True(solo.TabSections[0].Bars[0].ColumnMetas[0].Dotted);
        }
        finally
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); } catch { }
            try { if (Directory.Exists(dstDir)) Directory.Delete(dstDir, recursive: true); } catch { }
        }
    }
}
