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
                                Chords =
                                [
                                    new ChordPlacement { Position = 0, Name = "G" },
                                    new ChordPlacement { Position = 6, Name = "Em7" }
                                ]
                            }
                        ]
                    }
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

            // Safety archive of original library.json must exist in backups/
            Assert.True(Directory.Exists(store.BackupsDirectory));
            var preMigrateBackups = Directory.GetFiles(store.BackupsDirectory, "library-pre-sqlite-*.json");
            Assert.NotEmpty(preMigrateBackups);

            // Second load reads directly from SQLite (no re-migration)
            var reloaded = store.Load();
            Assert.False(store.MigratedFromLegacyJsonOnLastLoad);
            Assert.Single(reloaded.Songs);
            Assert.Equal("Em7", reloaded.Songs[0].Lines[0].Chords[1].Name);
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
}
