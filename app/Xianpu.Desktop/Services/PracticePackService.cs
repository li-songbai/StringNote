using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Metadata stored inside a <c>.xianpu.zip</c> backing-track practice pack alongside <c>song.xianpu.json</c>
/// and the embedded backing audio file.
/// </summary>
public sealed record PracticePackBackingMeta(
    int SchemaVersion,
    string Title,
    string AudioEntry,
    string OriginalFileName,
    int BaseBpm,
    double SyncOffsetSec,
    double? LoopASec,
    double? LoopBSec,
    string DetectedKey,
    string UserKey,
    bool IsMinor);

public sealed record PracticePackImportResult(
    SongModel Song,
    AudioDeckTrackRecord? BoundTrack,
    bool AudioDeduplicated,
    bool HasBackingAudio);

/// <summary>
/// Exports and imports self-contained <c>.xianpu.zip</c> practice packs (score + backing track + BPM/sync/A-B recipe)
/// with ZIP-bomb guards, magic-byte validation, SHA-256 media deduplication, and SQLite ID remapping.
/// </summary>
public static class PracticePackService
{
    public const string FileExtension = ".xianpu.zip";
    public const string SongEntryName = "song.xianpu.json";
    public const string BackingMetaEntryName = "backing.json";
    public const long MaxArchiveBytes = 64L * 1024 * 1024; // 64 MB safety cap
    public const int MaxArchiveEntries = 32;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    private static readonly HashSet<string> AlreadyCompressedAudioExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp3", ".m4a", ".aac", ".ogg", ".flac", ".wma"
    };

    public static bool SupportsPath(string? path) =>
        !string.IsNullOrWhiteSpace(path) &&
        path.EndsWith(FileExtension, StringComparison.OrdinalIgnoreCase);

    public static string FormatSizeLabel(long bytes)
    {
        if (bytes < 1024) return $"{bytes} B";
        if (bytes < 1024 * 1024) return $"{bytes / 1024.0:0} KB";
        return $"{bytes / (1024.0 * 1024.0):0.0} MB";
    }

    /// <summary>
    /// Resolves the bound backing track record and existing audio path for <paramref name="songId"/>, if any.
    /// </summary>
    public static (AudioDeckTrackRecord Track, string AudioPath, long SizeBytes)? TryResolveBoundBacking(
        LibraryStore store,
        string? songId)
    {
        if (store is null || string.IsNullOrWhiteSpace(songId))
            return null;

        try
        {
            var tracks = SqliteLibraryRepository.ListAudioDeckTracks(store.LibraryPath);
            var matched = tracks.FirstOrDefault(t =>
                string.Equals(t.SongId, songId, StringComparison.OrdinalIgnoreCase));
            if (matched is null)
                return null;

            var absPath = store.MediaAssets.ResolveAssetPath(matched.RelativePath);
            if (string.IsNullOrWhiteSpace(absPath) || !File.Exists(absPath))
                return null;

            var size = new FileInfo(absPath).Length;
            return (matched, absPath, size);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Exports a song and its bound backing track + sync recipe atomically into a <c>.xianpu.zip</c> archive.
    /// </summary>
    public static void ExportPack(
        SongModel song,
        AudioDeckTrackRecord track,
        string audioFilePath,
        string outputZipPath,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(song);
        ArgumentNullException.ThrowIfNull(track);
        if (string.IsNullOrWhiteSpace(audioFilePath) || !File.Exists(audioFilePath))
            throw new FileNotFoundException("找不到已绑定的伴奏音频文件。", audioFilePath);

        var audioInfo = new FileInfo(audioFilePath);
        if (audioInfo.Length <= 0 || audioInfo.Length > MaxArchiveBytes)
            throw new InvalidDataException($"伴奏音频为空或超过 {MaxArchiveBytes / (1024 * 1024)} MB 的分享包上限。");

        var dir = Path.GetDirectoryName(outputZipPath);
        if (!string.IsNullOrWhiteSpace(dir))
            Directory.CreateDirectory(dir);

        var partPath = outputZipPath + $".{Guid.NewGuid():N}.part";
        try
        {
            cancellationToken.ThrowIfCancellationRequested();

            // Export the song at its calibrated 1.00x base BPM so recipients start cleanly at original speed
            var snapshot = LibraryStore.SerializeSongSnapshot(song);
            var exportSong = LibraryStore.DeserializeSongSnapshot(snapshot)
                ?? throw new InvalidDataException("无法序列化当前曲谱。");
            var baseBpm = track.BaseBpm is >= 24 and <= 240
                ? track.BaseBpm
                : (exportSong.Bpm is >= 24 and <= 240 ? exportSong.Bpm : 80);
            exportSong.Bpm = baseBpm;
            exportSong.UpdatedAt = song.UpdatedAt;

            var ext = Path.GetExtension(audioFilePath);
            if (string.IsNullOrWhiteSpace(ext))
                ext = ".mp3";
            var safeAudioFileName = SanitizeEntryFileName(
                string.IsNullOrWhiteSpace(track.Title) ? Path.GetFileNameWithoutExtension(audioFilePath) : track.Title) + ext.ToLowerInvariant();
            var audioEntryName = "audio/" + safeAudioFileName;

            var meta = new PracticePackBackingMeta(
                SchemaVersion: 1,
                Title: string.IsNullOrWhiteSpace(track.Title) ? Path.GetFileNameWithoutExtension(safeAudioFileName) : track.Title.Trim(),
                AudioEntry: audioEntryName,
                OriginalFileName: safeAudioFileName,
                BaseBpm: baseBpm,
                SyncOffsetSec: double.IsFinite(track.SyncOffsetSec) ? Math.Clamp(Math.Round(track.SyncOffsetSec, 3), -600.0, 36000.0) : 0.0,
                LoopASec: track.LoopASec,
                LoopBSec: track.LoopBSec,
                DetectedKey: track.DetectedKey ?? "",
                UserKey: track.UserKey ?? "",
                IsMinor: track.IsMinor);

            using (var stream = new FileStream(partPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: false, Encoding.UTF8))
            {
                cancellationToken.ThrowIfCancellationRequested();
                WriteUtf8Entry(archive, SongEntryName, LibraryStore.SerializeSongSnapshot(exportSong), CompressionLevel.Optimal);

                cancellationToken.ThrowIfCancellationRequested();
                WriteUtf8Entry(archive, BackingMetaEntryName, JsonSerializer.Serialize(meta, JsonOptions), CompressionLevel.Optimal);

                cancellationToken.ThrowIfCancellationRequested();
                var audioLevel = AlreadyCompressedAudioExtensions.Contains(ext)
                    ? CompressionLevel.NoCompression
                    : CompressionLevel.Optimal;
                var audioEntry = archive.CreateEntry(audioEntryName, audioLevel);
                using var srcAudio = new FileStream(audioFilePath, FileMode.Open, FileAccess.Read, FileShare.Read);
                using var dstAudio = audioEntry.Open();
                CopyWithCancellation(srcAudio, dstAudio, cancellationToken);
            }

            cancellationToken.ThrowIfCancellationRequested();
            File.Move(partPath, outputZipPath, overwrite: true);
        }
        finally
        {
            TryDeleteFile(partPath);
        }
    }

    /// <summary>
    /// Validates and imports a <c>.xianpu.zip</c> practice pack into <paramref name="store"/>,
    /// remapping <c>SongId</c>/<c>TrackId</c> and deduplicating the audio file via SHA-256 in <c>media_assets</c>.
    /// Leaves zero orphan rows in SQLite if validation fails or is cancelled.
    /// </summary>
    public static PracticePackImportResult ImportPackIntoLibrary(
        LibraryStore store,
        string zipPath,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(store);
        if (string.IsNullOrWhiteSpace(zipPath) || !File.Exists(zipPath))
            throw new FileNotFoundException("找不到要导入的伴奏练琴包文件。", zipPath);

        var zipInfo = new FileInfo(zipPath);
        if (zipInfo.Length <= 0 || zipInfo.Length > MaxArchiveBytes)
            throw new InvalidDataException($"伴奏练琴包为空或超过 {MaxArchiveBytes / (1024 * 1024)} MB 上限。");

        string? tempAudioPath = null;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();

            SongModel importedSong;
            PracticePackBackingMeta? backingMeta = null;

            using (var stream = new FileStream(zipPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: false, Encoding.UTF8))
            {
                if (archive.Entries.Count == 0 || archive.Entries.Count > MaxArchiveEntries)
                    throw new InvalidDataException("伴奏练琴包结构无效或包含过多条目。");

                long totalUncompressed = 0;
                foreach (var entry in archive.Entries)
                {
                    if (entry.Length < 0 || entry.Length > MaxArchiveBytes)
                        throw new InvalidDataException("伴奏练琴包内存在超出体积上限的条目。");
                    totalUncompressed += entry.Length;
                    if (totalUncompressed > MaxArchiveBytes)
                        throw new InvalidDataException($"伴奏练琴包解压总大小超过 {MaxArchiveBytes / (1024 * 1024)} MB 上限。");
                }

                var songEntry = archive.Entries.FirstOrDefault(e =>
                    string.Equals(e.FullName, SongEntryName, StringComparison.OrdinalIgnoreCase))
                    ?? throw new InvalidDataException("伴奏练琴包缺少 song.xianpu.json 曲谱文件。");

                cancellationToken.ThrowIfCancellationRequested();
                using (var reader = new StreamReader(songEntry.Open(), Encoding.UTF8))
                {
                    var json = reader.ReadToEnd();
                    importedSong = LibraryStore.DeserializeSongSnapshot(json)
                        ?? throw new InvalidDataException("伴奏练琴包内的曲谱数据无法解析。");
                }

                LibraryStore.NormalizeSong(importedSong);
                // Always assign a fresh SongId so importing never overwrites an existing local song
                importedSong.Id = Guid.NewGuid().ToString("N");
                importedSong.UpdatedAt = DateTime.Now;

                var metaEntry = archive.Entries.FirstOrDefault(e =>
                    string.Equals(e.FullName, BackingMetaEntryName, StringComparison.OrdinalIgnoreCase));
                if (metaEntry is not null)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    using var metaReader = new StreamReader(metaEntry.Open(), Encoding.UTF8);
                    var metaJson = metaReader.ReadToEnd();
                    backingMeta = JsonSerializer.Deserialize<PracticePackBackingMeta>(metaJson, JsonOptions);
                }

                if (backingMeta is not null && !string.IsNullOrWhiteSpace(backingMeta.AudioEntry))
                {
                    var normalizedTarget = backingMeta.AudioEntry.Replace('\\', '/').TrimStart('/');
                    if (normalizedTarget.Contains("..", StringComparison.Ordinal))
                        throw new InvalidDataException("伴奏练琴包内包含非法的音频路径。");

                    var audioEntry = archive.Entries.FirstOrDefault(e =>
                        string.Equals(e.FullName.Replace('\\', '/').TrimStart('/'), normalizedTarget, StringComparison.OrdinalIgnoreCase));
                    if (audioEntry is not null && audioEntry.Length > 0)
                    {
                        var ext = Path.GetExtension(audioEntry.Name);
                        if (string.IsNullOrWhiteSpace(ext))
                            ext = ".mp3";
                        tempAudioPath = Path.Combine(Path.GetTempPath(), $"xianpu-pack-{Guid.NewGuid():N}{ext}");
                        using var src = audioEntry.Open();
                        using var dst = new FileStream(tempAudioPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                        CopyWithCancellation(src, dst, cancellationToken);
                    }
                }
            }

            cancellationToken.ThrowIfCancellationRequested();

            // Stage 2: Validate & deduplicate audio into MediaAssetStore FIRST (throws InvalidDataException on bad magic bytes
            // before touching songs / audio_deck_tracks so SQLite stays 100% clean on failure).
            MediaAssetRecord? importedAsset = null;
            var deduplicated = false;
            if (!string.IsNullOrWhiteSpace(tempAudioPath) && File.Exists(tempAudioPath))
            {
                var (asset, _, dedup) = store.MediaAssets.ImportAudioFile(tempAudioPath);
                importedAsset = asset;
                deduplicated = dedup;
            }

            cancellationToken.ThrowIfCancellationRequested();

            // Stage 3: Persist the new song and bind the remapped AudioDeckTrackRecord in SQLite
            store.SaveSong(importedSong);

            AudioDeckTrackRecord? boundTrack = null;
            if (importedAsset is not null && backingMeta is not null)
            {
                var safeBaseBpm = backingMeta.BaseBpm is >= 24 and <= 240
                    ? backingMeta.BaseBpm
                    : (importedSong.Bpm is >= 24 and <= 240 ? importedSong.Bpm : 80);

                boundTrack = new AudioDeckTrackRecord(
                    Id: Guid.NewGuid().ToString("N"),
                    AssetId: importedAsset.Id,
                    SongId: importedSong.Id,
                    Title: string.IsNullOrWhiteSpace(backingMeta.Title)
                        ? importedSong.Title + " 伴奏"
                        : backingMeta.Title.Trim(),
                    LoopASec: backingMeta.LoopASec,
                    LoopBSec: backingMeta.LoopBSec,
                    SpeedRatio: 1.0, // Always start recipients at 1.00x original speed
                    DetectedKey: backingMeta.DetectedKey ?? "",
                    UserKey: string.IsNullOrWhiteSpace(backingMeta.UserKey) ? (importedSong.OriginalKey ?? "") : backingMeta.UserKey,
                    IsMinor: backingMeta.IsMinor,
                    LastPlayedAt: DateTime.Now,
                    RelativePath: importedAsset.RelativePath,
                    SizeBytes: importedAsset.SizeBytes,
                    SyncOffsetSec: double.IsFinite(backingMeta.SyncOffsetSec) ? Math.Clamp(Math.Round(backingMeta.SyncOffsetSec, 3), -600.0, 36000.0) : 0.0,
                    BaseBpm: safeBaseBpm);

                SqliteLibraryRepository.UpsertAudioDeckTrack(store.LibraryPath, boundTrack);
            }

            return new PracticePackImportResult(
                Song: importedSong,
                BoundTrack: boundTrack,
                AudioDeduplicated: deduplicated,
                HasBackingAudio: boundTrack is not null);
        }
        finally
        {
            if (!string.IsNullOrWhiteSpace(tempAudioPath))
                TryDeleteFile(tempAudioPath);
        }
    }

    private static void WriteUtf8Entry(ZipArchive archive, string entryName, string content, CompressionLevel level)
    {
        var entry = archive.CreateEntry(entryName, level);
        using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        writer.Write(content);
    }

    private static void CopyWithCancellation(Stream source, Stream destination, CancellationToken cancellationToken)
    {
        var buffer = new byte[81920];
        int read;
        while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
        {
            cancellationToken.ThrowIfCancellationRequested();
            destination.Write(buffer, 0, read);
        }
    }

    private static string SanitizeEntryFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var sb = new StringBuilder(name.Length);
        foreach (var ch in name.Trim())
        {
            if (Array.IndexOf(invalid, ch) >= 0 || ch is '/' or '\\')
                sb.Append('_');
            else
                sb.Append(ch);
        }
        var cleaned = sb.ToString().Trim('_', '.');
        return string.IsNullOrWhiteSpace(cleaned) ? "backing" : cleaned;
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
                File.Delete(path);
        }
        catch
        {
            // Ignore temp cleanup errors.
        }
    }
}
