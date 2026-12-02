using System.IO;
using System.Security.Cryptography;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Manages software-internal binary resource assets (e.g., imported audio tracks under %DataDir%/assets/audio/)
/// with SHA-256 content-addressed deduplication, SQLite metadata tracking, and orphan cleanup.
/// </summary>
public sealed class MediaAssetStore
{
    private readonly Func<string> _getDataDir;
    private readonly Func<string> _getDbPath;

    public MediaAssetStore(Func<string> getDataDir, Func<string> getDbPath)
    {
        _getDataDir = getDataDir;
        _getDbPath = getDbPath;
    }

    public string AssetsDirectory => Path.Combine(_getDataDir(), "assets");
    public string AudioDirectory => Path.Combine(AssetsDirectory, "audio");

    public static (bool IsEncryptedDrm, string? DrmKind, string? RealExtension) InspectAudioHeader(string filePath)
    {
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext is ".ncm" or ".qmc0" or ".qmc3" or ".qmcflac" or ".qmcogg" or ".kgm" or ".kgma" or ".vpr" or ".kwm" or ".mflac" or ".mgg" or ".bkcmp3")
            return (true, $"平台加密格式（{ext}）", null);

        try
        {
            Span<byte> header = stackalloc byte[16];
            using var fs = File.OpenRead(filePath);
            var read = fs.Read(header);
            if (read < 8)
                return (false, null, null);

            // NetEase Cloud Music NCM magic: "CTENFDAM"
            if (header[..8].SequenceEqual("CTENFDAM"u8))
                return (true, "网易云音乐加密格式（NCM，即使改后缀为 .mp3 也无法直接解码）", null);

            // Kuwo KWM magic: "yeelion-kuwo"
            if (read >= 12 && header[..12].SequenceEqual("yeelion-kuwo"u8))
                return (true, "酷我音乐加密格式（KWM）", null);

            // Kugou KGM / VPR magic bytes
            if ((header[0] == 0x7C && header[1] == 0xD5 && header[2] == 0x32 && header[3] == 0xEB) ||
                (header[0] == 0x05 && header[1] == 0x28 && header[2] == 0xBC && header[3] == 0x96))
                return (true, "酷狗音乐加密格式（KGM/VPR）", null);

            // Detect real unencrypted container if misnamed (e.g. FLAC saved as .mp3)
            if (header[..4].SequenceEqual("fLaC"u8))
                return (false, null, ".flac");
            if (header[..4].SequenceEqual("OggS"u8))
                return (false, null, ".ogg");
            if (header[..4].SequenceEqual("RIFF"u8) && header.Slice(8, 4).SequenceEqual("WAVE"u8))
                return (false, null, ".wav");
            if (header.Slice(4, 4).SequenceEqual("ftyp"u8))
                return (false, null, ".m4a");
        }
        catch
        {
            // Fall through to normal file handling
        }

