using System.Collections.ObjectModel;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Data.Sqlite;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Local SQLite structured persistence engine for StringNote (stringnote.db, WAL mode).
/// - Relational indexed tables for songs, categories, custom chords, theory notes,
///   practice drills, ear training stats, managed media assets, and real-song audio deck bookmarks.
/// - FTS5 full-text index across song title, artist, lyrics, and chords for instant search at 10,000+ songs.
/// - Supports O(1) incremental single-song upsert/delete, atomic full-library transactions,
///   and WAL-safe online snapshots via VACUUM INTO.
/// </summary>
public static class SqliteLibraryRepository
{
    public const int CurrentSchemaVersion = 1;

    private static readonly byte[] SqliteMagicHeader = Encoding.ASCII.GetBytes("SQLite format 3\0");

    private static readonly JsonSerializerOptions CompactJsonOptions = new()
    {
        WriteIndented = false,
        PropertyNameCaseInsensitive = true,
        Converters = { new LenientJsonStringEnumConverterFactory() }
    };

    /// <summary>
    /// Forward-compatible enum converter: reads both string names and integer values,
    /// and gracefully falls back to <c>default(TEnum)</c> if a newer StringNote version introduced an unknown enum member.
    /// </summary>
    private sealed class LenientJsonStringEnumConverterFactory : JsonConverterFactory
    {
        public override bool CanConvert(Type typeToConvert) => typeToConvert.IsEnum;

        public override JsonConverter CreateConverter(Type typeToConvert, JsonSerializerOptions options) =>
            (JsonConverter)Activator.CreateInstance(typeof(LenientEnumConverter<>).MakeGenericType(typeToConvert))!;

        private sealed class LenientEnumConverter<TEnum> : JsonConverter<TEnum> where TEnum : struct, Enum
        {
            public override TEnum Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
            {
                if (reader.TokenType == JsonTokenType.String)
                {
                    var text = reader.GetString();
                    if (!string.IsNullOrWhiteSpace(text) && Enum.TryParse<TEnum>(text, ignoreCase: true, out var parsed))
                        return parsed;
                    return default;
                }
                if (reader.TokenType == JsonTokenType.Number && reader.TryGetInt32(out var num))
                    return (TEnum)Enum.ToObject(typeof(TEnum), num);
                return default;
            }

            public override void Write(Utf8JsonWriter writer, TEnum value, JsonSerializerOptions options) =>
                writer.WriteStringValue(value.ToString());
        }
    }

    private sealed class SongContentPayload
    {
        public List<LyricLine> Lines { get; set; } = [];
        public List<TabSection> TabSections { get; set; } = [];
    }

    private sealed class TheoryNoteFlagsPayload
    {
        public bool ShowCaged { get; set; } = true;
        public string ActiveCagedFilter { get; set; } = "ALL";
        public bool ShowThreeNps { get; set; }
        public int ActiveThreeNpsPosition { get; set; }
        public bool ShowCapsules { get; set; }
        public string HighlightChord { get; set; } = "";
    }

    public static bool IsSqliteFile(string filePath)
    {
        try
        {
            if (!File.Exists(filePath)) return false;
            var info = new FileInfo(filePath);
            if (info.Length < SqliteMagicHeader.Length) return false;

            Span<byte> header = stackalloc byte[16];
            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            var read = fs.Read(header);
            return read == 16 && header.SequenceEqual(SqliteMagicHeader);
        }
        catch
        {
            return false;
        }
    }

    public static SqliteConnection OpenConnection(string dbPath, bool readOnly = false)
    {
        var dir = Path.GetDirectoryName(dbPath);
        if (!readOnly && !string.IsNullOrWhiteSpace(dir))
            Directory.CreateDirectory(dir);

        var csb = new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = readOnly ? SqliteOpenMode.ReadOnly : SqliteOpenMode.ReadWriteCreate,
            Pooling = false
        };

        var conn = new SqliteConnection(csb.ToString());
        conn.Open();

        using var pragma = conn.CreateCommand();
        pragma.CommandText = readOnly
            ? "PRAGMA busy_timeout=5000;"
            : "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;";
        pragma.ExecuteNonQuery();

