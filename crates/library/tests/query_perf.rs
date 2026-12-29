use rusqlite::Connection;
use serde_json::json;
use std::{
    fs,
    path::Path,
    time::Instant,
};
use stringnote_library::{Library, LibrarySort, Summary};
use stringnote_score::{BackingMetadata, PracticePack, Score, decode_json};

const CATEGORIES: [&str; 5] = ["弹唱", "指弹", "电吉他solo", "民谣精选", "未分类"];
const ARTISTS: [&str; 8] = ["许巍", "周杰伦", "朴树", "李志", "陈奕迅", "赵雷", "伍佰", "万能青年旅店"];
const TITLE_PARTS: [&str; 12] = [
    "蓝莲花", "晴天", "平凡之路", "夜曲", "成都", "突然的自我",
    "海阔天空", "光辉岁月", "稻香", "七里香", "斑马斑马", "曾经的你",
];
const KEYS: [&str; 6] = ["C", "G", "D", "A", "Em", "Am"];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> usize {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as usize
    }
}

fn make_synthetic_pack(index: usize, rng: &mut Rng) -> PracticePack {
    let base = TITLE_PARTS[rng.next() % TITLE_PARTS.len()];
    // Include deterministic duplicate titles alongside unique indexed titles.
    let title = if index.is_multiple_of(25) {
        format!("{base}（同名版）")
    } else {
        format!("{base} #{index}")
    };
    let artist = ARTISTS[rng.next() % ARTISTS.len()];
    let category = CATEGORIES[index % CATEGORIES.len()];
    let key = KEYS[index % KEYS.len()];
    let capo = (index % 5).to_string();
    let favorite = index.is_multiple_of(4);
    let lyric_word = if index == 3 || index == 7 {
        "灯塔"
    } else {
        TITLE_PARTS[(index + 3) % TITLE_PARTS.len()]
    };
    let score_json = json!({
        "Title": title,
        "Artist": artist,
        "Category": category,
        "Favorite": favorite,
        "OriginalKey": key,
        "SelectedKey": key,
        "Capo": capo,
        "Bpm": 96,
        "Lines": [{
            "Text": format!("第{}行测试歌词 {} 在晚风里轻轻唱起", index + 1, lyric_word),
            "AltLyrics": [],
            "Chords": [{ "Name": key, "Position": 0, "BeforeChar": false }]
        }],
        "TabSections": []
    });
    let score: Score = decode_json(score_json.to_string().as_bytes()).expect("decode synthetic score");
    let has_backing = index.is_multiple_of(5);
    let backing = if has_backing {
        Some(BackingMetadata {
            audio_entry: "audio/synth.wav".into(),
            original_file_name: "synth.wav".into(),
            base_bpm: 96,
            ..BackingMetadata::default()
        })
    } else {
        None
    };
    let audio = if has_backing {
        // Shared deterministic tiny WAV payload -> deduplicated by content hash in media_assets.
        let mut wav = Vec::from(
            *b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00",
        );
        wav.extend_from_slice(&[0u8; 8]);
        Some(wav)
    } else {
        None
    };
    PracticePack { score, backing, audio }
}

