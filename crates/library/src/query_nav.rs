//! Parameterized SQL filter builder and index-aware navigation queries (B6).

use crate::{LibrarySort, Result, SongNavigation};
use rusqlite::{Connection, OptionalExtension, Params, params, params_from_iter, types::Value};

pub(crate) const CATEGORY_LABEL: &str = "COALESCE(NULLIF(trim(category), ''), '未分类')";
pub(crate) const HAS_BACKING_EXPR: &str = "(audio_sha256 IS NOT NULL AND backing_json IS NOT NULL)";
pub(crate) const FAVORITE_EXPR: &str =
    "CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END";

/// Non-breaking v3 query indexes created idempotently on writable open and restore.
/// Older v3 databases remain 100% readable via `open_read_only` without requiring these indexes.
pub(crate) const QUERY_INDEX_SCHEMA: &str = "
CREATE INDEX IF NOT EXISTS idx_songs_title_nocase_row
    ON songs (title COLLATE NOCASE ASC, row_id DESC);
CREATE INDEX IF NOT EXISTS idx_songs_backing_row
    ON songs ((audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) DESC, row_id DESC);
CREATE INDEX IF NOT EXISTS idx_songs_category_summary
    ON songs (
        COALESCE(NULLIF(trim(category), ''), '未分类') COLLATE NOCASE,
        (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL),
        CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END,
        row_id DESC
    );
CREATE INDEX IF NOT EXISTS idx_songs_favorite_row
    ON songs (row_id DESC)
    WHERE (CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END) = 1;";

pub(crate) struct SearchFilter {
    clauses: Vec<String>,
    params: Vec<Value>,
}

impl SearchFilter {
    pub(crate) fn build(
        query: &str,
        favorites_only: bool,
        backing_only: bool,
        category: Option<&str>,
    ) -> Self {
        let mut clauses = Vec::new();
        let mut params = Vec::new();
        let query = query.trim();
        if !query.is_empty() {
            if query.chars().count() >= 3 && !query.contains('\0') {
                params.push(Value::Text(format!("\"{}\"", query.replace('"', "\"\""))));
                clauses.push(format!(
                    "row_id IN (SELECT rowid FROM songs_fts WHERE songs_fts MATCH ?{})",
                    params.len()
                ));
            } else {
                params.push(Value::Text(query.to_owned()));
                clauses.push(format!("instr(lower(search_text), lower(?{})) > 0", params.len()));
            }
        }
        if favorites_only {
            clauses.push(format!("({FAVORITE_EXPR}) = 1"));
        }
        if let Some(cat) = category {
            params.push(Value::Text(cat.to_owned()));
            clauses.push(format!("{CATEGORY_LABEL} COLLATE NOCASE = ?{}", params.len()));
        }
        if backing_only {
            clauses.push(format!("{HAS_BACKING_EXPR} = 1"));
        }
        Self { clauses, params }
    }

    pub(crate) fn is_unfiltered(&self) -> bool {
        self.clauses.is_empty()
    }

    pub(crate) fn where_sql(&self) -> String {
        if self.clauses.is_empty() { String::new() } else { format!("WHERE {}", self.clauses.join(" AND ")) }
    }

    pub(crate) fn and_sql(&self) -> String {
        if self.clauses.is_empty() { String::new() } else { format!(" AND {}", self.clauses.join(" AND ")) }
    }

    pub(crate) fn params(&self) -> &[Value] {
        &self.params
    }
}

pub(crate) fn order_by_sql(sort: LibrarySort) -> &'static str {
    match sort {
        LibrarySort::Recent => "row_id DESC",
        LibrarySort::TitleAsc => "title COLLATE NOCASE ASC, row_id DESC",
        LibrarySort::BackingFirst => "(audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) DESC, row_id DESC",
    }
}

fn query_i64(conn: &Connection, sql: &str, p: impl Params) -> Result<i64> {
    Ok(conn.query_row(sql, p, |r| r.get(0))?)
}

