use crate::{
    DrillProgress, Library, NotebookCard, Result,
    legacy::{read_legacy_drill_log, read_legacy_theory_notes},
};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use stringnote_score::decode_json;
use tempfile::tempdir;

const MAX_LEGACY_SETTINGS_BYTES: u64 = 1024 * 1024;
const MAX_LEGACY_DB_BYTES: u64 = 128 * 1024 * 1024;

pub struct PreparedLegacyMigration {
    pub source_dir: PathBuf,
    pub is_sqlite: bool,
    pub snapshot: Vec<u8>,
    pub preferences: Option<LegacyPreferences>,
    pub durations: HashMap<String, f64>,
}

fn read_limited_file(path: &Path, max_bytes: u64, label: &str) -> Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(format!("{label}不是普通文件。").into());
    }
    let file = fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!("{label}超过大小上限。").into());
    }
    Ok(bytes)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPreferences {
    pub audition_volume: Option<f64>,
    pub backing_volume: Option<f64>,
    pub metronome_volume: Option<f64>,
    pub enable_guitar_tone_shaping: Option<bool>,
    pub auto_metronome_on_tab_preview: Option<bool>,
    pub minimize_to_tray_on_close: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyLibraryDetection {
    pub directory: String,
    pub is_custom_directory: bool,
    pub has_sqlite: bool,
    pub song_count: usize,
    pub backing_count: usize,
    pub has_drill_log: bool,
    pub has_notebook: bool,
    pub preferences: Option<LegacyPreferences>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationReport {
    pub directory: String,
    pub songs_added: usize,
    pub songs_skipped: usize,
    pub backings_bound: usize,
    pub deck_tracks_added: usize,
    pub drill_entries_merged: usize,
    pub notebook_cards_merged: usize,
    pub warnings: Vec<String>,
    pub preferences: Option<LegacyPreferences>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct WpfSettingsFile {
    #[serde(alias = "CustomDataDirectory", alias = "customDataDirectory")]
    custom_data_directory: String,
    #[serde(alias = "EnableGuitarToneShaping", alias = "enableGuitarToneShaping")]
    enable_guitar_tone_shaping: Option<bool>,
    #[serde(alias = "AuditionVolume", alias = "auditionVolume")]
    audition_volume: Option<f64>,
    #[serde(alias = "BackingVolume", alias = "backingVolume")]
    backing_volume: Option<f64>,
    #[serde(alias = "MetronomeVolume", alias = "metronomeVolume")]
    metronome_volume: Option<f64>,
    #[serde(alias = "AutoMetronomeOnTabPreview", alias = "autoMetronomeOnTabPreview")]
    auto_metronome_on_tab_preview: Option<bool>,
    #[serde(alias = "MinimizeToTrayOnClose", alias = "minimizeToTrayOnClose")]
    minimize_to_tray_on_close: Option<bool>,
}

fn read_wpf_settings(default_wpf_dir: &Path) -> Option<(Option<PathBuf>, LegacyPreferences)> {
    let bytes = read_limited_file(
        &default_wpf_dir.join("settings.json"),
        MAX_LEGACY_SETTINGS_BYTES,
        "旧版配置文件",
    )
    .ok()?;
    let parsed: WpfSettingsFile = decode_json(&bytes).ok()?;
    let custom_dir = (!parsed.custom_data_directory.trim().is_empty())
        .then(|| PathBuf::from(parsed.custom_data_directory.trim()));
    let prefs = LegacyPreferences {
        audition_volume: parsed.audition_volume.map(|v| v.clamp(0.0, 1.0)),
        backing_volume: parsed.backing_volume.map(|v| v.clamp(0.0, 1.0)),
        metronome_volume: parsed.metronome_volume.map(|v| v.clamp(0.0, 1.0)),
        enable_guitar_tone_shaping: parsed.enable_guitar_tone_shaping,
        auto_metronome_on_tab_preview: parsed.auto_metronome_on_tab_preview,
        minimize_to_tray_on_close: parsed.minimize_to_tray_on_close,
    };
    Some((custom_dir, prefs))
}

// A read-only SQLite connection can still update the source WAL index. Instead,
// stream the files into a private directory and let SQLite rebuild its own -shm.
fn legacy_file_digest(path: &Path, copy_to: Option<&Path>) -> Result<Option<[u8; 32]>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !meta.is_file() {
        return Err("旧版曲库文件或日志不是普通文件。".into());
    }
    let mut source = fs::File::open(path)?;
    let mut copy = copy_to.map(fs::File::create).transpose()?;
    let mut digest = Sha256::new();
    let mut buffer = [0; 32 * 1024];
    let mut total = 0u64;
    loop {
        let count = source.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total = total.saturating_add(count as u64);
        if total > MAX_LEGACY_DB_BYTES {
            return Err("旧版曲库文件超过 128 MiB 上限。".into());
        }
        if let Some(file) = &mut copy {
            file.write_all(&buffer[..count])?;
        }
        digest.update(&buffer[..count]);
    }
    Ok(Some(digest.finalize().into()))
}

fn snapshot_sqlite_from_dir(dir: &Path) -> Result<Vec<u8>> {
    let stage = tempdir()?;
    let temp_db = stage.path().join("stringnote.db");
    let temp_wal = stage.path().join("stringnote.db-wal");
    let capture = |copy: bool| -> Result<_> {
        let journal = dir.join("stringnote.db-journal");
        if journal.try_exists()? && fs::metadata(journal)?.len() != 0 {
            return Err("旧版曲库仍有回滚日志，请先打开旧版并正常退出后重试。".into());
        }
        let db = legacy_file_digest(&dir.join("stringnote.db"), copy.then_some(&temp_db))?
            .ok_or("目录中未找到 stringnote.db。")?;
        let wal = legacy_file_digest(&dir.join("stringnote.db-wal"), copy.then_some(&temp_wal))?;
        Ok((db, wal))
    };
    // File lengths and last-write times may not change when an open WAL is reused.
    let files = capture(true)?;
    if files != capture(false)? {
        return Err("复制期间旧版曲库发生变化，请退出旧版弦笺后重试。".into());
    }

    let has_frames = files.1.is_some() && fs::metadata(&temp_wal)?.len() > 32;
    let conn = Connection::open_with_flags(&temp_db, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.pragma_update(None, "trusted_schema", false)?;
    let integrity: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
    if integrity != "ok" {
        return Err("旧版曲库完整性检查失败，已取消迁移。".into());
    }
    let (busy, frames, written): (i64, i64, i64) =
        conn.query_row("PRAGMA wal_checkpoint(FULL)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
    if busy != 0 || frames != written || (has_frames && frames <= 0) {
        return Err("旧版曲库日志未能完整合并，请退出旧版弦笺后重试。".into());
    }
    let mode: String = conn.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err("无法生成独立的旧版曲库副本。".into());
    }
    conn.close().map_err(|(_, error)| error)?;
    read_limited_file(&temp_db, MAX_LEGACY_DB_BYTES, "旧版曲库副本")
}

fn supplemental_data(bytes: &[u8]) -> (bool, bool) {
    let has_drill_log = read_legacy_drill_log(bytes).is_ok_and(|log| {
        !log.speeds.is_empty() || !log.bests.is_empty() || !log.days.is_empty()
    });
    let has_notebook = read_legacy_theory_notes(bytes).is_ok_and(|cards| !cards.is_empty());
    (has_drill_log, has_notebook)
}

fn inspect_directory(
    dir: &Path,
    is_custom_directory: bool,
    preferences: Option<LegacyPreferences>,
) -> Option<LegacyLibraryDetection> {
    if !dir.is_dir() {
        return None;
    }
    let db_path = dir.join("stringnote.db");
    if db_path.is_file() {
        let bytes = snapshot_sqlite_from_dir(dir).ok()?;
        let stage = tempdir().ok()?;
        let temp_db = stage.path().join("inspect.db");
        fs::write(&temp_db, &bytes).ok()?;
        let conn = Connection::open_with_flags(&temp_db, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        let table_exists = |name: &str| -> bool {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = ?1 AND type = 'table')",
                [name],
                |row| row.get(0),
            )
            .unwrap_or(false)
        };
        if !table_exists("songs") {
            return None;
        }
        let song_count: usize = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get::<_, i64>(0))
            .ok()
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0);
        let deck_count: usize = if table_exists("audio_deck_tracks") {
            conn.query_row("SELECT COUNT(*) FROM audio_deck_tracks", [], |row| row.get::<_, i64>(0))
                .ok()
                .and_then(|n| usize::try_from(n).ok())
                .unwrap_or(0)
        } else {
            0
        };
        let asset_count: usize = fs::read_dir(dir.join("assets").join("audio"))
            .ok()
            .map(|entries| entries.flatten().filter(|e| e.metadata().is_ok_and(|m| m.is_file())).count())
            .unwrap_or(0);
        let (has_drill_log, has_notebook) = supplemental_data(&bytes);
        if song_count == 0 && deck_count == 0 && !has_drill_log && !has_notebook {
            return None;
        }
        return Some(LegacyLibraryDetection {
            directory: dir.display().to_string(),
            is_custom_directory,
            has_sqlite: true,
            song_count,
            backing_count: asset_count.max(deck_count),
            has_drill_log,
            has_notebook,
            preferences,
        });
    }

    let json_path = dir.join("library.json");
    if json_path.is_file() {
        let bytes = read_limited_file(&json_path, MAX_LEGACY_DB_BYTES, "旧版 library.json").ok()?;
        let doc: serde_json::Value = decode_json(&bytes).ok()?;
        let song_count = doc
            .get("Songs")
            .or_else(|| doc.get("songs"))
            .and_then(serde_json::Value::as_array)?
            .len();
        let (has_drill_log, has_notebook) = supplemental_data(&bytes);
        if song_count == 0 && !has_drill_log && !has_notebook {
            return None;
        }
        return Some(LegacyLibraryDetection {
            directory: dir.display().to_string(),
            is_custom_directory,
            has_sqlite: false,
            song_count,
            backing_count: 0,
            has_drill_log,
            has_notebook,
            preferences,
        });
    }

    None
}