fn populate_library(dir: &Path, count: usize) -> (Library, Vec<String>, f64) {
    let mut lib = Library::open(dir).expect("open library");
    let mut rng = Rng(20261229 + count as u64);
    let start = Instant::now();
    let mut ids = Vec::with_capacity(count);
    for i in 0..count {
        let entry = lib.import(make_synthetic_pack(i, &mut rng)).expect("import song");
        ids.push(entry.id);
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    (lib, ids, elapsed_ms)
}

fn summarize_ms(mut times: Vec<f64>) -> serde_json::Value {
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = times.len();
    let pick = |q: f64| times[((n - 1) as f64 * q).floor() as usize];
    let mean = times.iter().sum::<f64>() / n as f64;
    json!({
        "count": n,
        "medianMs": (pick(0.5) * 1000.0).round() / 1000.0,
        "p95Ms": (pick(0.95) * 1000.0).round() / 1000.0,
        "maxMs": (times[n - 1] * 1000.0).round() / 1000.0,
        "meanMs": (mean * 1000.0).round() / 1000.0,
    })
}

fn measure_warmed<T>(iters: usize, mut f: impl FnMut() -> T) -> (serde_json::Value, T) {
    // 3 warmup iterations, then `iters` measured samples (>= 30 per ROADMAP B8 rules).
    for _ in 0..3 {
        std::hint::black_box(f());
    }
    let mut times = Vec::with_capacity(iters);
    let mut last = None;
    for _ in 0..iters {
        let t0 = Instant::now();
        let val = f();
        times.push(t0.elapsed().as_secs_f64() * 1000.0);
        last = Some(val);
    }
    (summarize_ms(times), last.unwrap())
}

fn summary_signature(rows: &[Summary]) -> Vec<(String, String, String, bool, bool)> {
    rows.iter()
        .map(|r| (r.id.clone(), r.title.clone(), r.category.clone(), r.favorite, r.has_backing))
        .collect()
}

fn reference_brute_force(
    db_path: &Path,
    query: &str,
    favorites_only: bool,
    backing_only: bool,
    category: Option<&str>,
    sort: LibrarySort,
) -> Vec<(String, String, String, bool, bool)> {
    let conn = Connection::open(db_path).expect("open db");
    let mut stmt = conn
        .prepare(
            "SELECT row_id, id, title, COALESCE(NULLIF(trim(category), ''), '未分类'),
                    search_text, content_json,
                    (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL)
             FROM songs",
        )
        .expect("prepare");
    let q = query.trim().to_lowercase();
    let cat_lower = category.map(|c| c.to_lowercase());
    let mut matched: Vec<(i64, String, String, String, bool, bool)> = stmt
        .query_map([], |row| {
            let row_id: i64 = row.get(0)?;
            let id: String = row.get(1)?;
            let title: String = row.get(2)?;
            let cat: String = row.get(3)?;
            let search_text: String = row.get(4)?;
            let json_str: String = row.get(5)?;
            let has_backing: bool = row.get(6)?;
            let val: serde_json::Value = serde_json::from_str(&json_str).unwrap();
            let fav = val.get("Favorite").and_then(|v| v.as_bool()).unwrap_or(false);
            Ok((row_id, id, title, cat, search_text, fav, has_backing))
        })
        .unwrap()
        .filter_map(|r| {
            let (row_id, id, title, cat, search_text, fav, has_backing) = r.unwrap();
            if !q.is_empty() && !search_text.to_lowercase().contains(&q) {
                return None;
            }
            if favorites_only && !fav {
                return None;
            }
            if backing_only && !has_backing {
                return None;
            }
            if let Some(ref c) = cat_lower
                && cat.to_lowercase() != *c
            {
                return None;
            }
            Some((row_id, id, title, cat, fav, has_backing))
        })
        .collect();
    matched.sort_by(|a, b| match sort {
        LibrarySort::Recent => b.0.cmp(&a.0),
        LibrarySort::TitleAsc => a.2.to_lowercase().cmp(&b.2.to_lowercase()).then_with(|| b.0.cmp(&a.0)),
        LibrarySort::BackingFirst => b.5.cmp(&a.5).then_with(|| b.0.cmp(&a.0)),
    });
    matched
        .into_iter()
        .take(200)
        .map(|(_, id, title, cat, fav, has_backing)| (id, title, cat, fav, has_backing))
        .collect()
}

fn explain_plan(conn: &Connection, sql: &str) -> String {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).expect("explain");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("query plan")
        .map(|r| r.unwrap())
        .collect::<Vec<_>>()
        .join(" | ")
}