fn query_pair(conn: &Connection, sql: &str, p: impl Params) -> Result<Option<(String, String)>> {
    Ok(conn.query_row(sql, p, |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
}

fn build_nav(total: i64, before: i64, prev: Option<(String, String)>, next: Option<(String, String)>) -> SongNavigation {
    SongNavigation {
        total: usize::try_from(total).unwrap_or(0),
        position: usize::try_from(before + 1).ok(),
        prev_id: prev.as_ref().map(|p| p.0.clone()),
        prev_title: prev.map(|p| p.1),
        next_id: next.as_ref().map(|n| n.0.clone()),
        next_title: next.map(|n| n.1),
    }
}

fn lookup_by_row_id(conn: &Connection, row_id: Option<i64>) -> Result<Option<(String, String)>> {
    let Some(rid) = row_id else { return Ok(None); };
    query_pair(conn, "SELECT id, title FROM songs WHERE row_id = ?1", [rid])
}

fn nav_recent_unfiltered(conn: &Connection, target_row_id: i64) -> Result<SongNavigation> {
    let total = query_i64(conn, "SELECT COUNT(*) FROM songs", [])?;
    let before = query_i64(conn, "SELECT COUNT(*) FROM songs WHERE row_id > ?1", [target_row_id])?;
    let prev = query_pair(conn, "SELECT id, title FROM songs WHERE row_id > ?1 ORDER BY row_id ASC LIMIT 1", [target_row_id])?;
    let next = query_pair(conn, "SELECT id, title FROM songs WHERE row_id < ?1 ORDER BY row_id DESC LIMIT 1", [target_row_id])?;
    Ok(build_nav(total, before, prev, next))
}

fn nav_title_unfiltered(conn: &Connection, target_row_id: i64, target_title: &str) -> Result<SongNavigation> {
    let total = query_i64(conn, "SELECT COUNT(*) FROM songs", [])?;
    let before_lt = query_i64(conn, "SELECT COUNT(*) FROM songs WHERE title COLLATE NOCASE < ?1", [target_title])?;
    let before_eq = query_i64(
        conn,
        "SELECT COUNT(*) FROM songs WHERE title COLLATE NOCASE = ?1 AND row_id > ?2",
        params![target_title, target_row_id],
    )?;
    let prev = match query_pair(
        conn,
        "SELECT id, title FROM songs WHERE title COLLATE NOCASE = ?1 AND row_id > ?2 ORDER BY row_id ASC LIMIT 1",
        params![target_title, target_row_id],
    )? {
        Some(hit) => Some(hit),
        None => query_pair(
            conn,
            "SELECT id, title FROM songs WHERE title COLLATE NOCASE < ?1 ORDER BY title COLLATE NOCASE DESC, row_id ASC LIMIT 1",
            [target_title],
        )?,
    };
    let next = match query_pair(
        conn,
        "SELECT id, title FROM songs WHERE title COLLATE NOCASE = ?1 AND row_id < ?2 ORDER BY row_id DESC LIMIT 1",
        params![target_title, target_row_id],
    )? {
        Some(hit) => Some(hit),
        None => query_pair(
            conn,
            "SELECT id, title FROM songs WHERE title COLLATE NOCASE > ?1 ORDER BY title COLLATE NOCASE ASC, row_id DESC LIMIT 1",
            [target_title],
        )?,
    };
    Ok(build_nav(total, before_lt + before_eq, prev, next))
}

fn nav_backing_unfiltered(conn: &Connection, target_row_id: i64, target_has_backing: i64) -> Result<SongNavigation> {
    let total = query_i64(conn, "SELECT COUNT(*) FROM songs", [])?;
    let (before, prev, next) = if target_has_backing == 1 {
        let before = query_i64(conn, &format!("SELECT COUNT(*) FROM songs WHERE {HAS_BACKING_EXPR} = 1 AND row_id > ?1"), [target_row_id])?;
        let prev = query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 1 AND row_id > ?1 ORDER BY row_id ASC LIMIT 1"), [target_row_id])?;
        let next = match query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 1 AND row_id < ?1 ORDER BY row_id DESC LIMIT 1"), [target_row_id])? {
            Some(hit) => Some(hit),
            None => query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 0 ORDER BY row_id DESC LIMIT 1"), [])?,
        };
        (before, prev, next)
    } else {
        let backing_total = query_i64(conn, &format!("SELECT COUNT(*) FROM songs WHERE {HAS_BACKING_EXPR} = 1"), [])?;
        let before_same = query_i64(conn, &format!("SELECT COUNT(*) FROM songs WHERE {HAS_BACKING_EXPR} = 0 AND row_id > ?1"), [target_row_id])?;
        let prev = match query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 0 AND row_id > ?1 ORDER BY row_id ASC LIMIT 1"), [target_row_id])? {
            Some(hit) => Some(hit),
            None => query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 1 ORDER BY row_id ASC LIMIT 1"), [])?,
        };
        let next = query_pair(conn, &format!("SELECT id, title FROM songs WHERE {HAS_BACKING_EXPR} = 0 AND row_id < ?1 ORDER BY row_id DESC LIMIT 1"), [target_row_id])?;
        (backing_total + before_same, prev, next)
    };
    Ok(build_nav(total, before, prev, next))
}

