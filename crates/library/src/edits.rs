//! Single-transaction score & category write operations.
//!
//! Every write method uses `TransactionBehavior::Immediate` and pairs any newly staged
//! media asset with `CreatedAssets`, guaranteeing either single-transaction commit or
//! full rollback with zero orphaned newly-written assets.

use crate::{CreatedAssets, Entry, HistoryState, Library, Result, ScoreState, history, store_audio};
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Serialize;
use stringnote_score::{BackingMetadata, PracticePack, Score, ScoreHeaderEdit, decode_json};
use uuid::Uuid;

const PROTECTED_CATEGORIES: [&str; 6] = ["弹唱", "指弹", "电吉他solo", "未分类", "全部", "收藏"];

#[derive(Serialize)]
pub struct CategoryChange {
    pub affected: usize,
    pub current: Option<ScoreState>,
}

impl Library {
    pub fn import(&mut self, mut pack: PracticePack) -> Result<Entry> {
        self.ensure_writable()?;
        let id = Uuid::new_v4().simple().to_string();
        pack.score.set_id(&id);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let hash = pack
            .audio
            .as_deref()
            .map(|bytes| store_audio(&tx, &self.assets, bytes, &mut created))
            .transpose()?;
        let backing = pack
            .backing
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        insert_song(
            &tx,
            &id,
            &pack.score,
            hash.as_deref(),
            backing.as_deref(),
            None,
        )?;
        tx.commit()?;
        created.commit();
        Ok(Entry {
            id,
            revision: 0,
            pack,
            history: HistoryState::default(),
            audio_path: hash.map(|hash| self.assets.join(hash)),
        })
    }

    pub fn duplicate_score(&mut self, source_id: &str, revision: i64) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (json, hash, backing): (String, Option<String>, Option<String>) = tx
            .query_row(
                "SELECT content_json, audio_sha256, backing_json FROM songs WHERE id = ?1 AND revision = ?2",
                params![source_id, revision],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?
            .ok_or("曲谱已更新，请重新打开后复制。")?;
        let id = Uuid::new_v4().simple().to_string();
        let mut score: Score = decode_json(json.as_bytes())?;
        score.title = format!("{}（副本）", score.title);
        score.set_id(&id);
        insert_song(&tx, &id, &score, hash.as_deref(), backing.as_deref(), None)?;
        tx.commit()?;
        self.load_for_playback(&id)
    }

