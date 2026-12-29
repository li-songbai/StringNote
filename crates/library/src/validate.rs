//! Shared pre-restore and pre-export staged database content validation (R6).
//!
//! Validates SQLite structure, foreign keys, every song's decoded `Score` JSON,
//! `BackingMetadata` JSON, media asset references, current `history_step`, and
//! every `song_history` zlib snapshot row-by-row (streaming one row at a time to
//! avoid decompressing the entire library history into memory simultaneously).
//!
//! Diagnostic errors report the source, failure category, and locatable record
//! identifier (`song_id`, optional `step`) without ever logging lyrics, audio,
//! or full JSON payloads.

use crate::{Result, history, query};
use rusqlite::{Connection, OptionalExtension, params};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ValidationSource {
    BackupArchive,
    LocalSnapshot,
    BackupExport,
}

impl ValidationSource {
    fn label(self) -> &'static str {
        match self {
            Self::BackupArchive => "整库备份",
            Self::LocalSnapshot => "本机历史快照",
            Self::BackupExport => "整库备份导出（源库损坏）",
        }
    }

    fn outcome_note(self) -> &'static str {
        match self {
            Self::BackupArchive | Self::LocalSnapshot => "当前曲库未修改。",
            Self::BackupExport => "已中止导出，原有备份未覆盖。",
        }
    }

    fn error(self, category: &str, locator: Option<String>, reason: &str) -> String {
        match locator {
            Some(locator) => format!(
                "{}校验失败（{} · {}）：{} {}",
                self.label(),
                category,
                locator,
                reason,
                self.outcome_note()
            ),
            None => format!(
                "{}校验失败（{}）：{} {}",
                self.label(),
                category,
                reason,
                self.outcome_note()
            ),
        }
    }
}

/// Fast structural integrity check safe to run BEFORE any legacy schema migration DDL.
pub(crate) fn check_sqlite_integrity(db: &Connection, source: ValidationSource) -> Result<()> {
    let integrity: String = db
        .query_row("PRAGMA integrity_check(1)", [], |row| row.get(0))
        .map_err(|_| source.error("数据库完整性", None, "无法读取 SQLite 完整性检查结果。"))?;
    if integrity != "ok" {
        return Err(source
            .error("数据库完整性", None, "SQLite 完整性校验未通过。")
            .into());
    }
    Ok(())
}