/// Detects a legacy .NET WPF StringNote library by checking:
/// 1. `CustomDataDirectory` inside `%LocalAppData%\Xianpu\settings.json`
/// 2. Default `%LocalAppData%\Xianpu`
pub fn detect_legacy_wpf_library_in(default_wpf_dir: &Path) -> Option<LegacyLibraryDetection> {
    let settings = read_wpf_settings(default_wpf_dir);
    let preferences = settings.as_ref().map(|(_, prefs)| prefs.clone());
    if let Some((Some(custom_dir), _)) = &settings
        && let Some(found) = inspect_directory(custom_dir, true, preferences.clone())
    {
        return Some(found);
    }
    inspect_directory(default_wpf_dir, false, preferences)
}

/// Reads and snapshots a legacy WPF directory (plus pre-probing audio durations)
/// without holding the `Library` mutex.
pub fn prepare_legacy_directory_migration(
    source_dir: &Path,
    default_wpf_dir: Option<&Path>,
    duration_for: impl Fn(&[u8]) -> Option<f64>,
) -> Result<PreparedLegacyMigration> {
    if !source_dir.is_dir() {
        return Err("所选旧版曲库目录不存在。".into());
    }
    let preferences = default_wpf_dir
        .and_then(read_wpf_settings)
        .map(|(_, prefs)| prefs)
        .or_else(|| read_wpf_settings(source_dir).map(|(_, prefs)| prefs));
    let (is_sqlite, snapshot) = if source_dir.join("stringnote.db").is_file() {
        (true, snapshot_sqlite_from_dir(source_dir)?)
    } else if source_dir.join("library.json").is_file() {
        (
            false,
            read_limited_file(
                &source_dir.join("library.json"),
                MAX_LEGACY_DB_BYTES,
                "旧版 library.json",
            )?,
        )
    } else {
        return Err("所选目录中未找到旧版 stringnote.db 或 library.json。".into());
    };
    let durations = if is_sqlite {
        crate::legacy_backing::probe_legacy_backing_durations(&snapshot, source_dir, &duration_for)
    } else {
        HashMap::new()
    };
    Ok(PreparedLegacyMigration {
        source_dir: source_dir.to_path_buf(),
        is_sqlite,
        snapshot,
        preferences,
        durations,
    })
}