    pub fn delete_score(&mut self, id: &str, revision: i64) -> Result<()> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (row_id, search_text): (i64, String) = tx
            .query_row(
                "DELETE FROM songs WHERE id = ?1 AND revision = ?2 RETURNING row_id, search_text",
                params![id, revision],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or("曲谱已更新或删除，请刷新曲库。")?;
        tx.execute(
            "INSERT INTO songs_fts(songs_fts, rowid, search_text) VALUES ('delete', ?1, ?2)",
            params![row_id, search_text],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn attach_backing(
        &mut self,
        id: &str,
        revision: i64,
        filename: &str,
        audio: Vec<u8>,
    ) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let (step, json) = history::current_score(&tx, id, revision)?;
        let score = decode_json(json.as_bytes())?;
        let metadata = BackingMetadata::for_audio(&score, filename, &audio)?;
        let hash = store_audio(&tx, &self.assets, &audio, &mut created)?;
        history::forget_bpm(&tx, id)?;
        tx.execute(
            "UPDATE songs SET audio_sha256 = ?2, backing_json = ?3, revision = revision + 1 WHERE id = ?1",
            params![id, hash, serde_json::to_string(&metadata)?],
        )?;
        let history = history::history_state(&tx, id, step)?;
        tx.commit()?;
        created.commit();
        Ok(Entry {
            id: id.into(),
            revision: revision + 1,
            history,
            audio_path: Some(self.assets.join(&hash)),
            pack: PracticePack {
                score,
                backing: Some(metadata),
                audio: Some(audio),
            },
        })
    }

    pub fn detach_backing(&mut self, id: &str, revision: i64) -> Result<Entry> {
        self.ensure_writable()?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        history::current_score(&tx, id, revision)?;
        let changed = tx.execute(
            "UPDATE songs SET audio_sha256 = NULL, backing_json = NULL, revision = revision + 1
             WHERE id = ?1 AND revision = ?2 AND audio_sha256 IS NOT NULL",
            params![id, revision],
        )?;
        if changed != 1 {
            return Err("当前曲谱没有可解除的伴奏。".into());
        }
        history::forget_bpm(&tx, id)?;
        // Keep the content-addressed asset: another score or real-song record may share it.
        tx.commit()?;
        self.load_for_playback(id)
    }

    pub fn save_practice_settings(
        &mut self,
        id: &str,
        revision: i64,
        bpm: i32,
        offset: f64,
        range: Option<(f64, f64)>,
        speed_ratio: Option<f64>,
    ) -> Result<(i64, BackingMetadata)> {
        self.ensure_writable()?;
        if speed_ratio.is_some_and(|speed| !(0.5..=1.5).contains(&speed)) {
            return Err("伴奏倍率须在 0.50x 至 1.50x 之间。".into());
        }
        if !(24..=240).contains(&bpm) {
            return Err("节拍须在 24–240 BPM。".into());
        }
        if !(-600.0..=36_000.0).contains(&offset) {
            return Err("同步偏移须在 -600 至 36000 秒之间。".into());
        }
        if range.is_some_and(|(a, b)| !a.is_finite() || !b.is_finite() || a < 0.0 || b < a + 0.1) {
            return Err("A/B 循环点至少相隔 0.1 秒，且不能为负数。".into());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        history::current_score(&tx, id, revision)?;
        let json: Option<String> = tx
            .query_row(
                "SELECT backing_json FROM songs WHERE id = ?1 AND audio_sha256 IS NOT NULL",
                [id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let json = json.ok_or("当前曲谱没有伴奏。")?;
        let mut backing: BackingMetadata = serde_json::from_str(&json)?;
        if backing.base_bpm != bpm {
            history::forget_bpm(&tx, id)?;
        }
        backing.base_bpm = bpm;
        if let Some(speed) = speed_ratio {
            backing.speed_ratio = Some((speed * 1000.0).round() / 1000.0);
        }
        backing.sync_offset_sec = (offset * 1000.0).round() / 1000.0;
        backing.loop_a_sec = range.map(|(a, _)| a);
        backing.loop_b_sec = range.map(|(_, b)| b);
        let updated = serde_json::to_string(&backing)?;
        let revision = if json != updated {
            tx.execute(
                "UPDATE songs SET backing_json = ?2, revision = revision + 1 WHERE id = ?1",
                params![id, updated],
            )?;
            revision + 1
        } else {
            revision
        };
        tx.commit()?;
        Ok((revision, backing))
    }

    pub fn edit_header(
        &mut self,
        id: &str,
        revision: i64,
        edit: ScoreHeaderEdit,
    ) -> Result<(ScoreState, Option<BackingMetadata>)> {
        self.ensure_writable()?;
        let next_bpm = match &edit {
            ScoreHeaderEdit::Bpm { value } if (24..=240).contains(&i32::from(*value)) => {
                Some(i32::from(*value))
            }
            _ => None,
        };
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut previous_bpm = None;
        let state = Self::edit_with_snapshot(&tx, id, revision, |score| {
            previous_bpm = score.bpm();
            if !score.edit_header_changed(edit)? {
                return Ok(None);
            }
            Ok(Some(serde_json::to_string(score)?))
        })?;
        let mut backing = history::read_backing(&tx, id)?;
        if let (Some(metadata), Some(target)) = (&mut backing, next_bpm)
            && state.revision != revision
            && metadata.base_bpm == previous_bpm.unwrap_or(80)
            && metadata.base_bpm != target
        {
            tx.execute(
                "INSERT INTO history_bpm(song_id, step, previous, next) VALUES (?1, ?2, ?3, ?4)",
                params![id, state.history.step, metadata.base_bpm, target],
            )?;
            metadata.base_bpm = target;
            tx.execute(
                "UPDATE songs SET backing_json = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(metadata)?],
            )?;
        }
        tx.commit()?;
        Ok((state, backing))
    }

    pub fn create_category(&mut self, label: &str) -> Result<()> {
        self.ensure_writable()?;
        let label = label.trim();
        if label.is_empty() || label.chars().any(char::is_control) {
            return Err("请输入单行分类名称。".into());
        }
        if PROTECTED_CATEGORIES
            .iter()
            .any(|entry| entry.eq_ignore_ascii_case(label))
        {
            return Err("该分类名称已保留。".into());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let inserted = tx.execute(
            "INSERT INTO library_categories(label)
             SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM songs WHERE trim(category) = ?1 COLLATE NOCASE)
             ON CONFLICT(label) DO NOTHING",
            [label],
        )?;
        if inserted == 0 {
            return Err("该分类名称已存在。".into());
        }
        tx.commit()?;
        Ok(())
    }

    pub fn change_category(
        &mut self,
        source: &str,
        rename_to: Option<&str>,
        current_id: Option<&str>,
    ) -> Result<CategoryChange> {
        self.ensure_writable()?;
        let protected = |name: &str| {
            PROTECTED_CATEGORIES
                .iter()
                .any(|entry| entry.eq_ignore_ascii_case(name))
        };
        let source = source.trim();
        if source.is_empty() || protected(source) {
            return Err("默认分类不可重命名或删除。".into());
        }
        let destination = rename_to.map(str::trim).unwrap_or("弹唱");
        if destination.is_empty() || destination.chars().any(char::is_control) {
            return Err("请输入单行分类名称。".into());
        }
        if rename_to.is_some() && protected(destination) {
            return Err("该分类名称已保留。".into());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if rename_to.is_some() && !destination.eq_ignore_ascii_case(source) {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM songs WHERE trim(category) = ?1 COLLATE NOCASE
                              UNION ALL SELECT 1 FROM library_categories WHERE label = ?1)",
                [destination],
                |row| row.get(0),
            )?;
            if exists {
                return Err("该分类名称已存在。".into());
            }
        }
        let affected = {
            let mut query = tx.prepare(
                "SELECT id, revision FROM songs WHERE trim(category) = ?1 COLLATE NOCASE",
            )?;
            query
                .query_map([source], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let removed = tx.execute("DELETE FROM library_categories WHERE label = ?1", [source])?;
        if affected.is_empty() && removed == 0 {
            return Err("该分类已不存在，请刷新曲库。".into());
        }
        if rename_to.is_some() {
            tx.execute(
                "INSERT INTO library_categories(label) VALUES (?1)",
                [destination],
            )?;
        }
        let mut current = None;
        for (id, revision) in &affected {
            let state = Self::edit_in_transaction(&tx, id, *revision, |score| {
                score.set_category(destination)
            })?;
            if current_id == Some(id.as_str()) {
                current = Some(state);
            }
        }
        tx.commit()?;
        Ok(CategoryChange {
            affected: affected.len(),
            current,
        })
    }
}

pub(crate) fn insert_song(
    tx: &Transaction<'_>,
    id: &str,
    score: &Score,
    hash: Option<&str>,
    backing: Option<&str>,
    legacy_id: Option<&str>,
) -> Result<bool> {
    let rows = tx.execute(
        "INSERT INTO songs(id, title, artist, category, search_text, content_json, audio_sha256, backing_json, legacy_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT(legacy_id) DO NOTHING",
        params![
            id,
            score.title,
            score.artist(),
            score.category(),
            search_text(score),
            serde_json::to_string(score)?,
            hash,
            backing,
            legacy_id
        ],
    )?;
    Ok(rows != 0)
}

pub(crate) fn search_text(score: &Score) -> String {
    let mut parts = vec![score.title.as_str(), score.artist(), score.category()];
    for line in &score.lines {
        parts.push(&line.text);
        parts.extend(line.alt_lyrics.iter().map(String::as_str));
        parts.extend(line.chords.iter().map(|chord| chord.name.as_str()));
    }
    parts.join("\n")
}

#[cfg(test)]
mod p17_transaction_tests {
    use super::*;
    use crate::{hex_digest, read_verified_real_song_audio, RealSongSettings};
    use std::fs;

    fn minimal_wav(marker: u8) -> Vec<u8> {
        let mut wav = Vec::with_capacity(64);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&56u32.to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&32000u32.to_le_bytes());
        wav.extend_from_slice(&4u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&20u32.to_le_bytes());
        wav.resize(64, marker);
        wav
    }

    #[test]
    fn p17_failed_write_transaction_rolls_back_db_and_cleans_only_newly_created_assets() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut library = Library::open(dir.path()).expect("open library");

        // 1. Import Song A with audio X.
        let audio_x = minimal_wav(0x11);
        let hash_x = hex_digest(&audio_x);
        let mut score_a = Score::new_lyric_score();
        score_a.title = "星河".into();
        score_a.set_category("原声指弹").expect("set category");
        let entry_a = library
            .import(PracticePack {
                score: score_a,
                audio: Some(audio_x.clone()),
                backing: Some(BackingMetadata {
                    audio_entry: "audio/x.wav".into(),
                    original_file_name: "x.wav".into(),
                    base_bpm: 90,
                    ..BackingMetadata::default()
                }),
            })
            .expect("import A");
        let path_x = dir.path().join("assets").join(&hash_x);
        assert!(path_x.is_file());

        // 2. Stale revision on attach_backing must reject and leave zero orphan audio Y on disk.
        let audio_y = minimal_wav(0x22);
        let hash_y = hex_digest(&audio_y);
        let path_y = dir.path().join("assets").join(&hash_y);
        let err = library
            .attach_backing(&entry_a.id, entry_a.revision + 99, "y.wav", audio_y.clone())
            .err()
            .expect("stale revision must fail");
        assert!(err.to_string().contains("曲谱已更新"), "{err}");
        assert!(!path_y.exists(), "failed attach must not leave audio Y on disk");
        assert!(path_x.is_file(), "existing shared audio X must remain intact");

        // 3. Simulate mid-transaction DB failure after writing new asset Y alongside shared asset X:
        //    dropping the uncommitted tx + CreatedAssets must roll back SQLite rows AND delete Y
        //    while keeping pre-existing shared asset X untouched.
        {
            let tx = library
                .conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .expect("begin tx");
            let mut created = CreatedAssets::default();
            let stored_x = store_audio(&tx, &library.assets, &audio_x, &mut created).expect("reuse X");
            assert_eq!(stored_x, hash_x);
            let stored_y = store_audio(&tx, &library.assets, &audio_y, &mut created).expect("stage Y");
            assert_eq!(stored_y, hash_y);
            assert!(path_y.is_file(), "staged file exists before rollback");
            // Intentionally drop tx + created without committing.
        }
        assert!(
            !path_y.exists(),
            "uncommitted newly staged asset Y must be deleted on rollback"
        );
        assert!(
            path_x.is_file(),
            "pre-existing shared asset X must never be deleted by rollback"
        );
        let has_y_row: bool = library
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM media_assets WHERE sha256 = ?1)",
                [&hash_y],
                |row| row.get(0),
            )
            .expect("query media_assets");
        assert!(!has_y_row, "SQLite media_assets row for Y must roll back");

        // 4. Category rename conflict must leave every song in the source category unchanged.
        library.create_category("已占分类").expect("create target");
        let rename_err = library
            .change_category("原声指弹", Some("已占分类"), Some(&entry_a.id))
            .err()
            .expect("conflicting category rename must fail");
        assert!(rename_err.to_string().contains("已存在"), "{rename_err}");
        assert_eq!(
            library.score_meta(&entry_a.id).expect("meta").category,
            "原声指弹"
        );
    }

    #[test]
    fn p17_real_song_audio_ref_verifies_outside_library_and_detects_corruption() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut library = Library::open(dir.path()).expect("open library");
        let audio = minimal_wav(0x5A);
        let (id, added) = library
            .add_real_song_track(
                "demo.wav",
                "audio/wav",
                1_700_000_000,
                RealSongSettings::default(),
                &audio,
            )
            .expect("add real song");
        assert!(added);

        // Resolve ref under short library access, then read & verify without borrowing library.
        let (path, size) = library.real_song_audio_ref(&id).expect("resolve audio ref");
        let verified =
            read_verified_real_song_audio(&path, &id, size).expect("verify outside library");
        assert_eq!(verified, audio);

        // Corrupt a byte on disk and verify SHA-256 check catches it.
        let mut tampered = audio.clone();
        tampered[60] ^= 0xFF;
        fs::write(&path, &tampered).expect("tamper asset");
        let err = read_verified_real_song_audio(&path, &id, size)
            .expect_err("tampered audio must fail verification");
        assert!(err.to_string().contains("校验失败"), "{err}");
    }
}
