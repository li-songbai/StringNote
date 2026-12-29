use crate::{Library, Result, search_text};
use flate2::{Compression, read::ZlibDecoder, write::ZlibEncoder};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use stringnote_score::{BackingMetadata, Score, decode_json};

pub(crate) const MIGRATION: &str = "
ALTER TABLE songs ADD COLUMN history_step INTEGER NOT NULL DEFAULT 0;
CREATE TABLE song_history (
    song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    step INTEGER NOT NULL,
    snapshot BLOB NOT NULL,
    PRIMARY KEY(song_id, step)
) WITHOUT ROWID;
UPDATE schema_meta SET value = '2' WHERE key = 'version';";

// A row describes the transition from step - 1 to step. Older libraries
// contain no transition records, so never infer one from matching tempos.
pub(crate) const BPM_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS history_bpm (
    song_id TEXT NOT NULL,
    step INTEGER NOT NULL,
    previous INTEGER NOT NULL CHECK(previous BETWEEN 24 AND 240),
    next INTEGER NOT NULL CHECK(next BETWEEN 24 AND 240),
    PRIMARY KEY(song_id, step),
    FOREIGN KEY(song_id, step) REFERENCES song_history(song_id, step) ON DELETE CASCADE
) WITHOUT ROWID;";

pub(super) fn forget_bpm(tx: &Transaction<'_>, id: &str) -> Result<()> {
    tx.execute("DELETE FROM history_bpm WHERE song_id = ?1", [id])?;
    Ok(())
}

