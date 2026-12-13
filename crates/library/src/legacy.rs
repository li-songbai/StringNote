use crate::{Library, Result, hex_digest, insert_song};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::io::Write;
use stringnote_score::{Score, decode_json};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Serialize)]
pub struct LegacyImport {
    pub added: usize,
    pub skipped: usize,
    pub backing_tracks: i64,
    pub first_added_id: Option<String>,
    pub wal_mode: bool,
}

pub(super) fn readonly_legacy_snapshot(snapshot: &[u8], directory: Option<&std::path::Path>) -> Result<(NamedTempFile, Connection)> {
    if !snapshot.starts_with(b"SQLite format 3\0")
        || snapshot.len() < 100
        || !matches!(snapshot[18..20], [1, 1] | [2, 2])
    {
        return Err("请选择旧版导出的 SQLite 曲库备份。".into());
    }
    let mut file = match directory {
        Some(directory) => NamedTempFile::new_in(directory)?,
        None => NamedTempFile::new()?,
    };
    // Read a disposable copy so a WAL-mode header never touches the user's source file.
    let mut bytes = snapshot.to_vec();
    bytes[18] = 1;
    bytes[19] = 1;
    file.write_all(&bytes)?;
    file.flush()?;
    let legacy = Connection::open_with_flags(file.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    legacy.pragma_update(None, "trusted_schema", false)?;
    Ok((file, legacy))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LegacyDrillLog {
    pub(super) speeds: Vec<LegacySpeed>,
    pub(super) bests: Vec<LegacyBest>,
    pub(super) days: Vec<LegacyWorkoutDay>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LegacySpeed { pub(super) preset_id: String, pub(super) recorded_at: String, pub(super) bpm: i32 }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LegacyBest { pub(super) preset_id: String, pub(super) bpm: i32 }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LegacyWorkoutDay {
    #[serde(alias = "DateKey", alias = "dateKey", alias = "Date")]
    pub(super) date: String,
    #[serde(alias = "Minutes")]
    pub(super) minutes: i32,
    #[serde(alias = "CompletedDrills")]
    pub(super) completed_drills: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WpfSpeed {
    #[serde(alias = "RecordedAt")]
    recorded_at: String,
    #[serde(alias = "Bpm")]
    bpm: i32,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct WpfDrillHistory {
    #[serde(alias = "DrillBpmHistory")]
    drill_bpm_history: std::collections::BTreeMap<String, Vec<WpfSpeed>>,
    #[serde(alias = "DrillBestBpms")]
    drill_best_bpms: std::collections::BTreeMap<String, i32>,
    #[serde(alias = "WorkoutLogs")]
    workout_logs: Vec<LegacyWorkoutDay>,
}

pub fn read_legacy_drill_log(snapshot: &[u8]) -> Result<LegacyDrillLog> {
    const LIMIT: usize = 10_000;
    let mut result = LegacyDrillLog::default();
    if snapshot.starts_with(b"SQLite format 3\0") {
        let (_file, legacy) = readonly_legacy_snapshot(snapshot, None)?;
        let exists = |name| -> Result<bool> {
            Ok(legacy.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = ?1 AND type = 'table')",
                [name], |row| row.get(0),
            )?)
        };
        let mut found = false;
        if exists("drill_bpm_history")? {
            found = true;
            result.speeds = legacy.prepare(
                "SELECT drill_id, recorded_at, bpm FROM drill_bpm_history ORDER BY id LIMIT 10001"
            )?.query_map([], |row| Ok(LegacySpeed {
                preset_id: row.get(0)?, recorded_at: row.get(1)?, bpm: row.get(2)?,
            }))?.collect::<rusqlite::Result<_>>()?;
        }
        if exists("drill_best_bpms")? {
            found = true;
            result.bests = legacy.prepare(
                "SELECT drill_id, best_bpm FROM drill_best_bpms ORDER BY drill_id LIMIT 10001"
            )?.query_map([], |row| Ok(LegacyBest { preset_id: row.get(0)?, bpm: row.get(1)? }))?
                .collect::<rusqlite::Result<_>>()?;
        }
        if exists("workout_logs")? {
            found = true;
            result.days = legacy.prepare(
                "SELECT date_key, minutes, completed_drills FROM workout_logs ORDER BY date_key LIMIT 10001"
            )?.query_map([], |row| Ok(LegacyWorkoutDay {
                date: row.get(0)?, minutes: row.get(1)?, completed_drills: row.get(2)?,
            }))?.collect::<rusqlite::Result<_>>()?;
        }
        if !found && !exists("songs")? { return Err("未找到旧版曲库的数据表。".into()); }
    } else {
        let value: serde_json::Value = decode_json(snapshot)?;
        if !["Songs", "songs", "DrillBpmHistory", "drillBpmHistory", "DrillBestBpms", "drillBestBpms", "WorkoutLogs", "workoutLogs"]
            .iter().any(|key| value.get(*key).is_some()) {
            return Err("请选择旧版整库 SQLite 或 JSON 备份。".into());
        }
        let source: WpfDrillHistory = serde_json::from_value(value)?;
        for (preset_id, history) in source.drill_bpm_history {
            result.speeds.extend(history.into_iter().map(|entry| LegacySpeed {
                preset_id: preset_id.clone(), recorded_at: entry.recorded_at, bpm: entry.bpm,
            }));
        }
        result.bests = source.drill_best_bpms.into_iter().map(|(preset_id, bpm)| LegacyBest { preset_id, bpm }).collect();
        result.days = source.workout_logs;
    }
    if result.speeds.len() + result.bests.len() + result.days.len() > LIMIT {
        return Err("旧版练功历史超过 10,000 条，无法一次导入。".into());
    }
    Ok(result)
}

/// Read only the old notebook from a user-selected backup. Do not merge any songs.
pub fn read_legacy_theory_notes(snapshot: &[u8]) -> Result<Vec<serde_json::Value>> {
    const MAX_CARDS: usize = 2_000;
    const MAX_RESULT: usize = 8 * 1024 * 1024;
    let mut total_bytes = 0;
    let mut validate = |card: serde_json::Value| -> Result<serde_json::Value> {
        if !card.is_object() {
            return Err("旧版收集本包含无效卡片。".into());
        }
        total_bytes += serde_json::to_vec(&card)?.len();
        if total_bytes > MAX_RESULT {
            return Err("旧版收集本超过 8 MiB，无法一次导入。".into());
        }
        Ok(card)
    };
    if !snapshot.starts_with(b"SQLite format 3\0") {
        let doc: serde_json::Value = decode_json(snapshot)?;
        let notes = doc.get("TheoryNotes").or_else(|| doc.get("theoryNotes"));
        let Some(notes) = notes else {
            if doc.get("Songs").or_else(|| doc.get("songs")).is_some_and(|songs| songs.is_array()) {
                return Ok(Vec::new());
            }
            return Err("请选择旧版整库 SQLite 或 JSON 备份。".into());
        };
        let items = notes.as_array().ok_or("旧版收集本格式无效。")?;
        if items.len() > MAX_CARDS {
            return Err("旧版收集本超过 2,000 张卡片，无法一次导入。".into());
        }
        return items.iter().cloned().map(validate).collect();
    }
    let (_file, legacy) = readonly_legacy_snapshot(snapshot, None)?;
    let table_exists = |name| -> Result<bool> {
        Ok(legacy.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = ?1 AND type = 'table')",
            [name], |row| row.get(0),
        )?)
    };
    if !table_exists("theory_notes")? {
        return if table_exists("songs")? { Ok(Vec::new()) } else { Err("未找到旧版曲库的数据表。".into()) };
    }
    let mut statement = legacy.prepare(
        "SELECT id, title, tag, content, tonic_pitch, scale_id, tuning_id, capo, flags_json, updated_at
         FROM theory_notes ORDER BY updated_at DESC, id LIMIT 2001",
    )?;
    let mut rows = statement.query([])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        if result.len() >= MAX_CARDS {
            return Err("旧版收集本超过 2,000 张卡片，无法一次导入。".into());
        }
        let flags: serde_json::Value = serde_json::from_str(&row.get::<_, String>(8)?)?;
        let mut card = serde_json::json!({
            "Id": row.get::<_, String>(0)?,
            "Title": row.get::<_, String>(1)?,
            "Tag": row.get::<_, String>(2)?,
            "Content": row.get::<_, String>(3)?,
            "TonicPitch": row.get::<_, i64>(4)?,
            "ScaleId": row.get::<_, String>(5)?,
            "TuningId": row.get::<_, String>(6)?,
            "Capo": row.get::<_, i64>(7)?,
            "UpdatedAt": row.get::<_, String>(9)?,
        });
        if let (Some(card), Some(flags)) = (card.as_object_mut(), flags.as_object()) {
            for field in ["ShowCaged", "ActiveCagedFilter", "ShowThreeNps", "ActiveThreeNpsPosition", "ShowCapsules", "HighlightChord"] {
                let camel = field[..1].to_ascii_lowercase() + &field[1..];
                if let Some(value) = flags.get(field).or_else(|| flags.get(&camel)) {
                    card.insert(field.into(), value.clone());
                }
            }
        }
        result.push(validate(card)?);
    }
    Ok(result)
}