/// Fast Level-1 correctness regression test (always runs in `cargo test`):
/// verifies every query combination matches brute-force order, counts, navigation
/// (first/mid/last/out-of-filter/missing), mixed-case titles/categories, and read-only legacy v3 without indexes.
#[test]
fn b6_query_equivalence_and_navigation_matrix() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (mut lib, mut ids, _) = populate_library(dir.path(), 120);
    // Add mixed-case ASCII duplicate titles & mixed-case categories to stress COLLATE NOCASE tie-breaking.
    for (title, cat, fav, has_backing) in [
        ("alpha", "Folk", true, true),
        ("Alpha", "folk", false, false),
        ("ALPHA", "FOLK", true, false),
        ("Beta", "Folk", false, true),
    ] {
        let score_json = json!({
            "Title": title,
            "Artist": "CaseTest",
            "Category": cat,
            "Favorite": fav,
            "OriginalKey": "C",
            "SelectedKey": "C",
            "Capo": "0",
            "Lines": [{ "Text": "mixed case test line", "Chords": [] }],
            "TabSections": []
        });
        let score: Score = decode_json(score_json.to_string().as_bytes()).unwrap();
        let entry = lib
            .import(PracticePack {
                score,
                backing: has_backing.then(BackingMetadata::default),
                audio: has_backing.then(|| {
                    let mut wav = Vec::from(*b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00");
                    wav.extend_from_slice(&[0u8; 8]);
                    wav
                }),
            })
            .unwrap();
        ids.push(entry.id);
    }
    let db_path = dir.path().join("stringnote.db");
    let cases: [(&str, bool, bool, Option<&str>, LibrarySort); 18] = [
        ("", false, false, None, LibrarySort::Recent),
        ("", false, false, None, LibrarySort::TitleAsc),
        ("", false, false, None, LibrarySort::BackingFirst),
        ("晴天", false, false, None, LibrarySort::Recent),
        ("灯塔", false, false, None, LibrarySort::Recent),
        ("蓝莲花", false, false, None, LibrarySort::Recent),
        ("蓝莲花", false, false, None, LibrarySort::BackingFirst),
        ("蓝莲花", false, false, None, LibrarySort::TitleAsc),
        ("同名版", false, false, None, LibrarySort::TitleAsc),
        ("绝对不存在的词XYZ", false, false, None, LibrarySort::Recent),
        ("", true, false, None, LibrarySort::Recent),
        ("", true, false, None, LibrarySort::BackingFirst),
        ("", false, true, Some("弹唱"), LibrarySort::BackingFirst),
        ("", false, false, Some("folk"), LibrarySort::TitleAsc),
        ("alpha", false, false, None, LibrarySort::TitleAsc),
        ("周杰伦", true, false, Some("指弹"), LibrarySort::Recent),
        ("周杰伦", true, true, Some("弹唱"), LibrarySort::TitleAsc),
        ("", true, true, Some("指弹"), LibrarySort::BackingFirst),
    ];
    for (q, fav, backing, cat, sort) in cases {
        let actual = lib.search_with_options(q, fav, backing, cat, sort).expect("search");
        let expected = reference_brute_force(&db_path, q, fav, backing, cat, sort);
        assert_eq!(
            summary_signature(&actual),
            expected,
            "mismatch for q={q:?} fav={fav} backing={backing} cat={cat:?} sort={sort:?}"
        );
        // Probe first, middle, last, and missing/out-of-filter IDs!
        let probe_indices: Vec<usize> = if expected.is_empty() {
            vec![]
        } else {
            vec![0, expected.len() / 2, expected.len() - 1]
        };
        for idx in probe_indices {
            let pid = &expected[idx].0;
            let nav = lib.song_navigation(Some(pid), q, fav, backing, cat, sort).expect("nav");
            assert_eq!(nav.total, expected.len(), "total mismatch for q={q:?} sort={sort:?}");
            assert_eq!(nav.position, Some(idx + 1), "pos mismatch for q={q:?} sort={sort:?} idx={idx}");
            assert_eq!(nav.prev_id, idx.checked_sub(1).map(|i| expected[i].0.clone()), "prev mismatch for q={q:?} sort={sort:?} idx={idx}");
            assert_eq!(nav.next_id, expected.get(idx + 1).map(|r| r.0.clone()), "next mismatch for q={q:?} sort={sort:?} idx={idx}");
        }
        let missing_nav = lib.song_navigation(Some("nonexistent-id-0000"), q, fav, backing, cat, sort).expect("missing nav");
        assert_eq!(missing_nav.total, expected.len());
        assert_eq!(missing_nav.position, None);
        assert_eq!(missing_nav.prev_id, None);
        assert_eq!(missing_nav.next_id, None);
    }
    let counts = lib.category_counts().expect("category counts");
    let total_songs: i64 = counts.iter().map(|c| c.songs).sum();
    assert_eq!(total_songs, 124);
    let folk_bucket = counts.iter().find(|c| c.label.eq_ignore_ascii_case("folk")).expect("folk bucket");
    assert_eq!((folk_bucket.songs, folk_bucket.favorites, folk_bucket.backing), (4, 2, 2));

    // Verify old-v3 read-only compatibility even when the new query indexes are absent.
    drop(lib);
    {
        let raw = Connection::open(&db_path).expect("raw open");
        raw.execute_batch(
            "DROP INDEX IF EXISTS idx_songs_title_nocase_row;
             DROP INDEX IF EXISTS idx_songs_backing_row;
             DROP INDEX IF EXISTS idx_songs_category_summary;
             DROP INDEX IF EXISTS idx_songs_favorite_row;",
        )
        .expect("drop indexes");
    }
    let ro = Library::open_read_only(dir.path()).expect("open_read_only without indexes");
    let ro_title = ro.search_with_options("", false, false, None, LibrarySort::TitleAsc).unwrap();
    assert_eq!(summary_signature(&ro_title), reference_brute_force(&db_path, "", false, false, None, LibrarySort::TitleAsc));
    let ro_counts = ro.category_counts().unwrap();
    assert_eq!(ro_counts.iter().map(|c| c.songs).sum::<i64>(), 124);
}

