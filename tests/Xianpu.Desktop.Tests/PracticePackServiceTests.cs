using System.IO;
using System.IO.Compression;
using System.Text;
using Microsoft.Data.Sqlite;
using Xunit;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop.Tests;

public sealed class PracticePackServiceTests
{
    [Fact]
    public void ExportAndImportRoundTrip_RemapsIdsDeduplicatesAudioAndPreservesSyncRecipe()
    {
        var srcDir = Path.Combine(Path.GetTempPath(), "XianpuPackSrc_" + Guid.NewGuid().ToString("N"));
        var dstDir = Path.Combine(Path.GetTempPath(), "XianpuPackDst_" + Guid.NewGuid().ToString("N"));
        var packPath = Path.Combine(srcDir, "solo-pack.xianpu.zip");
        Directory.CreateDirectory(srcDir);
        Directory.CreateDirectory(dstDir);

        try
        {
            // 1. Author a song + bound backing track in source library
            var srcStore = new LibraryStore(srcDir);
            var song = new SongModel
            {
                Id = "orig-song-001",
                Title = "还是会寂寞 Solo",
                Artist = "陈绮贞",
                OriginalKey = "F#",
                SelectedKey = "F#",
                Bpm = 38, // User was practicing at 0.50x!
                Category = LibraryData.CategoryElectricSolo,
                TabSections =
                [
                    new TabSection
                    {
                        Title = "Solo (1-9小节)",
                        TimeSignature = "4/4",
                        Bars =
                        [
                            new TabBar
                            {
                                ColumnCount = 8,
                                Notes = [new TabNote { Column = 0, StringIndex = 1, Fret = "11" }]
                            }
                        ]
                    }
                ]
            };
            srcStore.SaveSong(song);

            var wavBytes = MetronomeService.BuildWoodblockWav(880, 180, 0.6);
            var rawAudioPath = Path.Combine(srcDir, "backing.wav");
            File.WriteAllBytes(rawAudioPath, wavBytes);
            var (srcAsset, managedPath, _) = srcStore.MediaAssets.ImportAudioFile(rawAudioPath);

            var srcTrack = new AudioDeckTrackRecord(
                Id: "orig-track-001",
                AssetId: srcAsset.Id,
                SongId: song.Id,
                Title: "还是会寂寞 伴奏",
                LoopASec: 4.5,
                LoopBSec: 28.0,
                SpeedRatio: 0.50,
                DetectedKey: "F#",
                UserKey: "F#",
                IsMinor: false,
                LastPlayedAt: DateTime.Now,
                RelativePath: srcAsset.RelativePath,
                SizeBytes: srcAsset.SizeBytes,
                SyncOffsetSec: 1.25,
                BaseBpm: 75);
            SqliteLibraryRepository.UpsertAudioDeckTrack(srcStore.LibraryPath, srcTrack);

            var resolved = PracticePackService.TryResolveBoundBacking(srcStore, song.Id);
            Assert.NotNull(resolved);
            Assert.Equal(managedPath, resolved!.Value.AudioPath);

            // 2. Export .xianpu.zip
            PracticePackService.ExportPack(song, srcTrack, managedPath, packPath);
            Assert.True(File.Exists(packPath));
            Assert.True(PracticePackService.SupportsPath(packPath));

            // 3. Import into a brand-new recipient library
            var dstStore = new LibraryStore(dstDir);
            var firstImport = PracticePackService.ImportPackIntoLibrary(dstStore, packPath);
            Assert.True(firstImport.HasBackingAudio);
            Assert.False(firstImport.AudioDeduplicated);
            Assert.NotEqual(song.Id, firstImport.Song.Id);
            Assert.Equal(75, firstImport.Song.Bpm); // Reset to calibrated 1.00x BaseBpm!
            Assert.NotNull(firstImport.BoundTrack);
            Assert.Equal(firstImport.Song.Id, firstImport.BoundTrack!.SongId);
            Assert.NotEqual(srcTrack.Id, firstImport.BoundTrack.Id);
            Assert.Equal(75, firstImport.BoundTrack.BaseBpm);
            Assert.Equal(1.25, firstImport.BoundTrack.SyncOffsetSec, precision: 2);
            Assert.Equal(4.5, firstImport.BoundTrack.LoopASec!.Value, precision: 2);
            Assert.Equal(28.0, firstImport.BoundTrack.LoopBSec!.Value, precision: 2);
            Assert.Equal(1.0, firstImport.BoundTrack.SpeedRatio, precision: 2);

            var resolvedInDst = PracticePackService.TryResolveBoundBacking(dstStore, firstImport.Song.Id);
            Assert.NotNull(resolvedInDst);
            Assert.True(File.Exists(resolvedInDst!.Value.AudioPath));

            // 4. Re-importing into the same library assigns a new SongId AND deduplicates the audio asset!
            var secondImport = PracticePackService.ImportPackIntoLibrary(dstStore, packPath);
            Assert.NotEqual(firstImport.Song.Id, secondImport.Song.Id);
            Assert.True(secondImport.AudioDeduplicated);
            Assert.Equal(firstImport.BoundTrack.AssetId, secondImport.BoundTrack!.AssetId);
            Assert.Equal(2, dstStore.Load().Songs.Count);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(srcDir, recursive: true); } catch { }
            try { Directory.Delete(dstDir, recursive: true); } catch { }
        }
    }

    [Fact]
    public void ImportPack_WithCorruptAudio_ThrowsAndLeavesZeroOrphanRowsInSqlite()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), "XianpuPackBad_" + Guid.NewGuid().ToString("N"));
        var badPack = Path.Combine(tmpDir, "bad.xianpu.zip");
        Directory.CreateDirectory(tmpDir);

        try
        {
            var store = new LibraryStore(tmpDir);
            var song = new SongModel { Title = "损坏测试", Bpm = 80 };
            var meta = new PracticePackBackingMeta(1, "坏音频", "audio/bad.mp3", "bad.mp3", 80, 0, null, null, "", "", false);

            using (var fs = new FileStream(badPack, FileMode.CreateNew, FileAccess.Write))
            using (var zip = new ZipArchive(fs, ZipArchiveMode.Create, leaveOpen: false, Encoding.UTF8))
            {
                using (var sw = new StreamWriter(zip.CreateEntry(PracticePackService.SongEntryName).Open()))
                    sw.Write(LibraryStore.SerializeSongSnapshot(song));
                using (var sw = new StreamWriter(zip.CreateEntry(PracticePackService.BackingMetaEntryName).Open()))
                    sw.Write(System.Text.Json.JsonSerializer.Serialize(meta));
                using (var bw = zip.CreateEntry("audio/bad.mp3").Open())
                    bw.Write("CTENFDAM_FAKE_NETEASE_DRM_AUDIO_HEADER_123456"u8);
            }

            Assert.Throws<InvalidDataException>(() => PracticePackService.ImportPackIntoLibrary(store, badPack));

            // Zero orphan rows left in songs or audio_deck_tracks!
            Assert.Empty(store.Load().Songs);
            Assert.Empty(SqliteLibraryRepository.ListAudioDeckTracks(store.LibraryPath));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(tmpDir, recursive: true); } catch { }
        }
    }
}