impl Library {
    /// Performs a read-only, non-destructive full migration from a legacy WPF directory
    /// (songs, custom chords, managed audio/deck tracks, drill history, theory notebook).
    pub fn migrate_legacy_directory(
        &mut self,
        source_dir: &Path,
        default_wpf_dir: Option<&Path>,
        duration_for: impl Fn(&[u8]) -> Option<f64>,
    ) -> Result<LegacyMigrationReport> {
        self.ensure_writable()?;
        let prepared = prepare_legacy_directory_migration(source_dir, default_wpf_dir, &duration_for)?;
        self.apply_prepared_legacy_migration(prepared, duration_for)
    }

    pub fn apply_prepared_legacy_migration(
        &mut self,
        prepared: PreparedLegacyMigration,
        duration_for: impl Fn(&[u8]) -> Option<f64>,
    ) -> Result<LegacyMigrationReport> {
        self.ensure_writable()?;
        let mut report = LegacyMigrationReport {
            directory: prepared.source_dir.display().to_string(),
            songs_added: 0,
            songs_skipped: 0,
            backings_bound: 0,
            deck_tracks_added: 0,
            drill_entries_merged: 0,
            notebook_cards_merged: 0,
            warnings: Vec::new(),
            preferences: prepared.preferences,
        };

        let snapshot = prepared.snapshot;
        let imported = if prepared.is_sqlite {
            self.import_legacy_snapshot(&snapshot)?
        } else {
            self.import_legacy_json(&snapshot)?
        };
        report.songs_added = imported.added;
        report.songs_skipped = imported.skipped;

        // Scores have committed. Report optional failures separately so a retry can
        // merge missing records without replacing existing songs or local edits.
        if imported.backing_tracks > 0 {
            let durations = &prepared.durations;
            let cached_duration = |bytes: &[u8]| -> Option<f64> {
                let hash = crate::hex_digest(bytes);
                durations.get(&hash).copied().or_else(|| duration_for(bytes))
            };
            match self.import_legacy_backing(&snapshot, &prepared.source_dir, cached_duration) {
                Ok(backing) => {
                    report.backings_bound = backing.bound_ids.len();
                    report.deck_tracks_added = backing.independent_added;
                    if backing.unavailable > 0 {
                        report.warnings.push(format!("{} 份旧音频缺失或无法读取", backing.unavailable));
                    }
                    if backing.unmatched > 0 {
                        report.warnings.push(format!("{} 份伴奏未匹配到曲谱", backing.unmatched));
                    }
                }
                Err(error) => report.warnings.push(format!("伴奏和真歌未迁移：{error}")),
            }
        }
        match self.merge_legacy_drills(&snapshot) {
            Ok(count) => report.drill_entries_merged = count,
            Err(error) => report.warnings.push(format!("练功历史未迁移：{error}")),
        }
        match self.merge_legacy_notebook(&snapshot) {
            Ok(count) => report.notebook_cards_merged = count,
            Err(error) => report.warnings.push(format!("收集本未迁移：{error}")),
        }
        Ok(report)
    }