#[test]
fn b6_query_plans_use_indexes_without_full_table_sort() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_lib, _, _) = populate_library(dir.path(), 50);
    let conn = Connection::open(dir.path().join("stringnote.db")).expect("open db");

    let plan_title = explain_plan(
        &conn,
        "SELECT id, title FROM songs ORDER BY title COLLATE NOCASE ASC, row_id DESC LIMIT 200",
    );
    assert!(plan_title.contains("idx_songs_title_nocase_row"), "expected title index, got: {plan_title}");
    assert!(!plan_title.contains("USE TEMP B-TREE FOR ORDER BY"), "unexpected sort: {plan_title}");

    let plan_backing = explain_plan(
        &conn,
        "SELECT id, title FROM songs ORDER BY (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) DESC, row_id DESC LIMIT 200",
    );
    assert!(plan_backing.contains("idx_songs_backing_row"), "expected backing index, got: {plan_backing}");
    assert!(!plan_backing.contains("USE TEMP B-TREE FOR ORDER BY"), "unexpected sort: {plan_backing}");

    let plan_cat_counts = explain_plan(
        &conn,
        "SELECT COALESCE(NULLIF(trim(category), ''), '未分类') AS label,
                (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL) AS hb,
                CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END AS fav,
                COUNT(*) AS cnt
         FROM songs
         GROUP BY COALESCE(NULLIF(trim(category), ''), '未分类') COLLATE NOCASE,
                  (audio_sha256 IS NOT NULL AND backing_json IS NOT NULL),
                  CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END",
    );
    assert!(
        plan_cat_counts.contains("idx_songs_category_summary"),
        "expected category summary index, got: {plan_cat_counts}"
    );
    assert!(
        !plan_cat_counts.contains("USE TEMP B-TREE"),
        "unexpected temp B-tree in category counts: {plan_cat_counts}"
    );

    let plan_fav = explain_plan(
        &conn,
        "SELECT id, title FROM songs WHERE (CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.Favorite') = 1, 0) ELSE 0 END) = 1 ORDER BY row_id DESC LIMIT 200",
    );
    assert!(plan_fav.contains("idx_songs_favorite_row"), "expected partial favorite index, got: {plan_fav}");
    assert!(!plan_fav.contains("USE TEMP B-TREE FOR ORDER BY"), "unexpected sort: {plan_fav}");
}

