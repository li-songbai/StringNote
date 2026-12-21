use crate::{Library, Result, search_text};
use flate2::{Compression, read::ZlibDecoder, write::ZlibEncoder};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use stringnote_score::{Score, decode_json};

pub(crate) const MIGRATION: &str = "
ALTER TABLE songs ADD COLUMN history_step INTEGER NOT NULL DEFAULT 0;
CREATE TABLE song_history (
    song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    step INTEGER NOT NULL,
    snapshot BLOB NOT NULL,
    PRIMARY KEY(song_id, step)
) WITHOUT ROWID;
UPDATE schema_meta SET value = '2' WHERE key = 'version';";

const MAX_UNDO_STEPS: i64 = 50;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryState {
    pub step: i64,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Serialize)]
pub struct ScoreState {
    pub revision: i64,
    pub score: Score,
    pub history: HistoryState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryAction {
    Undo,
    Redo,
}

impl Library {
    pub fn edit(
        &mut self,
        id: &str,
        revision: i64,
        apply: impl FnOnce(&mut Score) -> std::result::Result<(), &'static str>,
    ) -> Result<ScoreState> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let state = Self::edit_in_transaction(&tx, id, revision, apply)?;
        tx.commit()?;
        Ok(state)
    }

    pub(super) fn edit_in_transaction(
        tx: &Transaction<'_>,
        id: &str,
        revision: i64,
        apply: impl FnOnce(&mut Score) -> std::result::Result<(), &'static str>,
    ) -> Result<ScoreState> {
        let (step, original) = current_score(tx, id, revision)?;
        let mut score: Score = decode_json(original.as_bytes())?;
        let before = serde_json::to_string(&score)?;
        apply(&mut score)?;
        let after = serde_json::to_string(&score)?;
        let (step, revision) = if before != after {
            let next = step + 1;
            if step == 0 && !history_state(tx, id, step)?.can_redo {
                save_snapshot(tx, id, step, &original)?;
            }
            tx.execute(
                "DELETE FROM song_history WHERE song_id = ?1 AND (step > ?2 OR step < ?3)",
                params![id, step, next - MAX_UNDO_STEPS],
            )?;
            save_snapshot(tx, id, next, &after)?;
            update_song(tx, id, next, &score, &after)?;
            (next, revision + 1)
        } else {
            (step, revision)
        };
        let history = history_state(tx, id, step)?;
        Ok(ScoreState {
            revision,
            score,
            history,
        })
    }

    pub fn move_history(
        &mut self,
        id: &str,
        revision: i64,
        action: HistoryAction,
    ) -> Result<ScoreState> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (step, _) = current_score(&tx, id, revision)?;
        let (target, missing) = match action {
            HistoryAction::Undo => (step - 1, "没有可撤销的编辑。"),
            HistoryAction::Redo => (step + 1, "没有可重做的编辑。"),
        };
        let snapshot: Vec<u8> = tx
            .query_row(
                "SELECT snapshot FROM song_history WHERE song_id = ?1 AND step = ?2",
                params![id, target],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(missing)?;
        const MAX_HISTORY_JSON_BYTES: u64 = 16 * 1024 * 1024;
        let mut json = String::new();
        ZlibDecoder::new(snapshot.as_slice())
            .take(MAX_HISTORY_JSON_BYTES + 1)
            .read_to_string(&mut json)?;
        if json.len() as u64 > MAX_HISTORY_JSON_BYTES {
            return Err("历史记录快照体积超出限制。".into());
        }
        let score = decode_json(json.as_bytes())?;
        update_song(&tx, id, target, &score, &json)?;
        let history = history_state(&tx, id, target)?;
        tx.commit()?;
        Ok(ScoreState {
            revision: revision + 1,
            score,
            history,
        })
    }
}

pub(crate) fn current_score(conn: &Connection, id: &str, revision: i64) -> Result<(i64, String)> {
    conn.query_row(
        "SELECT history_step, content_json FROM songs WHERE id = ?1 AND revision = ?2",
        params![id, revision],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| "曲谱已更新，请重新打开。".into())
}

pub(crate) fn history_state(conn: &Connection, id: &str, step: i64) -> Result<HistoryState> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM song_history WHERE song_id = ?1 AND step = ?2 - 1),
                EXISTS (SELECT 1 FROM song_history WHERE song_id = ?1 AND step = ?2 + 1)",
        params![id, step],
        |row| {
            Ok(HistoryState {
                step,
                can_undo: row.get(0)?,
                can_redo: row.get(1)?,
            })
        },
    )?)
}

fn save_snapshot(tx: &Transaction<'_>, id: &str, step: i64, json: &str) -> Result<()> {
    let mut compressor = ZlibEncoder::new(Vec::new(), Compression::fast());
    compressor.write_all(json.as_bytes())?;
    tx.execute(
        "INSERT INTO song_history(song_id, step, snapshot) VALUES (?1, ?2, ?3)",
        params![id, step, compressor.finish()?],
    )?;
    Ok(())
}

fn update_song(tx: &Transaction<'_>, id: &str, step: i64, score: &Score, json: &str) -> Result<()> {
    tx.execute(
        "UPDATE songs SET revision = revision + 1, history_step = ?2, title = ?3, artist = ?4,
         category = ?5, search_text = ?6, content_json = ?7 WHERE id = ?1",
        params![
            id,
            step,
            score.title,
            score.artist(),
            score.category(),
            search_text(score),
            json
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{SCHEMA, insert_song};

    #[test]
    fn upgrades_v1_without_rewriting_existing_score_or_revision() {
        let temp = tempfile::tempdir().unwrap();
        let id = "v1";
        let mut original = Connection::open(temp.path().join("stringnote.db")).unwrap();
        original.execute_batch(SCHEMA).unwrap();
        let tx = original.transaction().unwrap();
        let score: Score =
            decode_json(br#"{"Title":"existing","Lines":[{"Text":"verse"}]}"#).unwrap();
        insert_song(&tx, id, &score, None, None, None).unwrap();
        tx.execute("UPDATE songs SET revision = 41 WHERE id = ?1", [id])
            .unwrap();
        let json: String = tx
            .query_row(
                "SELECT content_json FROM songs WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        tx.commit().unwrap();
        drop(original);

        let mut library = Library::open(temp.path()).unwrap();
        assert_eq!(library.export_score(id, 41).unwrap(), json);
        assert!(!library.load(id).unwrap().history.can_undo);
        assert_eq!(library.search("existi").unwrap()[0].id, id);
        let changed = library
            .edit(id, 41, |score| {
                score.lines[0].edit_text("new lyrics");
                Ok(())
            })
            .unwrap();
        assert_eq!(changed.revision, 42);
        assert!(changed.history.can_undo);
        let restored = library.move_history(id, 42, HistoryAction::Undo).unwrap();
        assert_eq!(restored.revision, 43);
        assert_eq!(library.export_score(id, 43).unwrap(), json);
    }
}