/// Validates a staged v3 database row-by-row after any necessary legacy schema migrations
/// and before installing assets, creating a safety snapshot, exporting, or replacing the live DB.
pub(crate) fn validate_staged_database(db: &Connection, source: ValidationSource) -> Result<()> {
    check_sqlite_integrity(db, source)?;

    for (table_label, probe_sql) in [
        (
            "songs",
            "SELECT id, content_json, revision, history_step, audio_sha256, backing_json FROM songs",
        ),
        ("song_history", "SELECT song_id, step, snapshot FROM song_history"),
        ("songs_fts", "SELECT rowid FROM songs_fts"),
        ("library_categories", "SELECT label FROM library_categories"),
        ("media_assets", "SELECT sha256, size FROM media_assets"),
    ] {
        db.prepare(probe_sql).map_err(|_| {
            source.error(
                "数据表结构",
                Some(format!("table={table_label}")),
                "缺少必需的数据表或字段。",
            )
        })?;
    }

    // 1. Stream `songs` one row at a time: decode Score JSON, BackingMetadata JSON,
    //    verify media asset reference pairing, and verify current `history_step`.
    {
        let mut media_exists =
            db.prepare("SELECT EXISTS(SELECT 1 FROM media_assets WHERE sha256 = ?1)")?;
        let mut history_stats = db.prepare(
            "SELECT COUNT(*),
                    EXISTS(SELECT 1 FROM song_history WHERE song_id = ?1 AND step = ?2)
             FROM song_history
             WHERE song_id = ?1",
        )?;
        let mut stmt = db.prepare(
            "SELECT row_id, id, content_json, audio_sha256, backing_json, history_step,
                    revision, title, artist, category, search_text
             FROM songs
             ORDER BY row_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let row_id: i64 = row.get(0).map_err(|_| {
                source.error("曲谱记录", None, "曲谱行号类型无效。")
            })?;
            let song_id: String = row.get(1).map_err(|_| {
                source.error(
                    "曲谱记录",
                    Some(format!("row_id={row_id}")),
                    "曲谱编号字段不是有效文本。",
                )
            })?;
            if song_id.trim().is_empty() {
                return Err(source
                    .error(
                        "曲谱记录",
                        Some(format!("row_id={row_id}")),
                        "曲谱编号为空。",
                    )
                    .into());
            }
            let locator = format!("song_id={song_id}");
            query::read_revision(row).map_err(|_| {
                source.error("曲谱修订号", Some(locator.clone()), "修订号类型或范围无效。")
            })?;
            for (field, label) in [
                ("title", "曲谱标题"),
                ("artist", "曲谱作者"),
                ("category", "曲谱分类"),
                ("search_text", "曲谱搜索文本"),
            ] {
                row.get_ref(field)?.as_str().map_err(|_| {
                    source.error(label, Some(locator.clone()), "字段不是有效文本。")
                })?;
            }

            let content_json: String = row.get(2).map_err(|_| {
                source.error("曲谱正文", Some(locator.clone()), "曲谱正文不是有效文本。")
            })?;
            // Reuse `query::decode_score_row` (`decode_json::<Score>`) so legacy & default fields match runtime reads.
            query::decode_score_row(&content_json).map_err(|_| {
                source.error(
                    "曲谱正文",
                    Some(locator.clone()),
                    "曲谱 JSON 无法解析为有效曲谱。",
                )
            })?;

            let audio_sha256: Option<String> = row.get(3).map_err(|_| {
                source.error("伴奏引用", Some(locator.clone()), "伴奏摘要字段类型无效。")
            })?;
            if let Some(hash) = audio_sha256.as_deref() {
                if !query::is_valid_asset_hash(hash) {
                    return Err(source
                        .error("伴奏引用", Some(locator.clone()), "伴奏摘要格式无效。")
                        .into());
                }
                let exists: bool = media_exists.query_row([hash], |r| r.get(0))?;
                if !exists {
                    return Err(source
                        .error(
                            "伴奏引用",
                            Some(locator.clone()),
                            "伴奏引用在媒体索引表中不存在。",
                        )
                        .into());
                }
            }

            let backing_json: Option<String> = row.get(4).map_err(|_| {
                source.error(
                    "伴奏元数据",
                    Some(locator.clone()),
                    "伴奏元数据字段不是有效文本。",
                )
            })?;
            if let Some(raw_backing) = backing_json.as_deref() {
                if audio_sha256.is_none() {
                    return Err(source
                        .error(
                            "伴奏引用",
                            Some(locator.clone()),
                            "存在伴奏元数据但缺少对应的音频摘要引用。",
                        )
                        .into());
                }
                query::decode_backing_row(raw_backing).map_err(|_| {
                    source.error(
                        "伴奏元数据",
                        Some(locator.clone()),
                        "伴奏元数据 JSON 无法解析。",
                    )
                })?;
            }

            let history_step: i64 = row.get(5).map_err(|_| {
                source.error("历史步骤", Some(locator.clone()), "当前历史步骤字段类型无效。")
            })?;
            if history_step < 0 {
                return Err(source
                    .error(
                        "历史步骤",
                        Some(format!("song_id={song_id}, step={history_step}")),
                        "当前历史步骤不能为负数。",
                    )
                    .into());
            }
            let (history_count, has_current_step): (i64, bool) = history_stats
                .query_row(params![&song_id, history_step], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            if history_count == 0 {
                if history_step != 0 {
                    return Err(source
                        .error(
                            "历史步骤",
                            Some(format!("song_id={song_id}, step={history_step}")),
                            "当前历史位置指向的修订快照缺失。",
                        )
                        .into());
                }
            } else if !has_current_step {
                return Err(source
                    .error(
                        "历史步骤",
                        Some(format!("song_id={song_id}, step={history_step}")),
                        "当前历史位置在修订记录中不可用。",
                    )
                    .into());
            }
        }
    }

    // 2. Stream `song_history` one row at a time: bounded zlib decompress (<= 16 MiB)
    //    and `Score` JSON decode. Each decompressed buffer is dropped before reading the next row.
    {
        let mut stmt = db.prepare(
            "SELECT song_id, step, snapshot
             FROM song_history
             ORDER BY song_id, step",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let song_id: String = row.get(0).map_err(|_| {
                source.error("历史修订快照", None, "历史记录的曲谱编号类型无效。")
            })?;
            let step: i64 = row.get(1).map_err(|_| {
                source.error(
                    "历史步骤",
                    Some(format!("song_id={song_id}")),
                    "历史记录步骤号类型无效。",
                )
            })?;
            let locator = format!("song_id={song_id}, step={step}");
            if step < 0 {
                return Err(source
                    .error("历史步骤", Some(locator), "历史记录步骤号不能为负数。")
                    .into());
            }
            let snapshot: Vec<u8> = row.get(2).map_err(|_| {
                source.error(
                    "历史修订快照",
                    Some(locator.clone()),
                    "历史修订快照不是有效的二进制数据。",
                )
            })?;
            history::decode_history_snapshot(&snapshot).map_err(|_| {
                source.error(
                    "历史修订快照",
                    Some(locator),
                    "历史修订快照无法解压、超出体积上限或无法解析为有效曲谱。",
                )
            })?;
        }
    }

    // 3. Verify all remaining foreign key constraints (e.g. orphan `song_history`,
    //    `history_bpm`, `real_song_tracks`, etc.).
    let fk_violation: Option<(String, Option<i64>, String)> = db
        .prepare("PRAGMA foreign_key_check")?
        .query_row([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .optional()?;
    if let Some((table, row_id, parent)) = fk_violation {
        let locator = match row_id {
            Some(id) => format!("table={table}, rowid={id}, parent={parent}"),
            None => format!("table={table}, parent={parent}"),
        };
        return Err(source
            .error("外键引用", Some(locator), "存在失效的外键关联。")
            .into());
    }

    Ok(())
}