impl Library {
    pub fn import_legacy_json(&mut self, bytes: &[u8]) -> Result<LegacyImport> {
        let document: serde_json::Value = decode_json(bytes)?;
        let songs = document
            .get("Songs")
            .or_else(|| document.get("songs"))
            .and_then(serde_json::Value::as_array)
            .ok_or("请选择旧版整库 JSON 备份。")?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut result = LegacyImport {
            added: 0,
            skipped: 0,
            backing_tracks: 0,
            first_added_id: None,
            wal_mode: false,
        };
        for value in songs {
            let mut score: Score = serde_json::from_value(value.clone())?;
            let legacy_id = value
                .get("Id")
                .or_else(|| value.get("id"))
                .and_then(serde_json::Value::as_str)
                .filter(|id| !id.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    format!("legacy-json:{}", hex_digest(value.to_string().as_bytes()))
                });
            let id = Uuid::new_v4().simple().to_string();
            score.set_id(&id);
            if insert_song(&tx, &id, &score, None, None, Some(&legacy_id))? {
                result.added += 1;
                result.first_added_id.get_or_insert(id);
            } else {
                result.skipped += 1;
            }
        }
        tx.commit()?;
        Ok(result)
    }

    /// Accept the standalone .db produced by the WPF online backup, never the active database.
    pub fn import_legacy_snapshot(&mut self, snapshot: &[u8]) -> Result<LegacyImport> {
        let parent = self.assets.parent().expect("assets have a library directory");
        let (_file, legacy) = readonly_legacy_snapshot(snapshot, Some(parent))?;
        let has_audio: bool = legacy.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'audio_deck_tracks' AND type = 'table')",
            [], |row| row.get(0),
        )?;
        let backing_tracks = if has_audio {
            legacy.query_row("SELECT COUNT(*) FROM audio_deck_tracks", [], |row| {
                row.get(0)
            })?
        } else {
            0
        };
        let mut rows = legacy.prepare(
            "SELECT id, json_patch(coalesce(nullif(content_json, 'null'), '{}'), json_object(
                'Title', title, 'Artist', artist, 'OriginalKey', original_key,
                'SelectedKey', selected_key, 'Capo', capo, 'Bpm', bpm, 'Category', category,
                'Favorite', json(CASE WHEN favorite != 0 THEN 'true' ELSE 'false' END),
                'ChordDisplayMode', chord_display_mode, 'ColumnMode', column_mode,
                'ShowChordGuide', json(CASE WHEN show_chord_guide != 0 THEN 'true' ELSE 'false' END),
                'ShowTabSections', json(CASE WHEN show_tab_sections != 0 THEN 'true' ELSE 'false' END),
                'UpdatedAt', updated_at
            )) FROM songs ORDER BY sort_order DESC, updated_at ASC"
        )?;
        let mut rows = rows.query([])?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let wal_mode = snapshot.len() >= 20 && snapshot[18..20] == [2, 2];
        let mut result = LegacyImport {
            added: 0,
            skipped: 0,
            backing_tracks,
            first_added_id: None,
            wal_mode,
        };
        while let Some(row) = rows.next()? {
            let legacy_id: String = row.get(0)?;
            let original: String = row.get(1)?;
            let mut score: Score = decode_json(original.as_bytes())?;
            let id = Uuid::new_v4().simple().to_string();
            score.set_id(&id);
            if insert_song(&tx, &id, &score, None, None, Some(&legacy_id))? {
                result.added += 1;
                result.first_added_id.get_or_insert(id);
            } else {
                result.skipped += 1;
            }
        }
        tx.commit()?;
        Ok(result)
    }
}