/// Full B6/B8 benchmark across 100 / 1,000 / 10,000 synthetic songs with EXPLAIN QUERY PLAN.
/// Run with: `cargo test --release -p stringnote-library --test query_perf b6_library_query_benchmark -- --ignored --nocapture`
#[test]
#[ignore = "B6/B8 multi-tier SQLite benchmark (100/1000/10000 songs)"]
fn b6_library_query_benchmark() {
    let mut tiers = Vec::new();
    for count in [100usize, 1_000, 10_000] {
        let dir = tempfile::tempdir().expect("tempdir");
        let (lib, ids, insert_ms) = populate_library(dir.path(), count);
        let db_path = dir.path().join("stringnote.db");
        let db_bytes = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        let mid_id = ids[count / 2].clone();

        let (empty_recent, empty_rows) = measure_warmed(30, || {
            lib.search_with_options("", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (empty_title, _) = measure_warmed(30, || {
            lib.search_with_options("", false, false, None, LibrarySort::TitleAsc).unwrap()
        });
        let (empty_backing, _) = measure_warmed(30, || {
            lib.search_with_options("", false, false, None, LibrarySort::BackingFirst).unwrap()
        });
        let (short_cn, short_rows) = measure_warmed(30, || {
            lib.search_with_options("晴天", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (short_cn_rare, short_rare_rows) = measure_warmed(30, || {
            lib.search_with_options("灯塔", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (fts_cn, fts_rows) = measure_warmed(30, || {
            lib.search_with_options("蓝莲花", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (dup_title, dup_rows) = measure_warmed(30, || {
            lib.search_with_options("同名版", false, false, None, LibrarySort::TitleAsc).unwrap()
        });
        let (no_result, no_rows) = measure_warmed(30, || {
            lib.search_with_options("完全不存在的曲目名999", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (fav_filter, fav_rows) = measure_warmed(30, || {
            lib.search_with_options("", true, false, None, LibrarySort::Recent).unwrap()
        });
        let (cat_filter, cat_rows) = measure_warmed(30, || {
            lib.search_with_options("", false, false, Some("弹唱"), LibrarySort::Recent).unwrap()
        });
        let (nav_unfiltered, nav_res) = measure_warmed(30, || {
            lib.song_navigation(Some(&mid_id), "", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (nav_title, _) = measure_warmed(30, || {
            lib.song_navigation(Some(&mid_id), "", false, false, None, LibrarySort::TitleAsc).unwrap()
        });
        let (nav_backing, _) = measure_warmed(30, || {
            lib.song_navigation(Some(&mid_id), "", false, false, None, LibrarySort::BackingFirst).unwrap()
        });
        let (nav_fts, _) = measure_warmed(30, || {
            lib.song_navigation(Some(&mid_id), "蓝莲花", false, false, None, LibrarySort::Recent).unwrap()
        });
        let (cat_counts, counts_res) = measure_warmed(30, || lib.category_counts().unwrap());

        let ipc_bytes_200 = serde_json::to_vec(&empty_rows).unwrap().len();
        tiers.push(json!({
            "songs": count,
            "insertTotalMs": (insert_ms * 100.0).round() / 100.0,
            "dbBytes": db_bytes,
            "ipcPayloadBytes200": ipc_bytes_200,
            "queries": {
                "emptyRecent": { "timing": empty_recent, "rows": empty_rows.len() },
                "emptyTitleAsc": { "timing": empty_title },
                "emptyBackingFirst": { "timing": empty_backing },
                "shortChinese2Char": { "timing": short_cn, "rows": short_rows.len() },
                "shortChinese2CharRare": { "timing": short_cn_rare, "rows": short_rare_rows.len() },
                "ftsChinese3Char": { "timing": fts_cn, "rows": fts_rows.len() },
                "duplicateTitle": { "timing": dup_title, "rows": dup_rows.len() },
                "noResult": { "timing": no_result, "rows": no_rows.len() },
                "favoritesOnly": { "timing": fav_filter, "rows": fav_rows.len() },
                "categoryOnly": { "timing": cat_filter, "rows": cat_rows.len() },
                "navigationUnfiltered": { "timing": nav_unfiltered, "total": nav_res.total, "pos": nav_res.position },
                "navigationTitleAsc": { "timing": nav_title },
                "navigationBackingFirst": { "timing": nav_backing },
                "navigationFts": { "timing": nav_fts },
                "categoryCounts": { "timing": cat_counts, "categories": counts_res.len() },
            }
        }));
    }
    println!("B6_LIBRARY_BENCH_JSON={}", serde_json::to_string_pretty(&json!({ "tiers": tiers })).unwrap());
}