        return conn;
    }

    public static void EnsureSchema(SqliteConnection conn)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            CREATE TABLE IF NOT EXISTS schema_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS songs (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                original_key TEXT NOT NULL,
                selected_key TEXT NOT NULL,
                capo TEXT NOT NULL,
                bpm INTEGER NOT NULL,
                category TEXT NOT NULL,
                favorite INTEGER NOT NULL,
                chord_display_mode TEXT NOT NULL,
                column_mode INTEGER NOT NULL,
                show_chord_guide INTEGER NOT NULL,
                show_tab_sections INTEGER NOT NULL,
                updated_at TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                content_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_songs_sort ON songs(sort_order, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_songs_category ON songs(category);
            CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title);

            CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
                song_id UNINDEXED,
                title,
                artist,
                lyrics,
                chords
            );

            CREATE TABLE IF NOT EXISTS categories (
                name TEXT PRIMARY KEY,
                sort_order INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS custom_chords_by_key (
                key_name TEXT NOT NULL,
                chord_name TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                PRIMARY KEY (key_name, chord_name)
            );

            CREATE TABLE IF NOT EXISTS custom_chord_shapes (
                name TEXT PRIMARY KEY,
                base_fret INTEGER NOT NULL,
                frets_json TEXT NOT NULL,
                fingers_json TEXT NOT NULL,
                label TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS theory_notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                tag TEXT NOT NULL,
                content TEXT NOT NULL,
                tonic_pitch INTEGER NOT NULL,
                scale_id TEXT NOT NULL,
                tuning_id TEXT NOT NULL,
                capo INTEGER NOT NULL,
                flags_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS completed_theory_lessons (
                lesson_id TEXT PRIMARY KEY
            );

            CREATE TABLE IF NOT EXISTS drill_best_bpms (
                drill_id TEXT PRIMARY KEY,
                best_bpm INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS drill_bpm_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                drill_id TEXT NOT NULL,
                recorded_at TEXT NOT NULL,
                bpm INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_drill_history_id ON drill_bpm_history(drill_id);

            CREATE TABLE IF NOT EXISTS workout_logs (
                date_key TEXT PRIMARY KEY,
                minutes INTEGER NOT NULL,
                completed_drills INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ear_meta (
                key TEXT PRIMARY KEY,
                int_value INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ear_stats_by_mode (
                mode TEXT PRIMARY KEY,
                correct_count INTEGER NOT NULL,
                attempt_count INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS media_assets (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                sha256 TEXT NOT NULL UNIQUE,
                original_name TEXT NOT NULL,
                relative_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                duration_sec REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audio_deck_tracks (
                id TEXT PRIMARY KEY,
                asset_id TEXT NOT NULL,
                song_id TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                loop_a_sec REAL,
                loop_b_sec REAL,
                speed_ratio REAL NOT NULL DEFAULT 1.0,
                detected_key TEXT NOT NULL DEFAULT '',
                user_key TEXT NOT NULL DEFAULT '',
                is_minor INTEGER NOT NULL DEFAULT 0,
                last_played_at TEXT NOT NULL,
                sync_offset_sec REAL NOT NULL DEFAULT 0,
                base_bpm INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (asset_id) REFERENCES media_assets(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_deck_tracks_last_played ON audio_deck_tracks(last_played_at DESC);
            """;
        cmd.ExecuteNonQuery();

        EnsureColumnExists(conn, "audio_deck_tracks", "sync_offset_sec", "REAL NOT NULL DEFAULT 0");
        EnsureColumnExists(conn, "audio_deck_tracks", "base_bpm", "INTEGER NOT NULL DEFAULT 0");

        using var checkCmd = conn.CreateCommand();
        checkCmd.CommandText = "SELECT value FROM schema_meta WHERE key = 'schema_version';";
        var existingRaw = checkCmd.ExecuteScalar() as string;
        if (int.TryParse(existingRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var existingVer))
        {
            if (existingVer > CurrentSchemaVersion)
                throw new InvalidDataException($"当前曲库由更新版本的弦笺创建（Schema v{existingVer} > v{CurrentSchemaVersion}），请升级弦笺后再打开。");
        }
        else
        {
            using var insertVer = conn.CreateCommand();
            insertVer.CommandText = "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('schema_version', $ver);";
            insertVer.Parameters.AddWithValue("$ver", CurrentSchemaVersion.ToString(CultureInfo.InvariantCulture));
            insertVer.ExecuteNonQuery();
        }
    }

    private static bool TableExists(SqliteConnection conn, string tableName)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = $name LIMIT 1;";
        cmd.Parameters.AddWithValue("$name", tableName);
        return cmd.ExecuteScalar() is not null;
    }

    private static void EnsureColumnExists(SqliteConnection conn, string tableName, string columnName, string columnDef)
    {
        using var check = conn.CreateCommand();
        check.CommandText = $"PRAGMA table_info({tableName});";
        using var reader = check.ExecuteReader();
        while (reader.Read())
        {
            if (string.Equals(reader.GetString(1), columnName, StringComparison.OrdinalIgnoreCase))
                return;
        }
        reader.Close();

        using var alter = conn.CreateCommand();
        alter.CommandText = $"ALTER TABLE {tableName} ADD COLUMN {columnName} {columnDef};";
        alter.ExecuteNonQuery();
    }

    public static LibraryData LoadLibrary(string dbPath, bool readOnly = false)
    {
        if (!File.Exists(dbPath))
            return new LibraryData();

        if (!IsSqliteFile(dbPath))
            throw new InvalidDataException($"数据库文件已损坏或格式无效：{dbPath}");

        try
        {
            using var conn = OpenConnection(dbPath, readOnly: readOnly);
            if (!readOnly)
                EnsureSchema(conn);
            else if (!TableExists(conn, "songs"))
                throw new InvalidDataException($"数据库文件缺少核心曲库表：{dbPath}");

            var data = new LibraryData
            {
                Categories = [],
                Songs = []
            };

            // 1. Categories
            if (!readOnly || TableExists(conn, "categories"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT name FROM categories ORDER BY sort_order ASC, name ASC;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    data.Categories.Add(r.GetString(0));
            }
            if (data.Categories.Count == 0)
            {
                foreach (var def in LibraryData.DefaultCategories)
                    data.Categories.Add(def);
            }

            // 2. Songs
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT id, title, artist, original_key, selected_key, capo, bpm, category,
                           favorite, chord_display_mode, column_mode, show_chord_guide,
                           show_tab_sections, updated_at, content_json
                    FROM songs
                    ORDER BY sort_order ASC, updated_at DESC;
                    """;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    var payload = JsonSerializer.Deserialize<SongContentPayload>(r.GetString(14), CompactJsonOptions)
                                  ?? new SongContentPayload();
                    var song = new SongModel
                    {
                        Id = r.GetString(0),
                        Title = r.GetString(1),
                        Artist = r.GetString(2),
                        OriginalKey = r.GetString(3),
                        SelectedKey = r.GetString(4),
                        Capo = r.GetString(5),
                        Bpm = r.GetInt32(6),
                        Category = r.GetString(7),
                        Favorite = r.GetInt32(8) != 0,
                        ChordDisplayMode = r.GetString(9),
                        ColumnMode = r.GetInt32(10),
                        ShowChordGuide = r.GetInt32(11) != 0,
                        ShowTabSections = r.GetInt32(12) != 0,
                        UpdatedAt = ParseIsoDate(r.GetString(13)),
                        Lines = new ObservableCollection<LyricLine>(payload.Lines ?? []),
                        TabSections = new ObservableCollection<TabSection>(payload.TabSections ?? [])
                    };
                    LibraryStore.NormalizeSong(song);
                    data.Songs.Add(song);
                }
            }

            // 3. Custom chords by key
            if (!readOnly || TableExists(conn, "custom_chords_by_key"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT key_name, chord_name FROM custom_chords_by_key ORDER BY key_name ASC, sort_order ASC;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    var keyName = r.GetString(0);
                    var chordName = r.GetString(1);
                    if (!data.CustomChordsByKey.TryGetValue(keyName, out var list))
                    {
                        list = [];
                        data.CustomChordsByKey[keyName] = list;
                    }
                    list.Add(chordName);
                }
            }

            // 4. Custom chord shapes
            if (!readOnly || TableExists(conn, "custom_chord_shapes"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT name, base_fret, frets_json, fingers_json, label FROM custom_chord_shapes;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    data.CustomChordShapes.Add(new CustomChordDefinition
                    {
                        Name = r.GetString(0),
                        BaseFret = r.GetInt32(1),
                        Frets = JsonSerializer.Deserialize<int?[]>(r.GetString(2), CompactJsonOptions) ?? new int?[6],
                        Fingers = JsonSerializer.Deserialize<int[]>(r.GetString(3), CompactJsonOptions) ?? new int[6],
                        Label = r.GetString(4)
                    });
                }
            }

            // 5. Theory notes
            if (!readOnly || TableExists(conn, "theory_notes"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT id, title, tag, content, tonic_pitch, scale_id, tuning_id, capo, flags_json, updated_at
                    FROM theory_notes
                    ORDER BY updated_at DESC;
                    """;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    var flags = JsonSerializer.Deserialize<TheoryNoteFlagsPayload>(r.GetString(8), CompactJsonOptions)
                                ?? new TheoryNoteFlagsPayload();
                    data.TheoryNotes.Add(new TheoryNoteItem
                    {
                        Id = r.GetString(0),
                        Title = r.GetString(1),
                        Tag = r.GetString(2),
                        Content = r.GetString(3),
                        TonicPitch = r.GetInt32(4),
                        ScaleId = r.GetString(5),
                        TuningId = r.GetString(6),
                        Capo = r.GetInt32(7),
                        ShowCaged = flags.ShowCaged,
                        ActiveCagedFilter = flags.ActiveCagedFilter,
                        ShowThreeNps = flags.ShowThreeNps,
                        ActiveThreeNpsPosition = flags.ActiveThreeNpsPosition,
                        ShowCapsules = flags.ShowCapsules,
                        HighlightChord = flags.HighlightChord,
                        UpdatedAt = ParseIsoDate(r.GetString(9))
                    });
                }
            }

            // 6. Completed theory lessons
            if (!readOnly || TableExists(conn, "completed_theory_lessons"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT lesson_id FROM completed_theory_lessons;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    data.CompletedTheoryLessons.Add(r.GetString(0));
            }

            // 7. Drill best BPMs & history
            if (!readOnly || TableExists(conn, "drill_best_bpms"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT drill_id, best_bpm FROM drill_best_bpms;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    data.DrillBestBpms[r.GetString(0)] = r.GetInt32(1);
            }

            if (!readOnly || TableExists(conn, "drill_bpm_history"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT drill_id, recorded_at, bpm FROM drill_bpm_history ORDER BY id ASC;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    var drillId = r.GetString(0);
                    if (!data.DrillBpmHistory.TryGetValue(drillId, out var list))
                    {
                        list = [];
                        data.DrillBpmHistory[drillId] = list;
                    }
                    list.Add(new DrillBpmHistoryEntry
                    {
                        RecordedAt = ParseIsoDate(r.GetString(1)),
                        Bpm = r.GetInt32(2)
                    });
                }
            }

            // 8. Workout logs
            if (!readOnly || TableExists(conn, "workout_logs"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT date_key, minutes, completed_drills FROM workout_logs ORDER BY date_key ASC;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    data.WorkoutLogs.Add(new WorkoutLogEntry
                    {
                        DateKey = r.GetString(0),
                        Minutes = r.GetInt32(1),
                        CompletedDrills = r.GetInt32(2)
                    });
                }
            }

            // 9. Ear training totals & per-mode breakdown
            if (!readOnly || TableExists(conn, "ear_meta"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT key, int_value FROM ear_meta;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    var k = r.GetString(0);
                    var v = r.GetInt32(1);
                    if (k == "total_correct") data.EarTotalCorrect = v;
                    else if (k == "total_attempts") data.EarTotalAttempts = v;
                    else if (k == "best_streak") data.EarBestStreak = v;
                }
            }

            if (!readOnly || TableExists(conn, "ear_stats_by_mode"))
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT mode, correct_count, attempt_count FROM ear_stats_by_mode;";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    data.EarStatsByMode[r.GetString(0)] = new EarModeStat
                    {
                        Correct = r.GetInt32(1),
                        Attempts = r.GetInt32(2)
                    };
                }
            }

            return data;
        }
        catch (Exception ex) when (ex is SqliteException or IOException or JsonException or UnauthorizedAccessException)
        {
            var hint = ex is JsonException ? "（该曲库可能由更新版本的弦笺保存，请先升级软件后再试）" : "";
            throw new InvalidDataException($"SQLite 曲谱库无法读取：{dbPath}{hint}", ex);
        }
    }

    public static void SaveFullLibrary(string dbPath, LibraryData library)
    {
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);

        using var tx = conn.BeginTransaction();

        // Clear structured tables (deliberately preserving media_assets & audio_deck_tracks!)
        ExecuteNonQuery(conn, tx, """
            DELETE FROM songs;
            DELETE FROM songs_fts;
            DELETE FROM categories;
            DELETE FROM custom_chords_by_key;
            DELETE FROM custom_chord_shapes;
            DELETE FROM theory_notes;
            DELETE FROM completed_theory_lessons;
            DELETE FROM drill_best_bpms;
            DELETE FROM drill_bpm_history;
            DELETE FROM workout_logs;
            DELETE FROM ear_meta;
            DELETE FROM ear_stats_by_mode;
            """);

        // Categories
        var catOrder = 0;
        foreach (var cat in library.Categories.Where(c => !string.IsNullOrWhiteSpace(c)).Distinct(StringComparer.Ordinal))
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR REPLACE INTO categories(name, sort_order) VALUES ($name, $order);";
            cmd.Parameters.AddWithValue("$name", cat);
            cmd.Parameters.AddWithValue("$order", catOrder++);
            cmd.ExecuteNonQuery();
        }

        // Songs + FTS5 index
        for (var i = 0; i < library.Songs.Count; i++)
            UpsertSongInternal(conn, tx, library.Songs[i], i);

        // Custom chords by key
        foreach (var (keyName, chords) in library.CustomChordsByKey)
        {
            var idx = 0;
            foreach (var chordName in chords.Where(c => !string.IsNullOrWhiteSpace(c)).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = "INSERT OR REPLACE INTO custom_chords_by_key(key_name, chord_name, sort_order) VALUES ($k, $c, $o);";
                cmd.Parameters.AddWithValue("$k", keyName);
                cmd.Parameters.AddWithValue("$c", chordName);
                cmd.Parameters.AddWithValue("$o", idx++);
                cmd.ExecuteNonQuery();
            }
        }

        // Custom chord shapes
        foreach (var shape in library.CustomChordShapes.Where(s => !string.IsNullOrWhiteSpace(s.Name)))
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT OR REPLACE INTO custom_chord_shapes(name, base_fret, frets_json, fingers_json, label)
                VALUES ($name, $bf, $frets, $fingers, $label);
                """;
            cmd.Parameters.AddWithValue("$name", shape.Name);
            cmd.Parameters.AddWithValue("$bf", shape.BaseFret);
            cmd.Parameters.AddWithValue("$frets", JsonSerializer.Serialize(shape.Frets ?? new int?[6], CompactJsonOptions));
            cmd.Parameters.AddWithValue("$fingers", JsonSerializer.Serialize(shape.Fingers ?? new int[6], CompactJsonOptions));
            cmd.Parameters.AddWithValue("$label", shape.Label ?? "自定义和弦");
            cmd.ExecuteNonQuery();
        }

        // Theory notes
        foreach (var note in library.TheoryNotes)
        {
            var id = string.IsNullOrWhiteSpace(note.Id) ? Guid.NewGuid().ToString("N") : note.Id;
            var flags = new TheoryNoteFlagsPayload
            {
                ShowCaged = note.ShowCaged,
                ActiveCagedFilter = note.ActiveCagedFilter ?? "ALL",
                ShowThreeNps = note.ShowThreeNps,
                ActiveThreeNpsPosition = note.ActiveThreeNpsPosition,
                ShowCapsules = note.ShowCapsules,
                HighlightChord = note.HighlightChord ?? ""
            };
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT OR REPLACE INTO theory_notes
                    (id, title, tag, content, tonic_pitch, scale_id, tuning_id, capo, flags_json, updated_at)
                VALUES ($id, $title, $tag, $content, $tonic, $scale, $tuning, $capo, $flags, $updated);
                """;
            cmd.Parameters.AddWithValue("$id", id);
            cmd.Parameters.AddWithValue("$title", note.Title ?? "未命名乐理卡片");
            cmd.Parameters.AddWithValue("$tag", note.Tag ?? "CAGED");
            cmd.Parameters.AddWithValue("$content", note.Content ?? "");
            cmd.Parameters.AddWithValue("$tonic", note.TonicPitch);
            cmd.Parameters.AddWithValue("$scale", note.ScaleId ?? "major");
            cmd.Parameters.AddWithValue("$tuning", note.TuningId ?? "standard");
            cmd.Parameters.AddWithValue("$capo", note.Capo);
            cmd.Parameters.AddWithValue("$flags", JsonSerializer.Serialize(flags, CompactJsonOptions));
            cmd.Parameters.AddWithValue("$updated", FormatIsoDate(note.UpdatedAt));
            cmd.ExecuteNonQuery();
        }

        // Completed theory lessons
        foreach (var lessonId in library.CompletedTheoryLessons.Where(l => !string.IsNullOrWhiteSpace(l)).Distinct(StringComparer.Ordinal))
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR IGNORE INTO completed_theory_lessons(lesson_id) VALUES ($id);";
            cmd.Parameters.AddWithValue("$id", lessonId);
            cmd.ExecuteNonQuery();
        }

        // Drill best BPMs
        foreach (var (drillId, bpm) in library.DrillBestBpms)
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR REPLACE INTO drill_best_bpms(drill_id, best_bpm) VALUES ($id, $bpm);";
            cmd.Parameters.AddWithValue("$id", drillId);
            cmd.Parameters.AddWithValue("$bpm", bpm);
            cmd.ExecuteNonQuery();
        }

        // Drill BPM history
        foreach (var (drillId, entries) in library.DrillBpmHistory)
        {
            foreach (var entry in entries)
            {
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = "INSERT INTO drill_bpm_history(drill_id, recorded_at, bpm) VALUES ($id, $at, $bpm);";
                cmd.Parameters.AddWithValue("$id", drillId);
                cmd.Parameters.AddWithValue("$at", FormatIsoDate(entry.RecordedAt));
                cmd.Parameters.AddWithValue("$bpm", entry.Bpm);
                cmd.ExecuteNonQuery();
            }
        }

        // Workout logs
        foreach (var log in library.WorkoutLogs.Where(w => !string.IsNullOrWhiteSpace(w.DateKey)))
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR REPLACE INTO workout_logs(date_key, minutes, completed_drills) VALUES ($dk, $m, $c);";
            cmd.Parameters.AddWithValue("$dk", log.DateKey);
            cmd.Parameters.AddWithValue("$m", log.Minutes);
            cmd.Parameters.AddWithValue("$c", log.CompletedDrills);
            cmd.ExecuteNonQuery();
        }

        // Ear stats
        SaveEarStatsInternal(conn, tx, library);

        tx.Commit();
    }

    /// <summary>
    /// O(1) incremental single-song persistence (updates only 1 row in songs + its FTS5 entry).
    /// Scales effortlessly to 10,000+ songs without rewriting the whole library.
    /// </summary>
    public static void UpsertSong(string dbPath, SongModel song, int sortOrder = -1)
    {
        if (string.IsNullOrWhiteSpace(song.Id))
            song.Id = Guid.NewGuid().ToString("N");

        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var tx = conn.BeginTransaction();

        if (sortOrder < 0)
        {
            using var q = conn.CreateCommand();
            q.Transaction = tx;
            q.CommandText = "SELECT sort_order FROM songs WHERE id = $id;";
            q.Parameters.AddWithValue("$id", song.Id);
            var existing = q.ExecuteScalar();
            if (existing is long l)
                sortOrder = (int)l;
            else
            {
                using var maxCmd = conn.CreateCommand();
                maxCmd.Transaction = tx;
                maxCmd.CommandText = "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM songs;";
                sortOrder = Convert.ToInt32(maxCmd.ExecuteScalar(), CultureInfo.InvariantCulture);
            }
        }

        UpsertSongInternal(conn, tx, song, sortOrder);
        tx.Commit();
    }

    public static void DeleteSong(string dbPath, string songId)
    {
        if (string.IsNullOrWhiteSpace(songId) || !File.Exists(dbPath)) return;
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var tx = conn.BeginTransaction();

        using (var del = conn.CreateCommand())
        {
            del.Transaction = tx;
            del.CommandText = "DELETE FROM songs WHERE id = $id; DELETE FROM songs_fts WHERE song_id = $id;";
            del.Parameters.AddWithValue("$id", songId);
            del.ExecuteNonQuery();
        }
        tx.Commit();
    }

    public static void SaveEarStats(string dbPath, LibraryData library)
    {
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var tx = conn.BeginTransaction();
        SaveEarStatsInternal(conn, tx, library);
        tx.Commit();
    }

    public static List<string> SearchSongIds(string dbPath, string query, int limit = 200)
    {
        var ids = new List<string>();
        if (string.IsNullOrWhiteSpace(query) || !File.Exists(dbPath))
            return ids;

        using var conn = OpenConnection(dbPath, readOnly: true);
        var trimmed = query.Trim();

        // Try FTS5 prefix match first, fallback to LIKE for CJK substrings
        try
        {
            var ftsQuery = string.Join(" ", trimmed
                .Split(' ', StringSplitOptions.RemoveEmptyEntries)
                .Select(tok => $"\"{tok.Replace("\"", "\"\"")}\"*"));
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT song_id FROM songs_fts WHERE songs_fts MATCH $q LIMIT $lim;";
            cmd.Parameters.AddWithValue("$q", ftsQuery);
            cmd.Parameters.AddWithValue("$lim", limit);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                ids.Add(r.GetString(0));
        }
        catch
        {
            // Fallback below
        }

        if (ids.Count == 0)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                SELECT song_id FROM songs_fts
                WHERE title LIKE $like OR artist LIKE $like OR lyrics LIKE $like OR chords LIKE $like
                LIMIT $lim;
                """;
            cmd.Parameters.AddWithValue("$like", $"%{trimmed}%");
            cmd.Parameters.AddWithValue("$lim", limit);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                ids.Add(r.GetString(0));
        }

        return ids;
    }

    public static int? PeekSongCount(string dbPath)
    {
        if (!IsSqliteFile(dbPath)) return null;
        try
        {
            using var conn = OpenConnection(dbPath, readOnly: true);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM songs;";
            return Convert.ToInt32(cmd.ExecuteScalar(), CultureInfo.InvariantCulture);
        }
        catch
        {
            return null;
        }
    }

    public static void CreateOnlineBackup(string dbPath, string destPath)
    {
        var fullSrc = Path.GetFullPath(dbPath);
        var fullDst = Path.GetFullPath(destPath);
        if (string.Equals(fullSrc, fullDst, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("备份目标路径不能与当前活跃曲库文件相同，请选择其他文件名或目录。");

        var destDir = Path.GetDirectoryName(fullDst);
        if (!string.IsNullOrWhiteSpace(destDir))
            Directory.CreateDirectory(destDir);

        var tempDest = $"{fullDst}.{Guid.NewGuid():N}.tmp";
        try
        {
            using (var conn = OpenConnection(fullSrc, readOnly: false))
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "VACUUM INTO $dest;";
                cmd.Parameters.AddWithValue("$dest", tempDest);
                cmd.ExecuteNonQuery();
            }

            File.Move(tempDest, fullDst, overwrite: true);
        }
        catch
        {
            try { if (File.Exists(tempDest)) File.Delete(tempDest); } catch { }
            throw;
        }
    }

    /// <summary>
    /// Restores <c>media_assets</c> and <c>audio_deck_tracks</c> from a SQLite backup file into <paramref name="targetDbPath"/>
    /// so backing-track bindings, calibrated BaseBpm, SyncOffsetSec, and A-B loops survive full-library backup restores.
    /// </summary>
    public static int RestoreAudioBindingsFromBackup(string targetDbPath, string backupDbPath)
    {
        if (!File.Exists(backupDbPath) || !IsSqliteFile(backupDbPath))
            return 0;

        var backupAssets = ListAllMediaAssets(backupDbPath);
        var backupTracks = ListAudioDeckTracks(backupDbPath);

        if (backupAssets.Count == 0 && backupTracks.Count == 0)
            return 0;

        using var conn = OpenConnection(targetDbPath, readOnly: false);
        EnsureSchema(conn);

        foreach (var asset in backupAssets)
            UpsertMediaAsset(targetDbPath, asset);

        foreach (var track in backupTracks)
            UpsertAudioDeckTrack(targetDbPath, track);

        return backupTracks.Count;
    }

    // ─── Managed Media Assets & Real-Song Audio Deck Bookmarks ───────────────────

    public static MediaAssetRecord? FindMediaAssetBySha256(string dbPath, string sha256)
    {
        if (!File.Exists(dbPath) || string.IsNullOrWhiteSpace(sha256)) return null;
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);

        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            SELECT id, kind, sha256, original_name, relative_path, size_bytes, duration_sec, created_at
            FROM media_assets WHERE sha256 = $sha LIMIT 1;
            """;
        cmd.Parameters.AddWithValue("$sha", sha256);
        using var r = cmd.ExecuteReader();
        if (!r.Read()) return null;
        return new MediaAssetRecord(
            r.GetString(0),
            r.GetString(1),
            r.GetString(2),
            r.GetString(3),
            r.GetString(4),
            r.GetInt64(5),
            r.GetDouble(6),
            ParseIsoDate(r.GetString(7)));
    }

    public static void UpsertMediaAsset(string dbPath, MediaAssetRecord asset)
    {
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO media_assets(id, kind, sha256, original_name, relative_path, size_bytes, duration_sec, created_at)
            VALUES ($id, $kind, $sha, $orig, $rel, $size, $dur, $at)
            ON CONFLICT(sha256) DO UPDATE SET
                original_name = excluded.original_name,
                relative_path = excluded.relative_path,
                size_bytes = excluded.size_bytes,
                duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE media_assets.duration_sec END;
            """;
        cmd.Parameters.AddWithValue("$id", asset.Id);
        cmd.Parameters.AddWithValue("$kind", asset.Kind);
        cmd.Parameters.AddWithValue("$sha", asset.Sha256);
        cmd.Parameters.AddWithValue("$orig", asset.OriginalName);
        cmd.Parameters.AddWithValue("$rel", asset.RelativePath);
        cmd.Parameters.AddWithValue("$size", asset.SizeBytes);
        cmd.Parameters.AddWithValue("$dur", asset.DurationSec);
        cmd.Parameters.AddWithValue("$at", FormatIsoDate(asset.CreatedAt));
        cmd.ExecuteNonQuery();
    }

    public static List<MediaAssetRecord> ListAllMediaAssets(string dbPath)
    {
        var list = new List<MediaAssetRecord>();
        if (!File.Exists(dbPath)) return list;
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);

        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT id, kind, sha256, original_name, relative_path, size_bytes, duration_sec, created_at FROM media_assets;";
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            list.Add(new MediaAssetRecord(
                r.GetString(0),
                r.GetString(1),
                r.GetString(2),
                r.GetString(3),
                r.GetString(4),
                r.GetInt64(5),
                r.GetDouble(6),
                ParseIsoDate(r.GetString(7))));
        }
        return list;
    }

    public static List<AudioDeckTrackRecord> ListAudioDeckTracks(string dbPath)
    {
        var list = new List<AudioDeckTrackRecord>();
        if (!File.Exists(dbPath)) return list;
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);

        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            SELECT t.id, t.asset_id, t.song_id, t.title, t.loop_a_sec, t.loop_b_sec,
                   t.speed_ratio, t.detected_key, t.user_key, t.is_minor, t.last_played_at,
                   a.relative_path, a.size_bytes, t.sync_offset_sec, t.base_bpm
            FROM audio_deck_tracks t
            INNER JOIN media_assets a ON a.id = t.asset_id
            ORDER BY t.last_played_at DESC;
            """;
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            list.Add(new AudioDeckTrackRecord(
                Id: r.GetString(0),
                AssetId: r.GetString(1),
                SongId: r.GetString(2),
                Title: r.GetString(3),
                LoopASec: r.IsDBNull(4) ? null : r.GetDouble(4),
                LoopBSec: r.IsDBNull(5) ? null : r.GetDouble(5),
                SpeedRatio: r.GetDouble(6),
                DetectedKey: r.GetString(7),
                UserKey: r.GetString(8),
                IsMinor: r.GetInt32(9) != 0,
                LastPlayedAt: ParseIsoDate(r.GetString(10)),
                RelativePath: r.GetString(11),
                SizeBytes: r.GetInt64(12),
                SyncOffsetSec: r.IsDBNull(13) ? 0.0 : r.GetDouble(13),
                BaseBpm: r.IsDBNull(14) ? 0 : r.GetInt32(14)));
        }
        return list;
    }

    public static void UpsertAudioDeckTrack(string dbPath, AudioDeckTrackRecord track)
    {
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO audio_deck_tracks
                (id, asset_id, song_id, title, loop_a_sec, loop_b_sec, speed_ratio, detected_key, user_key, is_minor, last_played_at, sync_offset_sec, base_bpm)
            VALUES ($id, $assetId, $songId, $title, $la, $lb, $speed, $dKey, $uKey, $minor, $at, $syncOff, $baseBpm)
            ON CONFLICT(id) DO UPDATE SET
                song_id = excluded.song_id,
                title = excluded.title,
                loop_a_sec = excluded.loop_a_sec,
                loop_b_sec = excluded.loop_b_sec,
                speed_ratio = excluded.speed_ratio,
                detected_key = excluded.detected_key,
                user_key = excluded.user_key,
                is_minor = excluded.is_minor,
                last_played_at = excluded.last_played_at,
                sync_offset_sec = excluded.sync_offset_sec,
                base_bpm = excluded.base_bpm;
            """;
        cmd.Parameters.AddWithValue("$id", track.Id);
        cmd.Parameters.AddWithValue("$assetId", track.AssetId);
        cmd.Parameters.AddWithValue("$songId", track.SongId ?? "");
        cmd.Parameters.AddWithValue("$title", track.Title ?? "");
        cmd.Parameters.AddWithValue("$la", track.LoopASec.HasValue ? track.LoopASec.Value : DBNull.Value);
        cmd.Parameters.AddWithValue("$lb", track.LoopBSec.HasValue ? track.LoopBSec.Value : DBNull.Value);
        cmd.Parameters.AddWithValue("$speed", track.SpeedRatio);
        cmd.Parameters.AddWithValue("$dKey", track.DetectedKey ?? "");
        cmd.Parameters.AddWithValue("$uKey", track.UserKey ?? "");
        cmd.Parameters.AddWithValue("$minor", track.IsMinor ? 1 : 0);
        cmd.Parameters.AddWithValue("$at", FormatIsoDate(track.LastPlayedAt));
        cmd.Parameters.AddWithValue("$syncOff", double.IsFinite(track.SyncOffsetSec) ? Math.Max(0.0, track.SyncOffsetSec) : 0.0);
        cmd.Parameters.AddWithValue("$baseBpm", track.BaseBpm is >= 24 and <= 240 ? track.BaseBpm : 0);
        cmd.ExecuteNonQuery();
    }

    public static void DeleteAudioDeckTrack(string dbPath, string trackId)
    {
        if (!File.Exists(dbPath) || string.IsNullOrWhiteSpace(trackId)) return;
        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM audio_deck_tracks WHERE id = $id;";
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.ExecuteNonQuery();
    }

    public static List<MediaAssetRecord> DeleteUnreferencedMediaAssets(string dbPath)
    {
        var removed = new List<MediaAssetRecord>();
        if (!File.Exists(dbPath)) return removed;

        using var conn = OpenConnection(dbPath, readOnly: false);
        EnsureSchema(conn);
        using var tx = conn.BeginTransaction();

        using (var q = conn.CreateCommand())
        {
            q.Transaction = tx;
            q.CommandText = """
                SELECT a.id, a.kind, a.sha256, a.original_name, a.relative_path, a.size_bytes, a.duration_sec, a.created_at
                FROM media_assets a
                LEFT JOIN audio_deck_tracks t ON t.asset_id = a.id
                WHERE t.id IS NULL;
                """;
            using var r = q.ExecuteReader();
            while (r.Read())
            {
                removed.Add(new MediaAssetRecord(
                    r.GetString(0),
                    r.GetString(1),
                    r.GetString(2),
                    r.GetString(3),
                    r.GetString(4),
                    r.GetInt64(5),
                    r.GetDouble(6),
                    ParseIsoDate(r.GetString(7))));
            }
        }

        if (removed.Count > 0)
        {
            using var del = conn.CreateCommand();
            del.Transaction = tx;
            del.CommandText = """
                DELETE FROM media_assets
                WHERE id NOT IN (SELECT DISTINCT asset_id FROM audio_deck_tracks);
                """;
            del.ExecuteNonQuery();
        }

        tx.Commit();
        return removed;
    }

    // ─── Internal Helpers ────────────────────────────────────────────────────────

    private static void UpsertSongInternal(SqliteConnection conn, SqliteTransaction tx, SongModel song, int sortOrder)
    {
        if (string.IsNullOrWhiteSpace(song.Id))
            song.Id = Guid.NewGuid().ToString("N");

        var payload = new SongContentPayload
        {
            Lines = [.. song.Lines],
            TabSections = [.. song.TabSections]
        };

        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT OR REPLACE INTO songs (
                    id, title, artist, original_key, selected_key, capo, bpm, category,
                    favorite, chord_display_mode, column_mode, show_chord_guide,
                    show_tab_sections, updated_at, sort_order, content_json
                ) VALUES (
                    $id, $title, $artist, $okey, $skey, $capo, $bpm, $cat,
                    $fav, $cmode, $colmode, $guide, $tabs, $updated, $sort, $content
                );
                """;
            cmd.Parameters.AddWithValue("$id", song.Id);
            cmd.Parameters.AddWithValue("$title", song.Title ?? "未命名歌曲");
            cmd.Parameters.AddWithValue("$artist", song.Artist ?? "");
            cmd.Parameters.AddWithValue("$okey", song.OriginalKey ?? "");
            cmd.Parameters.AddWithValue("$skey", song.SelectedKey ?? "");
            cmd.Parameters.AddWithValue("$capo", song.Capo ?? "");
            cmd.Parameters.AddWithValue("$bpm", song.Bpm);
            cmd.Parameters.AddWithValue("$cat", song.Category ?? "未分类");
            cmd.Parameters.AddWithValue("$fav", song.Favorite ? 1 : 0);
            cmd.Parameters.AddWithValue("$cmode", song.ChordDisplayMode ?? "name");
            cmd.Parameters.AddWithValue("$colmode", song.ColumnMode);
            cmd.Parameters.AddWithValue("$guide", song.ShowChordGuide ? 1 : 0);
            cmd.Parameters.AddWithValue("$tabs", song.ShowTabSections ? 1 : 0);
            cmd.Parameters.AddWithValue("$updated", FormatIsoDate(song.UpdatedAt));
            cmd.Parameters.AddWithValue("$sort", sortOrder);
            cmd.Parameters.AddWithValue("$content", JsonSerializer.Serialize(payload, CompactJsonOptions));
            cmd.ExecuteNonQuery();
        }

        // Update FTS5 index for this song
        var lyricsText = string.Join(" ", song.Lines.Select(l => l.Text).Where(t => !string.IsNullOrWhiteSpace(t)));
        var chordsText = string.Join(" ", song.Lines
            .SelectMany(l => l.Chords)
            .Select(c => c.Name)
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .Distinct(StringComparer.OrdinalIgnoreCase));

        using (var delFts = conn.CreateCommand())
        {
            delFts.Transaction = tx;
            delFts.CommandText = "DELETE FROM songs_fts WHERE song_id = $id;";
            delFts.Parameters.AddWithValue("$id", song.Id);
            delFts.ExecuteNonQuery();
        }
        using (var insFts = conn.CreateCommand())
        {
            insFts.Transaction = tx;
            insFts.CommandText = "INSERT INTO songs_fts(song_id, title, artist, lyrics, chords) VALUES ($id, $title, $artist, $lyrics, $chords);";
            insFts.Parameters.AddWithValue("$id", song.Id);
            insFts.Parameters.AddWithValue("$title", song.Title ?? "");
            insFts.Parameters.AddWithValue("$artist", song.Artist ?? "");
            insFts.Parameters.AddWithValue("$lyrics", lyricsText);
            insFts.Parameters.AddWithValue("$chords", chordsText);
            insFts.ExecuteNonQuery();
        }
    }

    private static void SaveEarStatsInternal(SqliteConnection conn, SqliteTransaction tx, LibraryData library)
    {
        ExecuteNonQuery(conn, tx, "DELETE FROM ear_meta; DELETE FROM ear_stats_by_mode;");

        foreach (var (k, v) in new[]
        {
            ("total_correct", library.EarTotalCorrect),
            ("total_attempts", library.EarTotalAttempts),
            ("best_streak", library.EarBestStreak)
        })
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR REPLACE INTO ear_meta(key, int_value) VALUES ($k, $v);";
            cmd.Parameters.AddWithValue("$k", k);
            cmd.Parameters.AddWithValue("$v", v);
            cmd.ExecuteNonQuery();
        }

        foreach (var (mode, stat) in library.EarStatsByMode)
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT OR REPLACE INTO ear_stats_by_mode(mode, correct_count, attempt_count) VALUES ($m, $c, $a);";
            cmd.Parameters.AddWithValue("$m", mode);
            cmd.Parameters.AddWithValue("$c", stat.Correct);
            cmd.Parameters.AddWithValue("$a", stat.Attempts);
            cmd.ExecuteNonQuery();
        }
    }

    private static void ExecuteNonQuery(SqliteConnection conn, SqliteTransaction tx, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static string FormatIsoDate(DateTime dt) =>
        dt.ToString("O", CultureInfo.InvariantCulture);

    private static DateTime ParseIsoDate(string text) =>
        DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var dt)
            ? dt
            : DateTime.Now;
}