    fn merge_legacy_drills(&mut self, bytes: &[u8]) -> Result<usize> {
        let incoming = DrillProgress::from_legacy(read_legacy_drill_log(bytes)?);
        if incoming.len() == 0 {
            return Ok(0);
        }
        let before = self.drill_progress()?.len();
        Ok(self.merge_drill_progress(incoming)?.len().saturating_sub(before))
    }

    fn merge_legacy_notebook(&mut self, bytes: &[u8]) -> Result<usize> {
        let cards = legacy_values_to_notebook_cards(&read_legacy_theory_notes(bytes)?);
        if cards.is_empty() {
            return Ok(0);
        }
        let before = self.theory_notebook()?.len();
        Ok(self.merge_theory_notebook(cards)?.len().saturating_sub(before))
    }
}

fn legacy_values_to_notebook_cards(values: &[serde_json::Value]) -> Vec<NotebookCard> {
    const PITCH_NAMES: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
    let mut cards = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    for value in values {
        let Some(obj) = value.as_object() else { continue };
        let get = |pascal: &str, camel: &str| obj.get(pascal).or_else(|| obj.get(camel));
        let get_str = |pascal: &str, camel: &str| -> String {
            get(pascal, camel).and_then(|v| v.as_str()).unwrap_or("").to_string()
        };
        let get_i64 = |pascal: &str, camel: &str| -> i64 {
            get(pascal, camel).and_then(|v| v.as_i64()).unwrap_or(0)
        };
        let get_bool = |pascal: &str, camel: &str| -> Option<bool> {
            get(pascal, camel).and_then(|v| v.as_bool())
        };

        let root = get_i64("TonicPitch", "tonicPitch").clamp(0, 11) as usize;
        let capo = get_i64("Capo", "capo").clamp(0, 11);
        let scale_raw = get_str("ScaleId", "scaleId");
        let scale = if scale_raw.trim().is_empty() { "major" } else { scale_raw.trim() };
        let tuning_raw = get_str("TuningId", "tuningId");
        let tuning_id = if tuning_raw.trim().is_empty() { "standard" } else { tuning_raw.trim() };
        let caged = get_bool("ShowCaged", "showCaged").unwrap_or(true);
        let three = get_bool("ShowThreeNps", "showThreeNps").unwrap_or(false);
        let chord = get_str("HighlightChord", "highlightChord").trim().to_string();
        let caged_filter = get_str("ActiveCagedFilter", "activeCagedFilter").trim().to_ascii_uppercase();
        let nps = get_i64("ActiveThreeNpsPosition", "activeThreeNpsPosition").clamp(0, 7);
        let layer = if three {
            "3nps"
        } else if caged {
            "caged"
        } else if !chord.is_empty() {
            "chord"
        } else {
            "scale"
        };
        let position_id = if three && nps > 0 {
            (nps - 1).to_string()
        } else if caged && !three && matches!(caged_filter.as_str(), "C" | "A" | "G" | "E" | "D") {
            caged_filter
        } else {
            String::new()
        };
        let capsules = !three && get_bool("ShowCapsules", "showCapsules").unwrap_or(false);
        let snapshot = serde_json::json!({
            "tuningId": tuning_id,
            "root": root,
            "scale": scale,
            "layer": layer,
            "positionId": position_id,
            "capo": capo,
            "labels": "degree",
            "chord": if chord.is_empty() { "C" } else { chord.as_str() },
            "picked": [null, null, null, null, null, null],
            "shapeIndex": 0,
            "capsules": capsules,
        });

        let title_raw = get_str("Title", "title");
        let title = if title_raw.trim().is_empty() { "未命名乐理卡片".to_string() } else { title_raw.trim().to_string() };
        let tag_raw = get_str("Tag", "tag");
        let tag = if tag_raw.trim().is_empty() { "CAGED".to_string() } else { tag_raw.trim().to_string() };
        let body = get_str("Content", "content");
        let old_id = get_str("Id", "id").trim().to_ascii_lowercase();
        let id = if old_id.is_empty() {
            let payload = serde_json::json!([&title, &tag, &body, &snapshot]).to_string();
            let hex: String = Sha256::digest(payload.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
            format!("legacy-wpf:{hex}")
        } else {
            let candidate = format!("legacy-wpf:{old_id}");
            if candidate.len() > 256 {
                let hex: String = Sha256::digest(old_id.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
                format!("legacy-wpf:sha256:{hex}")
            } else {
                candidate
            }
        };
        if !seen_ids.insert(id.clone()) {
            continue;
        }
        let mut summary_parts = vec![format!("{} {}", PITCH_NAMES[root], scale)];
        if layer == "chord" && !chord.is_empty() {
            summary_parts.push(chord);
        }
        if capo > 0 {
            summary_parts.push(format!("Capo {capo}"));
        }
        cards.push(NotebookCard {
            id,
            title,
            tag,
            body,
            summary: summary_parts.join(" · "),
            snapshot,
        });
    }
    cards
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_committed_wal_without_changing_the_open_source() {
        let source = tempdir().unwrap();
        let db = source.path().join("stringnote.db");
        let wal = source.path().join("stringnote.db-wal");
        let writer = Connection::open(&db).unwrap();
        writer.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA wal_autocheckpoint=0;
             CREATE TABLE songs(title TEXT);
             PRAGMA wal_checkpoint(TRUNCATE);
             INSERT INTO songs VALUES ('committed');
             BEGIN;
             INSERT INTO songs VALUES ('not committed');",
        ).unwrap();
        let before = (fs::read(&db).unwrap(), fs::read(&wal).unwrap());
        assert!(before.1.len() > 32);
        let bytes = snapshot_sqlite_from_dir(source.path()).unwrap();
        assert_eq!(&bytes[18..20], &[1, 1]);
        assert_eq!(before, (fs::read(&db).unwrap(), fs::read(&wal).unwrap()));
        writer.execute_batch("ROLLBACK").unwrap();

        let (_file, snapshot) = crate::legacy::readonly_legacy_snapshot(&bytes, None).unwrap();
        let titles: String = snapshot.query_row(
            "SELECT group_concat(title) FROM songs", [], |row| row.get(0),
        ).unwrap();
        assert_eq!(titles, "committed");
    }

    #[test]
    fn refuses_unreadable_or_unusable_wal_instead_of_importing_a_stale_database() {
        let source = tempdir().unwrap();
        let db = source.path().join("stringnote.db");
        Connection::open(&db).unwrap().execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE songs(title TEXT);",
        ).unwrap();
        assert!(snapshot_sqlite_from_dir(source.path()).is_ok());
        let wal = source.path().join("stringnote.db-wal");
        fs::create_dir(&wal).unwrap();
        assert!(snapshot_sqlite_from_dir(source.path()).is_err());
        fs::remove_dir(&wal).unwrap();
        fs::write(&wal, [0; 4096]).unwrap();
        assert!(snapshot_sqlite_from_dir(source.path()).is_err());
        assert_eq!(fs::read(&wal).unwrap(), vec![0; 4096]);
    }

    #[test]
    fn migrates_json_collections_once_even_when_the_library_has_no_scores() {
        let source = tempdir().unwrap();
        let target = tempdir().unwrap();
        let json = serde_json::json!({
            "Songs": [],
            "DrillBestBpms": { "u1": 108 },
            "WorkoutLogs": [{ "DateKey": "2026-12-10", "Minutes": 15, "CompletedDrills": 3 }],
            "TheoryNotes": [{ "Id": "C1", "Title": "练习", "Content": "每弦三音",
                "ShowThreeNps": true, "ActiveThreeNpsPosition": 2 }]
        }).to_string();
        let path = source.path().join("library.json");
        fs::write(&path, &json).unwrap();
        let detected = detect_legacy_wpf_library_in(source.path()).unwrap();
        assert!(detected.has_drill_log && detected.has_notebook);
        assert_eq!(detected.song_count, 0);

        let mut library = Library::open(target.path()).unwrap();
        for expected in [(2, 1), (0, 0)] {
            let report = library.migrate_legacy_directory(source.path(), None, |_| None).unwrap();
            assert_eq!((report.drill_entries_merged, report.notebook_cards_merged), expected);
            assert!(report.warnings.is_empty());
        }
        let progress = serde_json::to_value(library.drill_progress().unwrap()).unwrap();
        assert_eq!(progress["legacy"]["bests"][0]["bpm"], 108);
        assert_eq!(progress["legacy"]["days"][0]["minutes"], 15);
        let cards = library.theory_notebook().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].snapshot["positionId"], "1");
        assert_eq!(fs::read_to_string(path).unwrap(), json);
    }

    #[test]
    fn reports_partial_migration_and_retries_without_duplicate_scores() {
        let source = tempdir().unwrap();
        let target = tempdir().unwrap();
        let mut library = Library::open(target.path()).unwrap();
        let mut json = serde_json::json!({
            "songs": [{ "Id": "song-1", "Title": "测试旧曲", "Lines": [{ "Text": "晚风" }] }],
            "drillBestBpms": { "u1": -1 },
            "theoryNotes": [{ "id": "card-1", "title": "练习" }]
        });
        let path = source.path().join("library.json");
        fs::write(&path, json.to_string()).unwrap();
        let partial = library.migrate_legacy_directory(source.path(), None, |_| None).unwrap();
        assert_eq!((partial.songs_added, partial.notebook_cards_merged), (1, 1));
        assert_eq!(partial.warnings.len(), 1);
        assert!(partial.warnings[0].contains("练功历史"));
        assert_eq!(library.drill_progress().unwrap().len(), 0);

        json["drillBestBpms"]["u1"] = 90.into();
        fs::write(path, json.to_string()).unwrap();
        let retry = library.migrate_legacy_directory(source.path(), None, |_| None).unwrap();
        assert!(retry.warnings.is_empty());
        assert_eq!((retry.songs_added, retry.songs_skipped), (0, 1));
        assert_eq!((retry.drill_entries_merged, retry.notebook_cards_merged), (1, 0));
    }

    #[test]
    fn detects_custom_data_directory_from_settings_json_and_migrates_losslessly() {
        let default_dir = tempdir().unwrap();
        let custom_dir = tempdir().unwrap();
        let target_dir = tempdir().unwrap();

        let settings = serde_json::json!({
            "CustomDataDirectory": custom_dir.path().to_string_lossy(),
            "AuditionVolume": 0.65,
            "BackingVolume": 0.90,
            "EnableGuitarToneShaping": false
        });
        fs::write(default_dir.path().join("settings.json"), settings.to_string()).unwrap();

        let legacy_json = serde_json::json!({
            "Songs": [{
                "Id": "song-1",
                "Title": "测试旧曲",
                "Lines": [{ "Text": "晚风吹过", "AltLyrics": [], "Chords": [] }],
                "TabSections": []
            }]
        });
        fs::write(custom_dir.path().join("library.json"), legacy_json.to_string()).unwrap();

        let detected = detect_legacy_wpf_library_in(default_dir.path()).expect("should detect custom dir");
        assert!(detected.is_custom_directory);
        assert_eq!(detected.song_count, 1);
        assert_eq!(detected.preferences.as_ref().and_then(|p| p.audition_volume), Some(0.65));

        let mut library = Library::open(target_dir.path()).unwrap();
        let report = library
            .migrate_legacy_directory(custom_dir.path(), Some(default_dir.path()), |_| None)
            .unwrap();
        assert_eq!(report.songs_added, 1);
        assert_eq!(library.search("").unwrap().len(), 1);
        // Source directory remains untouched
        assert!(custom_dir.path().join("library.json").is_file());
    }
}