fn nav_single_pass_filtered(conn: &Connection, sql: &str, all_params: &[Value]) -> Result<SongNavigation> {
    let (total, before, prev_rid, next_rid): (i64, i64, Option<i64>, Option<i64>) =
        conn.query_row(sql, params_from_iter(all_params.iter()), |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
    Ok(build_nav(
        total,
        before,
        lookup_by_row_id(conn, prev_rid)?,
        lookup_by_row_id(conn, next_rid)?,
    ))
}

fn nav_recent_filtered(conn: &Connection, filter: &SearchFilter, target_row_id: i64) -> Result<SongNavigation> {
    let mut all_params = filter.params().to_vec();
    all_params.push(Value::Integer(target_row_id));
    let t = all_params.len();
    let sql = format!(
        "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN row_id > ?{t} THEN 1 ELSE 0 END), 0),
                MIN(CASE WHEN row_id > ?{t} THEN row_id END),
                MAX(CASE WHEN row_id < ?{t} THEN row_id END)
         FROM songs {}",
        filter.where_sql()
    );
    nav_single_pass_filtered(conn, &sql, &all_params)
}

fn nav_backing_filtered(
    conn: &Connection,
    filter: &SearchFilter,
    target_row_id: i64,
    target_has_backing: i64,
) -> Result<SongNavigation> {
    let mut all_params = filter.params().to_vec();
    all_params.push(Value::Integer(target_row_id));
    let t = all_params.len();
    let sql = if target_has_backing == 1 {
        format!(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN {HAS_BACKING_EXPR} = 1 AND row_id > ?{t} THEN 1 ELSE 0 END), 0),
                    MIN(CASE WHEN {HAS_BACKING_EXPR} = 1 AND row_id > ?{t} THEN row_id END),
                    COALESCE(
                        MAX(CASE WHEN {HAS_BACKING_EXPR} = 1 AND row_id < ?{t} THEN row_id END),
                        MAX(CASE WHEN {HAS_BACKING_EXPR} = 0 THEN row_id END)
                    )
             FROM songs {}",
            filter.where_sql()
        )
    } else {
        format!(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN {HAS_BACKING_EXPR} = 1 OR row_id > ?{t} THEN 1 ELSE 0 END), 0),
                    COALESCE(
                        MIN(CASE WHEN {HAS_BACKING_EXPR} = 0 AND row_id > ?{t} THEN row_id END),
                        MIN(CASE WHEN {HAS_BACKING_EXPR} = 1 THEN row_id END)
                    ),
                    MAX(CASE WHEN {HAS_BACKING_EXPR} = 0 AND row_id < ?{t} THEN row_id END)
             FROM songs {}",
            filter.where_sql()
        )
    };
    nav_single_pass_filtered(conn, &sql, &all_params)
}

