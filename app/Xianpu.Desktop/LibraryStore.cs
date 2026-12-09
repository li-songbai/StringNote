using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Data.Sqlite;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

public sealed class AppSettings
{
    public string CustomDataDirectory { get; set; } = "";
    public int MaxRollingBackups { get; set; } = 5;
    public string CustomSoundFontPath { get; set; } = "";
    public string CustomAcousticSoundFontPath { get; set; } = "";
    public string CustomNylonSoundFontPath { get; set; } = "";
    public string CustomElectricCleanSoundFontPath { get; set; } = "";
    public string CustomElectricOverdriveSoundFontPath { get; set; } = "";
    public bool EnableGuitarToneShaping { get; set; } = true;
    public double AuditionVolume { get; set; } = 0.78;
    public double BackingVolume { get; set; } = 0.88;
    public double MetronomeVolume { get; set; } = 0.85;
    public bool AutoMetronomeOnTabPreview { get; set; } = false;
    public bool MinimizeToTrayOnClose { get; set; } = false;
}

public sealed record LibraryBackupInfo(
    string FilePath,
    string FileName,
    DateTime CreatedAt,
    long SizeBytes,
    int? SongCount);

public sealed class LibraryStore
{
    private const int DefaultMaxRollingBackups = 5;
    private static readonly TimeSpan AutoBackupInterval = TimeSpan.FromMinutes(3);

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() }
    };

    private static readonly JsonSerializerOptions CompactJsonOptions = new()
    {
        WriteIndented = false,
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() }
    };

    private readonly string? _overrideDataDirectory;
    private AppSettings _settings;
    private DateTime _lastAutoBackupUtc = DateTime.MinValue;

    public LibraryStore(string? overrideDataDirectory = null)
    {
        _overrideDataDirectory = string.IsNullOrWhiteSpace(overrideDataDirectory)
            ? null
            : Path.GetFullPath(overrideDataDirectory.Trim());
        _settings = LoadSettings();
        if (_overrideDataDirectory is null)
            ApplySoundFontSettingsToEngine();
        MediaAssets = new MediaAssetStore(() => DataDirectory, () => LibraryPath);
    }

    private void ApplySoundFontSettingsToEngine()
    {
        SoundFontGuitarEngine.CustomSoundFontPath = _settings.CustomSoundFontPath;
        SoundFontGuitarEngine.SetCustomSoundFontPath(GuitarToneKind.Acoustic, _settings.CustomAcousticSoundFontPath);
        SoundFontGuitarEngine.SetCustomSoundFontPath(GuitarToneKind.ClassicalNylon, _settings.CustomNylonSoundFontPath);
        SoundFontGuitarEngine.SetCustomSoundFontPath(GuitarToneKind.ElectricClean, _settings.CustomElectricCleanSoundFontPath);
        SoundFontGuitarEngine.SetCustomSoundFontPath(GuitarToneKind.ElectricOverdrive, _settings.CustomElectricOverdriveSoundFontPath);
        SoundFontGuitarEngine.EnableToneShaping = _settings.EnableGuitarToneShaping;
    }

    public MediaAssetStore MediaAssets { get; }

    public static string DefaultDataDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Xianpu");

    public static string SettingsPath =>
        Path.Combine(DefaultDataDirectory, "settings.json");

    public static bool IsDataDirOverriddenByEnv =>
        !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("XIANPU_DATA_DIR"));

    public bool IsUsingCustomDataDirectory =>
        _overrideDataDirectory is null && !IsDataDirOverriddenByEnv && !string.IsNullOrWhiteSpace(_settings.CustomDataDirectory);

    public int MaxRollingBackups =>
        Math.Clamp(_settings.MaxRollingBackups <= 0 ? DefaultMaxRollingBackups : _settings.MaxRollingBackups, 1, 20);

    public string CustomSoundFontPath => _settings.CustomSoundFontPath ?? "";

    public bool EnableGuitarToneShaping => _settings.EnableGuitarToneShaping;

    public double AuditionVolume => Math.Clamp(_settings.AuditionVolume, 0.0, 1.0);

    public double BackingVolume => Math.Clamp(_settings.BackingVolume, 0.0, 1.0);

    public double MetronomeVolume => Math.Clamp(_settings.MetronomeVolume, 0.0, 1.0);

    public bool AutoMetronomeOnTabPreview => _settings.AutoMetronomeOnTabPreview;

    public bool MinimizeToTrayOnClose => _settings.MinimizeToTrayOnClose;

    public string GetCustomSoundFontPath(GuitarToneKind tone) => tone switch
    {
        GuitarToneKind.ClassicalNylon => _settings.CustomNylonSoundFontPath ?? "",
        GuitarToneKind.ElectricClean => _settings.CustomElectricCleanSoundFontPath ?? "",
        GuitarToneKind.ElectricOverdrive => _settings.CustomElectricOverdriveSoundFontPath ?? "",
        _ => _settings.CustomAcousticSoundFontPath ?? ""
    };

    public void SetCustomSoundFontPath(string? sf2Path)
    {
        var normalized = string.IsNullOrWhiteSpace(sf2Path) ? "" : Path.GetFullPath(sf2Path.Trim());
        _settings.CustomSoundFontPath = normalized;
        SaveSettings(_settings);
        SoundFontGuitarEngine.CustomSoundFontPath = normalized;
        SoundFontGuitarEngine.ClearCache();
    }

    public void SetCustomSoundFontPath(GuitarToneKind tone, string? sf2Path)
    {
        var normalized = string.IsNullOrWhiteSpace(sf2Path) ? "" : Path.GetFullPath(sf2Path.Trim());
        switch (tone)
        {
            case GuitarToneKind.ClassicalNylon:
                _settings.CustomNylonSoundFontPath = normalized;
                break;
            case GuitarToneKind.ElectricClean:
                _settings.CustomElectricCleanSoundFontPath = normalized;
                break;
            case GuitarToneKind.ElectricOverdrive:
                _settings.CustomElectricOverdriveSoundFontPath = normalized;
                break;
            default:
                _settings.CustomAcousticSoundFontPath = normalized;
                break;
        }
        SaveSettings(_settings);
        SoundFontGuitarEngine.SetCustomSoundFontPath(tone, normalized);
        SoundFontGuitarEngine.ClearCache();
    }

    public void ResetAllCustomSoundFonts()
    {
        _settings.CustomSoundFontPath = "";
        _settings.CustomAcousticSoundFontPath = "";
        _settings.CustomNylonSoundFontPath = "";
        _settings.CustomElectricCleanSoundFontPath = "";
        _settings.CustomElectricOverdriveSoundFontPath = "";
        SaveSettings(_settings);
        SoundFontGuitarEngine.CustomSoundFontPath = null;
        SoundFontGuitarEngine.ClearPerToneCustomSoundFonts();
        SoundFontGuitarEngine.ClearCache();
    }

    public void SetEnableGuitarToneShaping(bool enabled)
    {
        _settings.EnableGuitarToneShaping = enabled;
        SaveSettings(_settings);
        SoundFontGuitarEngine.EnableToneShaping = enabled;
    }

    public void SetAuditionVolume(double volume)
    {
        var clamped = Math.Clamp(volume, 0.0, 1.0);
        if (Math.Abs(_settings.AuditionVolume - clamped) < 0.001) return;
        _settings.AuditionVolume = clamped;
        SaveSettings(_settings);
    }

    public void SetBackingVolume(double volume)
    {
        var clamped = Math.Clamp(volume, 0.0, 1.0);
        if (Math.Abs(_settings.BackingVolume - clamped) < 0.001) return;
        _settings.BackingVolume = clamped;
        SaveSettings(_settings);
    }

    public void SetMetronomeVolume(double volume)
    {
        var clamped = Math.Clamp(volume, 0.0, 1.0);
        if (Math.Abs(_settings.MetronomeVolume - clamped) < 0.001) return;
        _settings.MetronomeVolume = clamped;
        SaveSettings(_settings);
    }

    public void SetAutoMetronomeOnTabPreview(bool enabled)
    {
        if (_settings.AutoMetronomeOnTabPreview == enabled) return;
        _settings.AutoMetronomeOnTabPreview = enabled;
        SaveSettings(_settings);
    }

    public void SetMinimizeToTrayOnClose(bool enabled)
    {
        if (_settings.MinimizeToTrayOnClose == enabled) return;
        _settings.MinimizeToTrayOnClose = enabled;
        SaveSettings(_settings);
    }

    public string DataDirectory
    {
        get
        {
            if (!string.IsNullOrWhiteSpace(_overrideDataDirectory))
                return _overrideDataDirectory;

            var overrideDirectory = Environment.GetEnvironmentVariable("XIANPU_DATA_DIR");
            if (!string.IsNullOrWhiteSpace(overrideDirectory))
                return overrideDirectory.Trim();

            if (!string.IsNullOrWhiteSpace(_settings.CustomDataDirectory))
                return _settings.CustomDataDirectory.Trim();

            return DefaultDataDirectory;
        }
    }

    /// <summary>Primary SQLite structured library database (stringnote.db).</summary>
    public string LibraryPath => Path.Combine(DataDirectory, "stringnote.db");

    /// <summary>Legacy JSON library path used for seamless automatic one-time migration.</summary>
    public string LegacyJsonLibraryPath => Path.Combine(DataDirectory, "library.json");

    /// <summary>Managed internal binary asset directory (e.g. assets/audio/).</summary>
    public string AssetsDirectory => Path.Combine(DataDirectory, "assets");

    public string BackupsDirectory => Path.Combine(DataDirectory, "backups");

    public bool MigratedFromLegacyJsonOnLastLoad { get; private set; }

    public void SetCustomDataDirectory(string? directoryPath)
    {
        var normalized = string.IsNullOrWhiteSpace(directoryPath)
            ? ""
            : Path.GetFullPath(directoryPath.Trim());

        if (!string.IsNullOrEmpty(normalized) &&
            string.Equals(
                normalized.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                Path.GetFullPath(DefaultDataDirectory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                StringComparison.OrdinalIgnoreCase))
        {
            normalized = "";
        }

        _settings.CustomDataDirectory = normalized;
        _lastAutoBackupUtc = DateTime.MinValue;
        SaveSettings(_settings);
    }

    private static AppSettings LoadSettings()
    {
        try
        {
            if (!File.Exists(SettingsPath))
                return new AppSettings();

            var loaded = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(SettingsPath), JsonOptions) ?? new AppSettings();
            loaded.CustomDataDirectory = (loaded.CustomDataDirectory ?? "").Trim();
            loaded.MaxRollingBackups = Math.Clamp(loaded.MaxRollingBackups <= 0 ? DefaultMaxRollingBackups : loaded.MaxRollingBackups, 1, 20);
            loaded.AuditionVolume = double.IsFinite(loaded.AuditionVolume) ? Math.Clamp(loaded.AuditionVolume, 0.0, 1.0) : 0.78;
            loaded.BackingVolume = double.IsFinite(loaded.BackingVolume) ? Math.Clamp(loaded.BackingVolume, 0.0, 1.0) : 0.88;
            loaded.MetronomeVolume = double.IsFinite(loaded.MetronomeVolume) ? Math.Clamp(loaded.MetronomeVolume, 0.0, 1.0) : 0.85;
            return loaded;
        }
        catch
        {
            return new AppSettings();
        }
    }

    private static void SaveSettings(AppSettings settings)
    {
        Directory.CreateDirectory(DefaultDataDirectory);
        var json = JsonSerializer.Serialize(settings, JsonOptions);
        var tempPath = SettingsPath + ".tmp";
        try
        {
            File.WriteAllText(tempPath, json);
            File.Move(tempPath, SettingsPath, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            File.WriteAllText(SettingsPath, json);
            try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
        }
    }

    public LibraryData Load()
    {
        MigratedFromLegacyJsonOnLastLoad = false;

        if (File.Exists(LibraryPath))
        {
            var loaded = SqliteLibraryRepository.LoadLibrary(LibraryPath);
            NormalizeLoadedLibrary(loaded, applyCustomChords: true);
            return loaded;
        }

        // Seamless one-time migration from legacy library.json -> stringnote.db (crash-safe atomic staging).
        // Never re-migrate an obsolete library.json if this data directory already migrated to SQLite in the past
        // (e.g. if a newer stringnote.db was quarantined by an older app version).
        if (File.Exists(LegacyJsonLibraryPath) && !HasPreviousSqliteMigrationOrBackup())
        {
            var legacy = LoadFromJsonFile(LegacyJsonLibraryPath, applyCustomChords: true);
            try
            {
                Directory.CreateDirectory(BackupsDirectory);
                var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
                var archivePath = Path.Combine(BackupsDirectory, $"library-pre-sqlite-{stamp}.json");
                File.Copy(LegacyJsonLibraryPath, archivePath, overwrite: true);
            }
            catch
            {
                // Archive best-effort; never block migration
            }

            var stagingDb = LibraryPath + ".migrating";
            var finalStaging = LibraryPath + ".migrating.clean";
            try
            {
                if (File.Exists(stagingDb)) File.Delete(stagingDb);
                CleanupSqliteSidecars(stagingDb);
                if (File.Exists(finalStaging)) File.Delete(finalStaging);

                SqliteLibraryRepository.SaveFullLibrary(stagingDb, legacy);
                // Flatten WAL into a single self-contained SQLite file before atomic rename
                SqliteLibraryRepository.CreateOnlineBackup(stagingDb, finalStaging);
                CleanupSqliteSidecars(LibraryPath);
                File.Move(finalStaging, LibraryPath, overwrite: true);
            }
            catch
            {
                // Ensure no half-migrated stringnote.db blocks a clean retry on next launch
                try { if (File.Exists(finalStaging)) File.Delete(finalStaging); } catch { }
                throw;
            }
            finally
            {
                try { if (File.Exists(stagingDb)) File.Delete(stagingDb); } catch { }
                CleanupSqliteSidecars(stagingDb);
            }

            MigratedFromLegacyJsonOnLastLoad = true;
            return legacy;
        }

        var empty = new LibraryData();
        ChordCatalog.LoadCustomData(empty.CustomChordsByKey, empty.CustomChordShapes);
        return empty;
    }

    private bool HasPreviousSqliteMigrationOrBackup()
    {
        try
        {
            if (!Directory.Exists(BackupsDirectory))
                return false;
            return Directory.EnumerateFiles(BackupsDirectory, "library-pre-sqlite-*.json").Any() ||
                   Directory.EnumerateFiles(BackupsDirectory, "stringnote-*.db").Any();
        }
        catch
        {
            return false;
        }
    }

    public static LibraryData LoadLibraryBackup(string filePath)
    {
        if (!File.Exists(filePath))
            throw new FileNotFoundException("找不到指定的曲库备份文件。", filePath);

        if (SqliteLibraryRepository.IsSqliteFile(filePath))
        {
            var dbLib = SqliteLibraryRepository.LoadLibrary(filePath, readOnly: true);
            NormalizeLoadedLibrary(dbLib, applyCustomChords: false);
            return dbLib;
        }

        return LoadFromJsonFile(filePath, applyCustomChords: false);
    }

    /// <summary>
    /// Restores full library data from a backup file (.db or legacy .json), taking a safety snapshot first
    /// and also restoring <c>media_assets</c> + <c>audio_deck_tracks</c> when restoring from a SQLite backup.
    /// </summary>
    public (LibraryData Library, int RestoredBackingTrackCount) RestoreFromBackupFile(string backupFilePath, LibraryData preloadedBackup)
    {
        ArgumentNullException.ThrowIfNull(preloadedBackup);
        CreateManualSnapshot("before-restore");
        Save(preloadedBackup);
        var restoredTracks = SqliteLibraryRepository.IsSqliteFile(backupFilePath)
            ? SqliteLibraryRepository.RestoreAudioBindingsFromBackup(LibraryPath, backupFilePath)
            : 0;
        return (preloadedBackup, restoredTracks);
    }

    private static LibraryData LoadFromJsonFile(string filePath, bool applyCustomChords)
    {
        try
        {
            if (!File.Exists(filePath))
            {
                var empty = new LibraryData();
                if (applyCustomChords)
                    ChordCatalog.LoadCustomData(empty.CustomChordsByKey, empty.CustomChordShapes);
                return empty;
            }
            var raw = File.ReadAllText(filePath);
            var loaded = JsonSerializer.Deserialize<LibraryData>(raw, JsonOptions)
                         ?? throw new InvalidDataException("曲库文件内容为空或格式无效。");
            NormalizeLoadedLibrary(loaded, applyCustomChords);
            return loaded;
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        {
            throw new InvalidDataException($"曲谱库无法读取：{filePath}", ex);
        }
    }

    private static void NormalizeLoadedLibrary(LibraryData loaded, bool applyCustomChords)
    {
        loaded.Categories ??= [];
        loaded.Songs ??= [];
        loaded.CustomChordsByKey = new Dictionary<string, List<string>>(
            loaded.CustomChordsByKey ?? new Dictionary<string, List<string>>(),
            StringComparer.OrdinalIgnoreCase);
        loaded.CustomChordShapes ??= [];
        loaded.TheoryNotes ??= [];
        loaded.DrillBestBpms = new Dictionary<string, int>(
            loaded.DrillBestBpms ?? new Dictionary<string, int>(),
            StringComparer.OrdinalIgnoreCase);
        loaded.DrillBpmHistory = new Dictionary<string, List<DrillBpmHistoryEntry>>(
            loaded.DrillBpmHistory ?? new Dictionary<string, List<DrillBpmHistoryEntry>>(),
            StringComparer.OrdinalIgnoreCase);
        loaded.WorkoutLogs ??= [];
        loaded.CompletedTheoryLessons ??= [];
        loaded.EarStatsByMode = new Dictionary<string, EarModeStat>(
            loaded.EarStatsByMode ?? new Dictionary<string, EarModeStat>(),
            StringComparer.OrdinalIgnoreCase);

        if (applyCustomChords)
            ChordCatalog.LoadCustomData(loaded.CustomChordsByKey, loaded.CustomChordShapes);
        foreach (var song in loaded.Songs)
            NormalizeSong(song);
    }

    public static (string? FilePath, int? SongCount) PeekDirectoryLibrary(string directoryPath)
    {
        if (string.IsNullOrWhiteSpace(directoryPath))
            return (null, null);

        var dbPath = Path.Combine(directoryPath, "stringnote.db");
        var dbCount = PeekLibrarySongCount(dbPath);
        if (dbCount.HasValue)
            return (dbPath, dbCount);

        var jsonPath = Path.Combine(directoryPath, "library.json");
        var jsonCount = PeekLibrarySongCount(jsonPath);
        if (jsonCount.HasValue)
            return (jsonPath, jsonCount);

        return (null, null);
    }

    public static int? PeekLibrarySongCount(string libraryFilePath)
    {
        try
        {
            if (!File.Exists(libraryFilePath))
                return null;

            if (SqliteLibraryRepository.IsSqliteFile(libraryFilePath))
                return SqliteLibraryRepository.PeekSongCount(libraryFilePath);

            using var doc = JsonDocument.Parse(File.ReadAllText(libraryFilePath));
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return null;

            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                if (string.Equals(prop.Name, "Songs", StringComparison.OrdinalIgnoreCase) &&
                    prop.Value.ValueKind == JsonValueKind.Array)
                {
                    return prop.Value.GetArrayLength();
                }
            }
            return 0;
        }
        catch
        {
            return null;
        }
    }

    public void Save(LibraryData library)
    {
        var directory = Path.GetDirectoryName(LibraryPath)!;
        Directory.CreateDirectory(directory);
        TryCreateRollingBackup();
        SqliteLibraryRepository.SaveFullLibrary(LibraryPath, library);
    }

    /// <summary>
    /// Fast O(1) incremental single-song persistence (updates only 1 SQLite row + FTS5 entry).
    /// Falls back to full save if the SQLite database has not been initialized yet.
    /// </summary>
    public void SaveSong(SongModel song, LibraryData? fallbackLibrary = null, int sortOrder = -1)
    {
        Directory.CreateDirectory(DataDirectory);
        if (!File.Exists(LibraryPath))
        {
            if (fallbackLibrary is not null)
                Save(fallbackLibrary);
            else
                SqliteLibraryRepository.UpsertSong(LibraryPath, song, sortOrder);
            return;
        }

        TryCreateRollingBackup();
        SqliteLibraryRepository.UpsertSong(LibraryPath, song, sortOrder);
    }

    public void DeleteSong(string songId)
    {
        if (!File.Exists(LibraryPath)) return;
        SqliteLibraryRepository.DeleteSong(LibraryPath, songId);
    }

    public void SaveEarStats(LibraryData library)
    {
        Directory.CreateDirectory(DataDirectory);
        if (!File.Exists(LibraryPath))
        {
            Save(library);
            return;
        }
        SqliteLibraryRepository.SaveEarStats(LibraryPath, library);
    }

    public List<string> SearchSongIds(string query, int limit = 200) =>
        SqliteLibraryRepository.SearchSongIds(LibraryPath, query, limit);

    public void ExportSqliteSnapshot(string destinationPath)
    {
        if (!File.Exists(LibraryPath))
            throw new FileNotFoundException("当前尚未生成 SQLite 数据库文件。", LibraryPath);
        SqliteLibraryRepository.CreateOnlineBackup(LibraryPath, destinationPath);
    }

    public static string CrashLogPath =>
        Path.Combine(DefaultDataDirectory, "logs", "crash.log");

    public string? QuarantineCorruptedLibrary()
    {
        SqliteConnection.ClearAllPools();
        var targetPath = File.Exists(LibraryPath)
            ? LibraryPath
            : (File.Exists(LegacyJsonLibraryPath) ? LegacyJsonLibraryPath : null);
        if (targetPath is null)
            return null;

        var isDb = string.Equals(Path.GetExtension(targetPath), ".db", StringComparison.OrdinalIgnoreCase);
        var directory = Path.GetDirectoryName(targetPath)!;
        var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        var dest = Path.Combine(directory, isDb
            ? $"stringnote.corrupted-{stamp}.db"
            : $"library.corrupted-{stamp}.json");

        try
        {
            File.Move(targetPath, dest, overwrite: true);
            if (isDb)
                MoveSqliteSidecars(targetPath, dest);
            return dest;
        }
        catch
        {
            try
            {
                File.Copy(targetPath, dest, overwrite: true);
                if (isDb)
                    CopyThenCleanSqliteSidecars(targetPath, dest);
                try { File.Delete(targetPath); } catch { }
                return dest;
            }
            catch
            {
                return null;
            }
        }
    }

    private static void MoveSqliteSidecars(string srcDbPath, string dstDbPath)
    {
        foreach (var suffix in new[] { "-wal", "-shm" })
        {
            var src = srcDbPath + suffix;
            var dst = dstDbPath + suffix;
            try
            {
                if (File.Exists(src))
                    File.Move(src, dst, overwrite: true);
            }
            catch { }
        }
    }

    private static void CopyThenCleanSqliteSidecars(string srcDbPath, string dstDbPath)
    {
        foreach (var suffix in new[] { "-wal", "-shm" })
        {
            var src = srcDbPath + suffix;
            var dst = dstDbPath + suffix;
            try
            {
                if (File.Exists(src))
                {
                    File.Copy(src, dst, overwrite: true);
                    try { File.Delete(src); } catch { }
                }
            }
            catch { }
        }
    }

    private static void CleanupSqliteSidecars(string dbPath)
    {
        foreach (var suffix in new[] { "-wal", "-shm" })
        {
            var sidecar = dbPath + suffix;
            try { if (File.Exists(sidecar)) File.Delete(sidecar); } catch { }
        }
    }

    public static void AppendCrashLog(string source, Exception ex)
    {
        try
        {
            var logPath = CrashLogPath;
            var dir = Path.GetDirectoryName(logPath)!;
            Directory.CreateDirectory(dir);

            // Keep crash.log under ~512 KB to avoid unbounded growth
            if (File.Exists(logPath) && new FileInfo(logPath).Length > 512 * 1024)
            {
                var prevPath = logPath + ".1";
                try { File.Move(logPath, prevPath, overwrite: true); } catch { }
            }

            var entry = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [{source}] [v{UpdateService.CurrentVersion}]{Environment.NewLine}{ex}{Environment.NewLine}{new string('-', 60)}{Environment.NewLine}";
            File.AppendAllText(logPath, entry);
        }
        catch
        {
            // Logging must never throw a secondary exception
        }
    }

    public string? CreateManualSnapshot(string tag = "manual")
    {
        try
        {
            if (!File.Exists(LibraryPath))
                return null;

            Directory.CreateDirectory(BackupsDirectory);
            var safeTag = string.IsNullOrWhiteSpace(tag) ? "manual" : tag.Trim();
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            var dest = Path.Combine(BackupsDirectory, $"stringnote-{stamp}-{safeTag}.db");
            SqliteLibraryRepository.CreateOnlineBackup(LibraryPath, dest);
            PruneRollingBackups();
            return dest;
        }
        catch
        {
            return null;
        }
    }

    public IReadOnlyList<LibraryBackupInfo> ListRollingBackups()
    {
        try
        {
            if (!Directory.Exists(BackupsDirectory))
                return [];

            var dbFiles = Directory.GetFiles(BackupsDirectory, "stringnote-*.db");
            var legacyJsonFiles = Directory.GetFiles(BackupsDirectory, "library-*.json");

            return dbFiles.Concat(legacyJsonFiles)
                .Select(path =>
                {
                    var info = new FileInfo(path);
                    return new LibraryBackupInfo(
                        path,
                        info.Name,
                        info.LastWriteTime,
                        info.Length,
                        PeekLibrarySongCount(path));
                })
                .OrderByDescending(b => b.CreatedAt)
                .ToList();
        }
        catch
        {
            return [];
        }
    }

    private void TryCreateRollingBackup()
    {
        try
        {
            if (!File.Exists(LibraryPath) || !SqliteLibraryRepository.IsSqliteFile(LibraryPath))
                return;

            var nowUtc = DateTime.UtcNow;
            if (_lastAutoBackupUtc != DateTime.MinValue && (nowUtc - _lastAutoBackupUtc) < AutoBackupInterval)
                return;

            Directory.CreateDirectory(BackupsDirectory);
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            var backupPath = Path.Combine(BackupsDirectory, $"stringnote-{stamp}.db");
            SqliteLibraryRepository.CreateOnlineBackup(LibraryPath, backupPath);
            _lastAutoBackupUtc = nowUtc;
            PruneRollingBackups();
        }
        catch
        {
            // Never let backup housekeeping block normal saving.
        }
    }

    private static readonly System.Text.RegularExpressions.Regex UntaggedRollingDbRegex =
        new(@"^stringnote-\d{8}-\d{6}\.db$", System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Compiled);

    private void PruneRollingBackups()
    {
        try
        {
            if (!Directory.Exists(BackupsDirectory))
                return;

            var dirInfo = new DirectoryInfo(BackupsDirectory);
            var allDb = dirInfo.GetFiles("stringnote-*.db");

            // 1. Prune untagged periodic rolling backups strictly to MaxRollingBackups
            var rollingFiles = allDb
                .Where(f => UntaggedRollingDbRegex.IsMatch(f.Name))
                .Concat(dirInfo.GetFiles("library-*.json").Where(f => !f.Name.StartsWith("library-pre-sqlite-", StringComparison.OrdinalIgnoreCase)))
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .ToList();

            var keep = MaxRollingBackups;
            for (var i = keep; i < rollingFiles.Count; i++)
            {
                try { rollingFiles[i].Delete(); } catch { }
            }

            // 2. Keep tagged manual/safety snapshots (before-restore, before-overwrite, manual) in a separate pool (15)
            var safetyFiles = allDb
                .Where(f => !UntaggedRollingDbRegex.IsMatch(f.Name))
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .ToList();

            const int maxSafetySnapshots = 15;
            for (var i = maxSafetySnapshots; i < safetyFiles.Count; i++)
            {
                try { safetyFiles[i].Delete(); } catch { }
            }
        }
        catch
        {
            // Ignore cleanup errors
        }
    }

    public static void ExportLibraryBackup(LibraryData library, string path) =>
        File.WriteAllText(path, JsonSerializer.Serialize(library, JsonOptions));

    public static string SerializeSongSnapshot(SongModel song)
    {
        var savedAt = song.UpdatedAt;
        try
        {
            song.UpdatedAt = DateTime.MinValue;
            return JsonSerializer.Serialize(song, CompactJsonOptions);
        }
        finally
        {
            song.UpdatedAt = savedAt;
        }
    }

    public static SongModel? DeserializeSongSnapshot(string json)
    {
        var song = JsonSerializer.Deserialize<SongModel>(json, CompactJsonOptions);
        if (song is not null)
            NormalizeSong(song);
        return song;
    }

    public static void SaveSongProject(SongModel song, string path) =>
        File.WriteAllText(path, JsonSerializer.Serialize(song, JsonOptions));

    public static SongModel LoadSongProject(string path)
    {
        var song = JsonSerializer.Deserialize<SongModel>(File.ReadAllText(path), JsonOptions)
                   ?? throw new InvalidDataException("曲谱项目文件为空或格式不正确。");
        NormalizeSong(song);
        return song;
    }

    public static void SaveTabSection(TabSection section, string path) =>
        File.WriteAllText(path, JsonSerializer.Serialize(section, JsonOptions));

    public static TabSection LoadTabSection(string path)
    {
        var section = JsonSerializer.Deserialize<TabSection>(File.ReadAllText(path), JsonOptions)
                      ?? throw new InvalidDataException("六线谱片段文件为空或格式不正确。");
        NormalizeSong(new SongModel { TabSections = [section] });
        section.Id = Guid.NewGuid().ToString("N");
        return section;
    }

    public static void NormalizeSong(SongModel song)
    {
        song.Id = string.IsNullOrWhiteSpace(song.Id) ? Guid.NewGuid().ToString("N") : song.Id.Trim();
        song.Title = string.IsNullOrWhiteSpace(song.Title) ? "未命名歌曲" : song.Title.Trim();
        song.Artist = (song.Artist ?? "").Trim();
        song.OriginalKey = string.IsNullOrWhiteSpace(song.OriginalKey) ? "C" : song.OriginalKey.Trim();
        song.SelectedKey = string.IsNullOrWhiteSpace(song.SelectedKey) ? "C" : song.SelectedKey.Trim();
        song.Capo = (song.Capo ?? "").Trim();
        song.Category = (song.Category ?? "").Trim();
        song.ChordDisplayMode = song.ChordDisplayMode is "name" or "diagram" or "first-diagram" or "degree"
            ? song.ChordDisplayMode
            : "name";
        song.ColumnMode = Math.Clamp(song.ColumnMode, 0, 2);
        song.Bpm = song.Bpm <= 0 ? 0 : Math.Clamp(song.Bpm, 30, 240);
        song.Lines ??= [];
        for (var i = song.Lines.Count - 1; i >= 0; i--)
        {
            if (song.Lines[i] is null)
                song.Lines.RemoveAt(i);
        }
        foreach (var line in song.Lines)
        {
            line.Text ??= "";
            line.PartTitle = (line.PartTitle ?? "").Trim();
            line.RepeatCount = Math.Clamp(line.RepeatCount <= 0 ? 1 : line.RepeatCount, 1, 16);
            line.AltLyrics ??= [];
            line.Chords ??= [];
            line.Chords.RemoveAll(c => c is null);

            if (line.IsReferenceLine)
            {
                line.AltLyrics.Clear();
                line.Chords.Clear();
            }
            else
            {
                for (var i = 0; i < line.AltLyrics.Count; i++)
                    line.AltLyrics[i] = (line.AltLyrics[i] ?? "").Replace("\r", "", StringComparison.Ordinal).Replace("\n", "", StringComparison.Ordinal);

                while (line.AltLyrics.Count > 0 && string.IsNullOrWhiteSpace(line.AltLyrics[^1]))
                    line.AltLyrics.RemoveAt(line.AltLyrics.Count - 1);

                if (line.AltLyrics.Count > 0 && line.AltLyrics.All(string.IsNullOrWhiteSpace))
                    line.AltLyrics.Clear();
            }

            var length = line.Text.Length;
            foreach (var chord in line.Chords)
            {
                chord.Position = Math.Clamp(chord.Position, 0, length);
                chord.Name = ChordCatalog.NormalizeChordName(chord.Name);
                if (string.IsNullOrWhiteSpace(chord.ShapeId))
                    chord.ShapeId = ChordCatalog.ByName(chord.Name)?.Id ?? "";
            }
            if (line.Chords.Count > 1)
                line.Chords = line.Chords.OrderBy(c => c.Position).ThenBy(c => c.BeforeChar ? 0 : 1).ToList();
        }

        song.TabSections ??= [];
        for (var i = song.TabSections.Count - 1; i >= 0; i--)
        {
            if (song.TabSections[i] is null)
                song.TabSections.RemoveAt(i);
        }
        foreach (var section in song.TabSections)
        {
            section.Id = string.IsNullOrWhiteSpace(section.Id) ? Guid.NewGuid().ToString("N") : section.Id;
            section.Title = string.IsNullOrWhiteSpace(section.Title)
                ? section.Kind switch
                {
                    TabSectionKind.Intro => "前奏",
                    TabSectionKind.Outro => "尾奏",
                    _ => "间奏"
                }
                : section.Title.Trim();
            section.TimeSignature = string.IsNullOrWhiteSpace(section.TimeSignature) ? "4/4" : section.TimeSignature.Trim();
            if (!TabPainter.IsValidOpenStringMidi(section.OpenStringMidi))
                section.OpenStringMidi = null;
            section.ColumnsPerBar = Math.Clamp(section.ColumnsPerBar <= 0 ? 8 : section.ColumnsPerBar, 4, TabSection.MaxColumnsPerBar);
            section.InsertAfterLineIndex = section.Kind switch
            {
                TabSectionKind.Intro => -1,
                TabSectionKind.Outro => song.Lines.Count > 0 ? song.Lines.Count - 1 : -1,
                _ => song.Lines.Count > 0 ? Math.Clamp(section.InsertAfterLineIndex, 0, song.Lines.Count - 1) : -1
            };

            section.Bars ??= [];
            foreach (var bar in section.Bars)
            {
                bar.Marker = string.IsNullOrWhiteSpace(bar.Marker) ? null : bar.Marker.Trim();
                bar.TimeSignature = TabPainter.TryParseTimeSignature(bar.TimeSignature, out var numerator, out var denominator)
                    ? $"{numerator}/{denominator}" : null;
                var nominalTicks = TabBar.TicksPerQuarter * TabPainter.GetQuarterBeatsPerBar(bar.TimeSignature ?? section.TimeSignature);
                if (bar.PickupTicks is <= 0 || bar.PickupTicks >= nominalTicks)
                    bar.PickupTicks = null;
                bar.ColumnCount = Math.Clamp(bar.ColumnCount <= 0 ? section.ColumnsPerBar : bar.ColumnCount, 1, TabSection.MaxColumnsPerBar);
                bar.RepeatCount = Math.Clamp(bar.RepeatCount <= 1 ? 2 : bar.RepeatCount, 2, 16);
                bar.AlternateEnding = Math.Clamp(bar.AlternateEnding, 0, 4);
                bar.Notes ??= [];
                bar.Notes = bar.Notes
                    .Where(n => n.StringIndex is >= 0 and <= 5 && n.Column >= 0 && n.Column < bar.ColumnCount && !string.IsNullOrWhiteSpace(n.Fret))
                    .GroupBy(n => (n.Column, n.StringIndex))
                    .Select(g =>
                    {
                        var last = g.Last();
                        last.Fret = last.Fret.Trim();
                        last.GraceFret = (last.GraceFret ?? "").Trim();
                        last.BendCurve = last.BendCurve?.Where(point =>
                            point.Position is >= 0 and <= 1 && double.IsFinite(point.Semitones))
                            .OrderBy(point => point.Position).Take(64).ToArray();
                        if (last.BendCurve is { Length: 0 })
                            last.BendCurve = null;
                        if (string.IsNullOrEmpty(last.GraceFret))
                            last.GraceLink = TabLinkKind.None;
                        return last;
                    })
                    .ToList();

                bar.ChordMarks ??= [];
                bar.ChordMarks = bar.ChordMarks
                    .Where(m => m.Column >= 0 && m.Column < bar.ColumnCount && !string.IsNullOrWhiteSpace(m.Text))
                    .GroupBy(m => m.Column)
                    .Select(g =>
                    {
                        var last = g.Last();
                        last.Text = last.Text.Trim();
                        return last;
                    })
                    .ToList();

                bar.ColumnMetas ??= [];
                bar.ColumnMetas = bar.ColumnMetas
                    .Where(m => m.Column >= 0 && m.Column < bar.ColumnCount)
                    .GroupBy(m => m.Column)
                    .Select(g => g.Last())
                    .Where(m => m.Duration != TabDuration.Auto || m.Dotted || m.IsRest || m.Strum != TabStrumKind.None || m.PalmMute || m.LetRing || m.Accent || m.TupletGroup > 0)
                    .OrderBy(m => m.Column)
                    .ToList();
            }
        }
    }
}