pub(super) fn read_backing(tx: &Transaction<'_>, id: &str) -> Result<Option<BackingMetadata>> {
    let json: Option<String> = tx
        .query_row(
            "SELECT backing_json FROM songs WHERE id = ?1 AND audio_sha256 IS NOT NULL",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    Ok(json.as_deref().map(serde_json::from_str).transpose()?)
}

fn restore_bpm(
    tx: &Transaction<'_>,
    id: &str,
    step: i64,
    target: i64,
) -> Result<Option<BackingMetadata>> {
    let mut backing = read_backing(tx, id)?;
    let Some(metadata) = &mut backing else {
        return Ok(None);
    };
    let change: Option<(i32, i32)> = tx
        .query_row(
            "SELECT previous, next FROM history_bpm WHERE song_id = ?1 AND step = ?2",
            params![id, step.max(target)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((previous, next)) = change {
        let (expected, restored) = if target < step {
            (next, previous)
        } else {
            (previous, next)
        };
        if metadata.base_bpm == expected {
            metadata.base_bpm = restored;
            tx.execute(
                "UPDATE songs SET backing_json = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(metadata)?],
            )?;
        }
    }
    Ok(backing)
}

const MAX_UNDO_STEPS: i64 = 50;
pub(crate) const MAX_HISTORY_JSON_BYTES: u64 = 16 * 1024 * 1024;

pub(crate) fn decode_history_snapshot(snapshot: &[u8]) -> Result<(String, Score)> {
    let mut json = String::new();
    ZlibDecoder::new(snapshot)
        .take(MAX_HISTORY_JSON_BYTES + 1)
        .read_to_string(&mut json)?;
    if json.len() as u64 > MAX_HISTORY_JSON_BYTES {
        return Err("历史记录快照体积超出限制。".into());
    }
    let score = decode_json(json.as_bytes())?;
    Ok((json, score))
}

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
        Self::edit_with_snapshot(tx, id, revision, |score| {
            let before = serde_json::to_string(score)?;
            apply(score)?;
            let after = serde_json::to_string(score)?;
            Ok((before != after).then_some(after))
        })
    }

    // None means no persisted change. Keep snapshot pruning, indexing and
    // revision handling identical for general edits and field-specific edits.
    pub(super) fn edit_with_snapshot(
        tx: &Transaction<'_>,
        id: &str,
        revision: i64,
        apply: impl FnOnce(&mut Score) -> Result<Option<String>>,
    ) -> Result<ScoreState> {
        let (step, original) = current_score(tx, id, revision)?;
        let mut score: Score = decode_json(original.as_bytes())?;
        let (step, revision) = if let Some(after) = apply(&mut score)? {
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
        self.move_history_with_backing(id, revision, action)
            .map(|(state, _)| state)
    }

    pub fn move_history_with_backing(
        &mut self,
        id: &str,
        revision: i64,
        action: HistoryAction,
    ) -> Result<(ScoreState, Option<BackingMetadata>)> {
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
        let (json, score) = decode_history_snapshot(&snapshot)?;
        update_song(&tx, id, target, &score, &json)?;
        let history = history_state(&tx, id, target)?;
        let backing = restore_bpm(&tx, id, step, target)?;
        tx.commit()?;
        Ok((
            ScoreState {
                revision: revision + 1,
                score,
                history,
            },
            backing,
        ))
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
    let snapshot = compress_snapshot(json)?;
    tx.execute(
        "INSERT INTO song_history(song_id, step, snapshot) VALUES (?1, ?2, ?3)",
        params![id, step, snapshot],
    )?;
    Ok(())
}

fn compress_snapshot(json: &str) -> std::io::Result<Vec<u8>> {
    let mut compressor = ZlibEncoder::new(Vec::new(), Compression::fast());
    compressor.write_all(json.as_bytes())?;
    compressor.finish()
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
    #[ignore = "synthetic CPU + SQLite timing baseline (run with --release for production numbers)"]
    fn measure_edit_stages() {
        use std::{hint::black_box, time::{Duration, Instant}};
        use stringnote_score::{PracticePack, ScoreHeaderEdit};

        fn build_synthetic(line_count: usize) -> Score {
            let lines = (0..line_count)
                .map(|i| {
                    serde_json::json!({
                        "Text": format!("合成歌词第{i}行等待我随时随地"),
                        "PartTitle": if i % 16 == 0 { Some(format!("段落{}", i / 16 + 1)) } else { None },
                        "Chords": [
                            {"Name":"Am","Position":1,"BeforeChar":false},
                            {"Name":"G","Position":6,"BeforeChar":false}
                        ],
                        "AltLyrics": if i % 10 == 0 { vec![format!("二遍叠行歌词第{i}句")] } else { vec![] }
                    })
                })
                .collect::<Vec<_>>();
            let tab_bars = (0..8)
                .map(|b| {
                    serde_json::json!({
                        "Notes": [
                            {"Column":0,"StringIndex":0,"Fret":format!("{}", b % 7)},
                            {"Column":4,"StringIndex":2,"Fret":"2"}
                        ],
                        "ColumnMetas": [
                            {"Column":0,"Duration":"Quarter"},
                            {"Column":4,"Duration":"Quarter"}
                        ]
                    })
                })
                .collect::<Vec<_>>();
            let tab_sections = (0..4)
                .map(|s| {
                    serde_json::json!({
                        "Name": format!("谱段{}", s + 1),
                        "ColumnsPerBar": 8,
                        "Bars": tab_bars
                    })
                })
                .collect::<Vec<_>>();
            serde_json::from_value(serde_json::json!({
                "Title": "Synthetic",
                "Artist": "Benchmark",
                "Bpm": 92,
                "Lines": lines,
                "TabSections": tab_sections
            }))
            .unwrap()
        }

        fn stats(samples: &[Duration]) -> (f64, f64, f64) {
            let cold = samples[0].as_secs_f64() * 1000.0;
            let mut warmed: Vec<f64> = samples[1..].iter().map(|d| d.as_secs_f64() * 1000.0).collect();
            warmed.sort_by(|a, b| a.total_cmp(b));
            let median = warmed[warmed.len() / 2];
            let max = *warmed.last().unwrap_or(&cold);
            (cold, median, max)
        }

        fn bench<T>(label: &str, mut task: impl FnMut() -> T) {
            let mut samples = Vec::with_capacity(21);
            for _ in 0..21 {
                let start = Instant::now();
                black_box(task());
                samples.push(start.elapsed());
            }
            let (cold, median, max) = stats(&samples);
            eprintln!("  {label:<24} cold={cold:6.3}ms  median={median:6.3}ms  max={max:6.3}ms");
        }

        for line_count in [60_usize, 1000_usize] {
            let score = build_synthetic(line_count);
            let json = serde_json::to_string(&score).unwrap();
            let compressed = compress_snapshot(&json).unwrap();
            eprintln!(
                "=== Rust History/Index Profile ({line_count} lines + 4x8-bar tabs, json={} KiB, zlib={} KiB) ===",
                json.len() / 1024,
                compressed.len() / 1024
            );
            bench("decode_json", || decode_json::<Score>(json.as_bytes()).unwrap());
            bench("encode_json", || serde_json::to_string(&score).unwrap());
            bench("clone_and_eq", || {
                let copy = score.clone();
                copy == score
            });
            bench("snapshot_compress", || compress_snapshot(&json).unwrap());
            bench("snapshot_decompress", || {
                let mut out = String::new();
                ZlibDecoder::new(compressed.as_slice())
                    .read_to_string(&mut out)
                    .unwrap();
                out
            });
            bench("search_text", || search_text(&score));

            // Full SQLite WAL transaction measurements
            let dir = tempfile::tempdir().unwrap();
            let mut library = Library::open(dir.path()).unwrap();
            let entry = library
                .import(PracticePack {
                    score: score.clone(),
                    backing: None,
                    audio: None,
                })
                .unwrap();
            let id = entry.id;
            let mut rev = entry.revision;
            let mut toggle = 0_usize;
            bench("sqlite_edit_lyric", || {
                toggle += 1;
                let text = format!("修改后的第{toggle}次歌词文本");
                let state = library
                    .edit(&id, rev, |s| {
                        s.lines[line_count / 2].edit_text(&text);
                        Ok(())
                    })
                    .unwrap();
                rev = state.revision;
            });
            bench("sqlite_edit_noop", || {
                let state = library.edit(&id, rev, |_s| Ok(())).unwrap();
                rev = state.revision;
            });
            let mut bpm = 80_u16;
            bench("sqlite_edit_header", || {
                bpm = if bpm >= 140 { 80 } else { bpm + 1 };
                let (state, _) = library
                    .edit_header(&id, rev, ScoreHeaderEdit::Bpm { value: bpm })
                    .unwrap();
                rev = state.revision;
            });
            let mut undo_next = true;
            bench("sqlite_undo_redo", || {
                let action = if undo_next {
                    HistoryAction::Undo
                } else {
                    HistoryAction::Redo
                };
                undo_next = !undo_next;
                let (state, _) = library
                    .move_history_with_backing(&id, rev, action)
                    .unwrap();
                rev = state.revision;
            });
        }
    }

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