fn nav_title_filtered(conn: &Connection, filter: &SearchFilter, target_id: &str) -> Result<Option<SongNavigation>> {
    let mut all_params = filter.params().to_vec();
    all_params.push(Value::Text(target_id.to_owned()));
    let tid = all_params.len();
    let order = order_by_sql(LibrarySort::TitleAsc);
    let sql = format!(
        "WITH filtered AS (SELECT id, title, row_id FROM songs {}),
         numbered AS (
             SELECT id,
                    ROW_NUMBER() OVER (ORDER BY {order}) AS pos,
                    COUNT(*) OVER () AS total,
                    LAG(id) OVER (ORDER BY {order}) AS prev_id,
                    LAG(title) OVER (ORDER BY {order}) AS prev_title,
                    LEAD(id) OVER (ORDER BY {order}) AS next_id,
                    LEAD(title) OVER (ORDER BY {order}) AS next_title
             FROM filtered
         )
         SELECT total, pos, prev_id, prev_title, next_id, next_title
         FROM numbered WHERE id = ?{tid}",
        filter.where_sql()
    );
    let hit = conn
        .query_row(&sql, params_from_iter(all_params.iter()), |row| {
            let total: i64 = row.get(0)?;
            let pos: i64 = row.get(1)?;
            Ok(SongNavigation {
                total: usize::try_from(total).unwrap_or(0),
                position: usize::try_from(pos).ok(),
                prev_id: row.get(2)?,
                prev_title: row.get(3)?,
                next_id: row.get(4)?,
                next_title: row.get(5)?,
            })
        })
        .optional()?;
    Ok(hit)
}

pub(crate) fn compute_song_navigation(
    conn: &Connection,
    current_id: Option<&str>,
    query: &str,
    favorites_only: bool,
    backing_only: bool,
    category: Option<&str>,
    sort: LibrarySort,
) -> Result<SongNavigation> {
    let filter = SearchFilter::build(query, favorites_only, backing_only, category);
    if let Some(target_id) = current_id.map(str::trim).filter(|id| !id.is_empty()) {
        let mut check_params = filter.params().to_vec();
        check_params.push(Value::Text(target_id.to_owned()));
        let tid = check_params.len();
        let target: Option<(i64, String, i64)> = conn
            .query_row(
                &format!(
                    "SELECT row_id, title, {HAS_BACKING_EXPR} FROM songs WHERE id = ?{tid}{}",
                    filter.and_sql()
                ),
                params_from_iter(check_params.iter()),
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((row_id, title, has_backing)) = target {
            return match (filter.is_unfiltered(), sort) {
                (true, LibrarySort::Recent) => nav_recent_unfiltered(conn, row_id),
                (true, LibrarySort::TitleAsc) => nav_title_unfiltered(conn, row_id, &title),
                (true, LibrarySort::BackingFirst) => nav_backing_unfiltered(conn, row_id, has_backing),
                (false, LibrarySort::Recent) => nav_recent_filtered(conn, &filter, row_id),
                (false, LibrarySort::BackingFirst) => nav_backing_filtered(conn, &filter, row_id, has_backing),
                (false, LibrarySort::TitleAsc) => match nav_title_filtered(conn, &filter, target_id)? {
                    Some(found) => Ok(found),
                    None => count_only_navigation(conn, &filter),
                },
            };
        }
    }
    count_only_navigation(conn, &filter)
}

fn count_only_navigation(conn: &Connection, filter: &SearchFilter) -> Result<SongNavigation> {
    let total = query_i64(
        conn,
        &format!("SELECT COUNT(*) FROM songs {}", filter.where_sql()),
        params_from_iter(filter.params().iter()),
    )?;
    Ok(SongNavigation {
        total: usize::try_from(total).unwrap_or(0),
        position: None,
        prev_id: None,
        prev_title: None,
        next_id: None,
        next_title: None,
    })
}
