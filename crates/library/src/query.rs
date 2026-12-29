//! Read-only score queries, FTS/filtered search, navigation, and category summaries.

use crate::{
    Entry, HistoryState, Library, Result, ScoreNotFoundError, history,
    query_nav::{CATEGORY_LABEL, FAVORITE_EXPR, HAS_BACKING_EXPR, SearchFilter, compute_song_navigation, order_by_sql},
};
use rusqlite::{OptionalExtension, params_from_iter};
use serde::Serialize;
use std::{fs, path::PathBuf};
use stringnote_score::{BackingMetadata, PracticePack, Score, decode_json};

// Edits send the revision through a JavaScript number and increment it on save.
pub(crate) fn read_revision(row: &rusqlite::Row<'_>) -> rusqlite::Result<i64> {
    let index = row.as_ref().column_index("revision")?;
    let revision: i64 = row.get(index)?;
    if !(0..9_007_199_254_740_991).contains(&revision) {
        return Err(rusqlite::Error::IntegralValueOutOfRange(index, revision));
    }
    Ok(revision)
}

#[derive(Serialize)]
pub struct Summary {
    pub has_backing: bool,
    pub backing_bytes: Option<i64>,
    pub legacy_updated_at: Option<String>,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub category: String,
    pub favorite: bool,
    pub key: String,
    pub capo: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreMeta {
    pub id: String,
    pub revision: i64,
    pub title: String,
    pub artist: String,
    pub category: String,
    pub favorite: bool,
    pub has_backing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongNavigation {
    pub total: usize,
    pub position: Option<usize>,
    pub prev_id: Option<String>,
    pub prev_title: Option<String>,
    pub next_id: Option<String>,
    pub next_title: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LibrarySort {
    #[default]
    Recent,
    TitleAsc,
    BackingFirst,
}

#[derive(Serialize)]
pub struct CategoryCount {
    pub label: String,
    pub songs: i64,
    pub favorites: i64,
    pub backing: i64,
}

impl Library {
    pub fn score_meta(&self, id: &str) -> Result<ScoreMeta> {
        let meta = self
            .conn
            .query_row(
                "SELECT id, revision, title, artist, trim(category),
                        COALESCE(json_extract(content_json, '$.Favorite') = 1, 0),
                        (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL)
                 FROM songs WHERE id = ?1",
                [id],
                |row| {
                    Ok(ScoreMeta {
                        id: row.get(0)?,
                        revision: read_revision(row)?,
                        title: row.get(2)?,
                        artist: row.get(3)?,
                        category: row.get(4)?,
                        favorite: row.get(5)?,
                        has_backing: row.get(6)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| ScoreNotFoundError::new(id))?;
        Ok(meta)
    }

    /// Titles needed for the local rehearsal order, without loading scores or activating audio.
    pub fn rehearsal_song_titles(&self, ids: &[String]) -> Result<Vec<(String, String)>> {
        if ids.len() > 60
            || ids
                .iter()
                .any(|id| id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err("曲单曲目编号无效或超过 60 首。".into());
        }
        let mut query = self
            .conn
            .prepare_cached("SELECT title FROM songs WHERE id = ?1")?;
        let mut titles = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(title) = query
                .query_row([id], |row| row.get::<_, String>(0))
                .optional()?
            {
                titles.push((id.clone(), title));
            }
        }
        Ok(titles)
    }

    pub fn load(&self, id: &str) -> Result<Entry> {
        let mut entry = self.load_for_playback(id)?;
        entry.pack.audio = entry
            .audio_path
            .as_ref()
            .map(|path| -> Result<Vec<u8>> {
                if !path.is_file() {
                    return Err("伴奏文件缺失。".into());
                }
                Ok(fs::read(path)?)
            })
            .transpose()?;
        Ok(entry)
    }

    pub fn load_for_playback(&self, id: &str) -> Result<Entry> {
        let (revision, json, hash, backing, history): (
            i64,
            String,
            Option<String>,
            Option<String>,
            HistoryState,
        ) = self
            .conn
            .query_row(
                "SELECT revision, content_json, audio_sha256, backing_json,
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step - 1),
                    EXISTS (SELECT 1 FROM song_history WHERE song_id = songs.id AND step = songs.history_step + 1),
                    history_step
                 FROM songs WHERE id = ?1",
                [id],
                |row| {
                    Ok((
                        read_revision(row)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        HistoryState {
                            can_undo: row.get(4)?,
                            can_redo: row.get(5)?,
                            step: row.get(6)?,
                        },
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| ScoreNotFoundError::new(id))?;
        let audio_path = hash
            .map(|hash| -> Result<PathBuf> {
                if !is_valid_asset_hash(&hash) {
                    return Err("伴奏文件索引无效。".into());
                }
                Ok(self.assets.join(hash))
            })
            .transpose()?;
        let score = decode_score_row(&json)?;
        let backing = backing.as_deref().map(decode_backing_row).transpose()?;
        Ok(Entry {
            id: id.into(),
            revision,
            history,
            audio_path,
            pack: PracticePack {
                score,
                backing,
                audio: None,
            },
        })
    }

    pub fn export_score(&self, id: &str, revision: i64) -> Result<String> {
        history::current_score(&self.conn, id, revision).map(|(_, json)| json)
    }

    pub fn song_count(&self) -> Result<usize> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM songs", [], |row| row.get(0))?;
        Ok(usize::try_from(count)?)
    }

    /// Read recent score content without loading or inspecting any attached audio.
    pub fn recent_scores_for_listening(&self, limit: usize) -> Result<Vec<Score>> {
        let mut stmt = self
            .conn
            .prepare("SELECT content_json FROM songs ORDER BY row_id DESC LIMIT ?1")?;
        let rows = stmt.query_map([limit.min(32) as i64], |row| row.get::<_, String>(0))?;
        let mut scores = Vec::new();
        for json in rows {
            if let Ok(score) = decode_json(json?.as_bytes()) {
                scores.push(score);
            }
        }
        Ok(scores)
    }

    pub fn search(&self, query: &str) -> Result<Vec<Summary>> {
        self.search_filtered(query, false, None)
    }

    pub fn categories(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT label FROM library_categories
             UNION SELECT {CATEGORY_LABEL} COLLATE NOCASE AS label FROM songs
             ORDER BY label COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn category_counts(&self) -> Result<Vec<CategoryCount>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT label, sum(songs), sum(favorites), sum(backing) FROM (
                SELECT label, 0 AS songs, 0 AS favorites, 0 AS backing FROM library_categories
                UNION ALL
                SELECT label,
                       cnt AS songs,
                       cnt * fav AS favorites,
                       cnt * hb AS backing
                FROM (
                    SELECT {CATEGORY_LABEL} AS label,
                           {HAS_BACKING_EXPR} AS hb,
                           {FAVORITE_EXPR} AS fav,
                           COUNT(*) AS cnt
                    FROM songs
                    GROUP BY {CATEGORY_LABEL} COLLATE NOCASE, {HAS_BACKING_EXPR}, {FAVORITE_EXPR}
                )
             ) GROUP BY label COLLATE NOCASE ORDER BY label COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], |row| {
            Ok(CategoryCount {
                label: row.get(0)?,
                songs: row.get(1)?,
                favorites: row.get(2)?,
                backing: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn search_filtered(
        &self,
        query: &str,
        favorites_only: bool,
        category: Option<&str>,
    ) -> Result<Vec<Summary>> {
        self.search_with_options(query, favorites_only, false, category, LibrarySort::Recent)
    }

    pub fn search_with_options(
        &self,
        query: &str,
        favorites_only: bool,
        backing_only: bool,
        category: Option<&str>,
        sort: LibrarySort,
    ) -> Result<Vec<Summary>> {
        let filter = SearchFilter::build(query, favorites_only, backing_only, category);
        let order_by = order_by_sql(sort);
        let mut statement = self.conn.prepare(&format!(
            "SELECT id, title, artist, {CATEGORY_LABEL},
                    {FAVORITE_EXPR} AS favorite,
                    COALESCE(NULLIF(json_extract(content_json, '$.SelectedKey'), ''), json_extract(content_json, '$.OriginalKey'), ''),
                    COALESCE(CAST(json_extract(content_json, '$.Capo') AS TEXT), ''),
                    {HAS_BACKING_EXPR} AS has_backing,
                    CASE WHEN backing_json IS NOT NULL THEN
                        (SELECT size FROM media_assets WHERE sha256 = songs.audio_sha256) END,
                    CASE WHEN json_type(content_json, '$.UpdatedAt') = 'text'
                        THEN json_extract(content_json, '$.UpdatedAt') END
             FROM songs {}
             ORDER BY {order_by} LIMIT 200",
            filter.where_sql()
        ))?;
        let rows = statement.query_map(params_from_iter(filter.params().iter()), |row| {
            Ok(Summary {
                id: row.get(0)?,
                title: row.get(1)?,
                artist: row.get(2)?,
                category: row.get(3)?,
                favorite: row.get(4)?,
                key: row.get(5)?,
                capo: row.get(6)?,
                has_backing: row.get(7)?,
                backing_bytes: row.get(8)?,
                legacy_updated_at: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn song_navigation(
        &self,
        current_id: Option<&str>,
        query: &str,
        favorites_only: bool,
        backing_only: bool,
        category: Option<&str>,
        sort: LibrarySort,
    ) -> Result<SongNavigation> {
        compute_song_navigation(
            &self.conn,
            current_id,
            query,
            favorites_only,
            backing_only,
            category,
            sort,
        )
    }
}

pub(crate) fn is_valid_asset_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn decode_score_row(content_json: &str) -> Result<Score> {
    Ok(decode_json(content_json.as_bytes())?)
}

pub(crate) fn decode_backing_row(backing_json: &str) -> Result<BackingMetadata> {
    Ok(serde_json::from_str(backing_json)?)
}

#[cfg(test)]
mod score_meta_tests {
    use super::*;

    #[test]
    fn score_meta_reads_title_revision_and_favorite_without_opening_audio() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut library = Library::open(dir.path()).expect("open library");
        let mut score = Score::new_lyric_score();
        score.title = "海边灯塔".into();
        let entry = library
            .import(PracticePack {
                score,
                audio: None,
                backing: None,
            })
            .expect("import score");

        let meta = library.score_meta(&entry.id).expect("read score_meta");
        assert_eq!(meta.id, entry.id);
        assert_eq!(meta.revision, entry.revision);
        assert_eq!(meta.title, "海边灯塔");
        assert!(!meta.favorite);

        let updated = library
            .edit(&entry.id, entry.revision, |s| {
                s.set_favorite(true);
                Ok(())
            })
            .expect("toggle favorite");
        let meta_after = library
            .score_meta(&entry.id)
            .expect("read updated score_meta");
        assert_eq!(meta_after.revision, updated.revision);
        assert!(meta_after.favorite);
    }

    #[test]
    fn r5_score_not_found_error_only_fires_when_target_song_row_is_missing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut library = Library::open(dir.path()).expect("open library");
        let mut score = Score::new_lyric_score();
        score.title = "有效曲谱".into();
        let mut wav = Vec::from(*b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00");
        wav.extend_from_slice(&[0u8; 8]);
        let entry = library
            .import(PracticePack {
                score,
                audio: Some(wav),
                backing: Some(BackingMetadata {
                    audio_entry: "audio/a.wav".into(),
                    original_file_name: "a.wav".into(),
                    base_bpm: 90,
                    ..BackingMetadata::default()
                }),
            })
            .expect("import score");

        // 1. Nonexistent score ID yields explicit typed ScoreNotFoundError in both query methods.
        let missing_playback = library
            .load_for_playback("missing-song-id")
            .err()
            .expect("missing playback");
        assert!(missing_playback.is::<ScoreNotFoundError>());
        assert_eq!(
            missing_playback
                .downcast_ref::<ScoreNotFoundError>()
                .unwrap()
                .id,
            "missing-song-id"
        );
        let missing_meta = library
            .score_meta("missing-song-id")
            .expect_err("missing meta");
        assert!(missing_meta.is::<ScoreNotFoundError>());

        // 2. Valid score whose backing media file is missing on disk: load_for_playback succeeds,
        //    and load() fails with a non-ScoreNotFoundError message.
        let asset_path = entry.audio_path.clone().expect("backing audio path");
        fs::remove_file(&asset_path).expect("remove audio asset");
        assert!(library.load_for_playback(&entry.id).is_ok());
        let missing_media = library.load(&entry.id).err().expect("missing media");
        assert!(
            !missing_media.is::<ScoreNotFoundError>(),
            "missing backing media must never return ScoreNotFoundError"
        );

        // 3. Corrupt score JSON on an existing row must NOT return ScoreNotFoundError.
        library
            .conn
            .execute(
                "UPDATE songs SET content_json = '{corrupt' WHERE id = ?1",
                [&entry.id],
            )
            .expect("corrupt json");
        let corrupt_err = library
            .load_for_playback(&entry.id)
            .err()
            .expect("corrupt json must fail");
        assert!(
            !corrupt_err.is::<ScoreNotFoundError>(),
            "corrupt JSON on existing score must never return ScoreNotFoundError"
        );

        // 4. Unrelated SQLite query error (dropped song_history table) must NOT return ScoreNotFoundError.
        library
            .conn
            .execute("DROP TABLE song_history", [])
            .expect("drop song_history");
        let sql_err = library
            .load_for_playback(&entry.id)
            .err()
            .expect("broken schema must fail");
        assert!(
            !sql_err.is::<ScoreNotFoundError>(),
            "unrelated DB failure must never return ScoreNotFoundError"
        );
    }
}