        return (false, null, null);
    }

    public (MediaAssetRecord Asset, string AbsolutePath, bool WasDeduplicated) ImportAudioFile(
        string sourceFilePath,
        double durationSec = 0)
    {
        if (string.IsNullOrWhiteSpace(sourceFilePath) || !File.Exists(sourceFilePath))
            throw new FileNotFoundException("找不到要导入的音频文件。", sourceFilePath);

        var (isDrm, drmKind, realExt) = InspectAudioHeader(sourceFilePath);
        if (isDrm)
            throw new InvalidDataException($"检测到该文件为{drmKind}，受平台版权加密保护，无法作为标准音频解码播放。请导出/下载标准未加密的 MP3 / WAV / FLAC / M4A 文件后再导入。");

        var dbPath = _getDbPath();
        var sha = ComputeFileSha256(sourceFilePath);
        var existing = SqliteLibraryRepository.FindMediaAssetBySha256(dbPath, sha);
        if (existing is not null)
        {
            var existingAbs = ResolveAssetPath(existing.RelativePath);
            if (File.Exists(existingAbs))
                return (existing, existingAbs, WasDeduplicated: true);
        }

        Directory.CreateDirectory(AudioDirectory);
        var ext = !string.IsNullOrWhiteSpace(realExt)
            ? realExt
            : Path.GetExtension(sourceFilePath).ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(ext) || ext.Length > 10)
            ext = ".audio";

        var fileName = $"{sha[..24]}{ext}";
        var relativePath = Path.Combine("assets", "audio", fileName).Replace('\\', '/');
        var targetAbs = ResolveAssetPath(relativePath);

        if (!string.Equals(Path.GetFullPath(sourceFilePath), Path.GetFullPath(targetAbs), StringComparison.OrdinalIgnoreCase))
            File.Copy(sourceFilePath, targetAbs, overwrite: true);

        var info = new FileInfo(targetAbs);
        var record = new MediaAssetRecord(
            Id: existing?.Id ?? Guid.NewGuid().ToString("N"),
            Kind: "audio",
            Sha256: sha,
            OriginalName: Path.GetFileName(sourceFilePath),
            RelativePath: relativePath,
            SizeBytes: info.Length,
            DurationSec: durationSec,
            CreatedAt: existing?.CreatedAt ?? DateTime.Now);

        SqliteLibraryRepository.UpsertMediaAsset(dbPath, record);
        var persisted = SqliteLibraryRepository.FindMediaAssetBySha256(dbPath, sha) ?? record;
        return (persisted, targetAbs, WasDeduplicated: existing is not null);
    }

    /// <summary>
    /// Migrates managed audio files and SQLite media_assets / audio_deck_tracks bookmarks
    /// from a previous data directory into the current active data directory (e.g. when user switches directories).
    /// </summary>
    public int CopyAssetsAndTracksFrom(string sourceDataDir, string sourceDbPath)
    {
        if (string.IsNullOrWhiteSpace(sourceDataDir) || string.IsNullOrWhiteSpace(sourceDbPath))
            return 0;
        if (!File.Exists(sourceDbPath) || !SqliteLibraryRepository.IsSqliteFile(sourceDbPath))
            return 0;

        var targetDbPath = _getDbPath();
        if (string.Equals(Path.GetFullPath(sourceDbPath), Path.GetFullPath(targetDbPath), StringComparison.OrdinalIgnoreCase))
            return 0;

        var srcAssets = SqliteLibraryRepository.ListAllMediaAssets(sourceDbPath);
        var srcTracks = SqliteLibraryRepository.ListAudioDeckTracks(sourceDbPath);
        if (srcAssets.Count == 0 && srcTracks.Count == 0)
            return 0;

        var assetIdMap = new Dictionary<string, string>(StringComparer.Ordinal);
        var copiedTracks = 0;

        var srcAssetsRoot = Path.GetFullPath(Path.Combine(sourceDataDir, "assets"))
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

        foreach (var asset in srcAssets)
        {
            if (string.IsNullOrWhiteSpace(asset.RelativePath))
                continue;

            var srcNormRel = asset.RelativePath.Replace('/', Path.DirectorySeparatorChar).Replace('\\', Path.DirectorySeparatorChar);
            var srcAbs = Path.GetFullPath(Path.Combine(sourceDataDir, srcNormRel));
            if (!srcAbs.StartsWith(srcAssetsRoot, StringComparison.OrdinalIgnoreCase))
                continue;

            var dstAbs = ResolveAssetPath(asset.RelativePath);
            if (string.IsNullOrWhiteSpace(dstAbs))
                continue;

            var existingBySha = SqliteLibraryRepository.FindMediaAssetBySha256(targetDbPath, asset.Sha256);
            var existingFileExists = existingBySha is not null &&
                                     ResolveAssetPath(existingBySha.RelativePath) is { Length: > 0 } existingAbs &&
                                     File.Exists(existingAbs);

            if (File.Exists(srcAbs))
            {
                var dstDir = Path.GetDirectoryName(dstAbs);
                if (!string.IsNullOrWhiteSpace(dstDir))
                    Directory.CreateDirectory(dstDir);
                if (!File.Exists(dstAbs))
                    File.Copy(srcAbs, dstAbs, overwrite: false);
            }
            else if (!existingFileExists)
            {
                // Source audio file is missing and target doesn't already have it: skip rather than inserting broken rows
                continue;
            }

            if (!existingFileExists)
                SqliteLibraryRepository.UpsertMediaAsset(targetDbPath, asset);

            var canonical = SqliteLibraryRepository.FindMediaAssetBySha256(targetDbPath, asset.Sha256) ?? existingBySha ?? asset;
            assetIdMap[asset.Id] = canonical.Id;
        }

        foreach (var track in srcTracks)
        {
            if (!assetIdMap.TryGetValue(track.AssetId, out var mappedAssetId))
                continue;
            SqliteLibraryRepository.UpsertAudioDeckTrack(targetDbPath, track with { AssetId = mappedAssetId });
            copiedTracks++;
        }

        return copiedTracks;
    }

    public AudioDeckTrackRecord ImportAndRegisterAudioDeckTrack(string sourceFilePath)
    {
        var (asset, _, _) = ImportAudioFile(sourceFilePath);
        var existingTracks = ListDeckTracks();
        var existing = existingTracks.FirstOrDefault(t => string.Equals(t.AssetId, asset.Id, StringComparison.Ordinal));
        if (existing is not null)
        {
            var touched = existing with { LastPlayedAt = DateTime.Now };
            SqliteLibraryRepository.UpsertAudioDeckTrack(_getDbPath(), touched);
            return touched;
        }

        var track = new AudioDeckTrackRecord(
            Id: Guid.NewGuid().ToString("N"),
            AssetId: asset.Id,
            SongId: "",
            Title: Path.GetFileNameWithoutExtension(asset.OriginalName),
            LoopASec: null,
            LoopBSec: null,
            SpeedRatio: 1.0,
            DetectedKey: "",
            UserKey: "",
            IsMinor: false,
            LastPlayedAt: DateTime.Now,
            RelativePath: asset.RelativePath,
            SizeBytes: asset.SizeBytes);

        SqliteLibraryRepository.UpsertAudioDeckTrack(_getDbPath(), track);
        return track;
    }

    public void SaveDeckTrack(AudioDeckTrackRecord track) =>
        SqliteLibraryRepository.UpsertAudioDeckTrack(_getDbPath(), track);

    public List<AudioDeckTrackRecord> ListDeckTracks() =>
        SqliteLibraryRepository.ListAudioDeckTracks(_getDbPath());

    public void DeleteDeckTrack(string trackId) =>
        SqliteLibraryRepository.DeleteAudioDeckTrack(_getDbPath(), trackId);

    public string ResolveAssetPath(string relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            return "";
        var normalized = relativePath.Trim().Replace('/', Path.DirectorySeparatorChar).Replace('\\', Path.DirectorySeparatorChar);
        if (Path.IsPathRooted(normalized))
            return "";

        var assetsRoot = Path.GetFullPath(AssetsDirectory)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var fullCandidate = Path.GetFullPath(Path.Combine(_getDataDir(), normalized));
        return fullCandidate.StartsWith(assetsRoot, StringComparison.OrdinalIgnoreCase)
            ? fullCandidate
            : "";
    }

    public MediaStorageSummary GetStorageSummary()
    {
        var dbPath = _getDbPath();
        var assets = SqliteLibraryRepository.ListAllMediaAssets(dbPath);
        var tracks = SqliteLibraryRepository.ListAudioDeckTracks(dbPath);
        var referencedIds = new HashSet<string>(tracks.Select(t => t.AssetId), StringComparer.Ordinal);
        var trackedPaths = new HashSet<string>(
            assets.Select(a => ResolveAssetPath(a.RelativePath))
                  .Where(p => !string.IsNullOrEmpty(p)),
            StringComparer.OrdinalIgnoreCase);

        long totalBytes = 0;
        long orphanBytes = 0;
        var orphanCount = 0;

        foreach (var asset in assets)
        {
            var abs = ResolveAssetPath(asset.RelativePath);
            var size = !string.IsNullOrEmpty(abs) && File.Exists(abs) ? new FileInfo(abs).Length : asset.SizeBytes;
            totalBytes += size;
            if (!referencedIds.Contains(asset.Id))
            {
                orphanCount++;
                orphanBytes += size;
            }
        }

        if (Directory.Exists(AudioDirectory))
        {
            foreach (var file in Directory.GetFiles(AudioDirectory))
            {
                var full = Path.GetFullPath(file);
                if (!trackedPaths.Contains(full))
                {
                    var len = new FileInfo(full).Length;
                    totalBytes += len;
                    orphanCount++;
                    orphanBytes += len;
                }
            }
        }

        return new MediaStorageSummary(assets.Count, totalBytes, tracks.Count, orphanCount, orphanBytes);
    }

    public (int RemovedFiles, long FreedBytes) CleanupOrphanedAssets()
    {
        var dbPath = _getDbPath();
        var removedCount = 0;
        long freedBytes = 0;

        // 1. Delete unreferenced DB asset rows and their files (strictly bounded inside assets/)
        var unreferenced = SqliteLibraryRepository.DeleteUnreferencedMediaAssets(dbPath);
        foreach (var asset in unreferenced)
        {
            var abs = ResolveAssetPath(asset.RelativePath);
            if (!string.IsNullOrEmpty(abs) && File.Exists(abs))
            {
                try
                {
                    var len = new FileInfo(abs).Length;
                    File.Delete(abs);
                    removedCount++;
                    freedBytes += len;
                }
                catch
                {
                    // File might currently be in use by MediaPlayer; skip safely
                }
            }
        }

        // 2. Delete untracked stray files inside assets/audio/
        var remainingAssets = SqliteLibraryRepository.ListAllMediaAssets(dbPath);
        var trackedPaths = new HashSet<string>(
            remainingAssets.Select(a => ResolveAssetPath(a.RelativePath))
                           .Where(p => !string.IsNullOrEmpty(p)),
            StringComparer.OrdinalIgnoreCase);

        if (Directory.Exists(AudioDirectory))
        {
            foreach (var file in Directory.GetFiles(AudioDirectory))
            {
                var full = Path.GetFullPath(file);
                if (!trackedPaths.Contains(full))
                {
                    try
                    {
                        var len = new FileInfo(full).Length;
                        File.Delete(full);
                        removedCount++;
                        freedBytes += len;
                    }
                    catch
                    {
                        // Ignore locked files
                    }
                }
            }
        }

        return (removedCount, freedBytes);
    }

    private static string ComputeFileSha256(string filePath)
    {
        using var fs = File.OpenRead(filePath);
        var hash = SHA256.HashData(fs);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }
}
