use crate::{Library, Result, insert_song};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde::Serialize;
use std::io::Write;
use stringnote_score::{Score, decode_json};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Serialize)]
pub struct LegacyImport {
    pub added: usize,
    pub skipped: usize,
    pub backing_tracks: i64,
}

impl Library {
    /// Accept the standalone .db produced by the WPF online backup, never the active database.
    pub fn import_legacy_snapshot(&mut self, snapshot: &[u8]) -> Result<LegacyImport> {
        if !snapshot.starts_with(b"SQLite format 3\0")
            || snapshot.len() < 100
            || snapshot[18..20] != [1, 1]
        {
            return Err("请选择旧版导出的 SQLite 曲库备份。".into());
        }
        let parent = self
            .assets
            .parent()
            .expect("assets have a library directory");
        let mut file = NamedTempFile::new_in(parent)?;
        file.write_all(snapshot)?;
        let legacy = Connection::open_with_flags(file.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        legacy.pragma_update(None, "trusted_schema", false)?;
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
        let mut result = LegacyImport {
            added: 0,
            skipped: 0,
            backing_tracks,
        };
        while let Some(row) = rows.next()? {
            let legacy_id: String = row.get(0)?;
            let original: String = row.get(1)?;
            let mut score: Score = decode_json(original.as_bytes())?;
            let id = Uuid::new_v4().simple().to_string();
            score.set_id(&id);
            if insert_song(&tx, &id, &score, None, None, Some(&legacy_id))? {
                result.added += 1;
            } else {
                result.skipped += 1;
            }
        }
        tx.commit()?;
        Ok(result)
    }
}
