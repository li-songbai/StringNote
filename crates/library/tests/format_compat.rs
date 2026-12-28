//! P2-1 end-to-end persistence compatibility tests:
//! 1. Full complex score lifecycle: Import (.xianpu.zip) -> Edit (lyrics/UTF-16 chords/TAB/header BPM/
//!    practice settings) -> Undo -> Redo -> Reopen Library -> Re-export (.xianpu.zip & .xianpu.json)
//!    -> Re-import into fresh Library, verifying UTF-16 BeforeChar, TAB playback steps, volta/GP routes,
//!    unknown fields across all 8 levels (including BackingMetadata), and FTS search consistency.
//! 2. Schema upgrade & recovery boundaries: interrupted v1->v3 and v2->v3 upgrade rollback + retry,
//!    unknown future schema version rejection (open/open_existing/open_read_only/restore_backup),
//!    and schema v2 backup ZIP restore preserving pre-existing zlib history snapshots.

use flate2::{Compression, write::ZlibEncoder};
use rusqlite::{Connection, params};
use serde_json::Value;
use std::{
    fs,
    io::{Cursor, Write},
};
use stringnote_library::{HistoryAction, Library};
use stringnote_score::{
    BackingMetadata, PracticePack, Score, ScoreHeaderEdit, TabEdit, decode_json, decode_score_file,
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

fn corpus() -> Value {
    serde_json::from_str(include_str!(
        "../../score/tests/fixtures/format_compat_corpus.json"
    ))
    .expect("format_compat_corpus.json must be valid JSON")
}

fn make_pcm_wav(marker: i16) -> Vec<u8> {
    let sample_rate = 16_000u32;
    let frames = 1_600u32;
    let data_bytes = frames * 2;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..frames {
        let sample = if i % 2 == 0 { marker } else { -marker };
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

fn create_v1_schema_db(db_path: &std::path::Path, song_id: &str, score: &Score) {
    let conn = Connection::open(db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO schema_meta VALUES ('version', '1');
         CREATE TABLE media_assets (sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL);
         CREATE TABLE songs (
             row_id INTEGER PRIMARY KEY,
             id TEXT NOT NULL UNIQUE,
             revision INTEGER NOT NULL DEFAULT 0,
             title TEXT NOT NULL,
             artist TEXT NOT NULL,
             category TEXT NOT NULL,
             search_text TEXT NOT NULL,
             content_json TEXT NOT NULL,
             audio_sha256 TEXT REFERENCES media_assets(sha256),
             backing_json TEXT,
             legacy_id TEXT UNIQUE
         );
         CREATE VIRTUAL TABLE songs_fts USING fts5(
             search_text, content='songs', content_rowid='row_id', tokenize='trigram'
         );
         CREATE TRIGGER songs_insert AFTER INSERT ON songs BEGIN
             INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
         END;
         CREATE TRIGGER songs_update AFTER UPDATE OF search_text ON songs BEGIN
             INSERT INTO songs_fts(songs_fts, rowid, search_text) VALUES ('delete', old.row_id, old.search_text);
             INSERT INTO songs_fts(rowid, search_text) VALUES (new.row_id, new.search_text);
         END;",
    )
    .unwrap();
    let json = serde_json::to_string(score).unwrap();
    conn.execute(
        "INSERT INTO songs(id, revision, title, artist, category, search_text, content_json)
         VALUES (?1, 4, ?2, ?3, ?4, ?5, ?6)",
        params![
            song_id,
            score.title,
            score.artist(),
            score.category(),
            format!("{}\n{}", score.title, score.lines[0].text),
            json,
        ],
    )
    .unwrap();
}

fn create_v2_schema_db(
    db_path: &std::path::Path,
    song_id: &str,
    step0_score: &Score,
    step1_score: &Score,
) {
    create_v1_schema_db(db_path, song_id, step1_score);
    let conn = Connection::open(db_path).unwrap();
    conn.execute_batch(
        "ALTER TABLE songs ADD COLUMN history_step INTEGER NOT NULL DEFAULT 0;
         CREATE TABLE song_history (
             song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
             step INTEGER NOT NULL,
             snapshot BLOB NOT NULL,
             PRIMARY KEY(song_id, step)
         ) WITHOUT ROWID;
         UPDATE schema_meta SET value = '2' WHERE key = 'version';",
    )
    .unwrap();
    let compress = |score: &Score| {
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(serde_json::to_string(score).unwrap().as_bytes())
            .unwrap();
        enc.finish().unwrap()
    };
    conn.execute(
        "UPDATE songs SET history_step = 1, revision = 5 WHERE id = ?1",
        [song_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO song_history(song_id, step, snapshot) VALUES (?1, 0, ?2)",
        params![song_id, compress(step0_score)],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO song_history(song_id, step, snapshot) VALUES (?1, 1, ?2)",
        params![song_id, compress(step1_score)],
    )
    .unwrap();
}

fn zip_backup_db(db_path: &std::path::Path, songs: usize) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    writer.start_file("manifest.json", opts).unwrap();
    writer
        .write_all(
            serde_json::json!({
                "format": "stringnote-library-backup",
                "version": 1,
                "songs": songs,
                "assets": 0
            })
            .to_string()
            .as_bytes(),
        )
        .unwrap();
    writer.start_file("stringnote.db", opts).unwrap();
    writer.write_all(&fs::read(db_path).unwrap()).unwrap();
    writer.finish().unwrap().into_inner()
}

#[test]
fn p21_complex_score_full_lifecycle_import_edit_undo_redo_reopen_reexport_reimport() {
    let fixture = corpus();
    let initial_score: Score = decode_score_file(
        serde_json::to_vec(&fixture["complexRoundTripScore"])
            .unwrap()
            .as_slice(),
    )
    .expect("decode complex score");
    let initial_backing: BackingMetadata = decode_json(
        serde_json::to_vec(&fixture["backingMetadataWithNullsAndExtensions"])
            .unwrap()
            .as_slice(),
    )
    .expect("decode backing metadata");
    let wav = make_pcm_wav(8_192);

    // Stage 1: Pack into .xianpu.zip and import into Library A.
    let initial_pack_bytes = PracticePack {
        score: initial_score.clone(),
        backing: Some(initial_backing),
        audio: Some(wav.clone()),
    }
    .into_archive()
    .expect("build initial practice pack");
    let unpacked = PracticePack::read(Cursor::new(&initial_pack_bytes)).expect("read initial pack");

    let lib_a_dir = tempfile::tempdir().unwrap();
    let (song_id, final_revision, expected_s0_after_redo, expected_s1_after_redo) = {
        let mut lib = Library::open(lib_a_dir.path()).unwrap();
        let imported = lib.import(unpacked).expect("import into library A");
        let mut rev = imported.revision;

        // Stage 2a: Edit lyric text (prepending '深' auto-remaps UTF-16 chords across 🎸 and sorts
        // by (position, !before_char): Am7@(0,true), G6@(4,true), Fmaj7@(4,false), Cadd9@(8,false)),
        // then relocate chord 2 (Fmaj7) to UTF-16 offset 5 with BeforeChar=false.
        let s1 = lib
            .edit(&imported.id, rev, |score| {
                score.lines[0].edit_text("深夜🎸风e\u{0301}起");
                score.relocate_chord(0, 2, 0, 5, false)
            })
            .expect("lyric + chord edit");
        rev = s1.revision;
        assert_eq!(s1.score.lines[0].text, "深夜🎸风e\u{0301}起");
        assert_eq!(
            s1.score.lines[0]
                .chords
                .iter()
                .map(|c| (c.name.as_str(), c.position, c.before_char))
                .collect::<Vec<_>>(),
            vec![
                ("Am7", 0, true),
                ("G6", 4, true),
                ("Fmaj7", 5, false),
                ("Cadd9", 8, false),
            ]
        );

        // Stage 2b: Edit a TAB note in section 0 bar 2 (ending 2) without breaking volta route or extensions
        let s2 = lib
            .edit(&imported.id, rev, |score| {
                score.edit_tab(TabEdit::SetFret {
                    section: 0,
                    bar: 2,
                    column: 2,
                    string_index: 0,
                    fret: "15".into(),
                })
            })
            .expect("tab fret edit");
        rev = s2.revision;

        // Stage 2c: Edit header BPM (94 -> 108) -> synced backing base_bpm follows 94 -> 108
        let (s3, backing_after_bpm) = lib
            .edit_header(&imported.id, rev, ScoreHeaderEdit::Bpm { value: 108 })
            .expect("header bpm edit");
        rev = s3.revision;
        assert_eq!(s3.score.bpm(), Some(108));
        assert_eq!(backing_after_bpm.as_ref().unwrap().base_bpm, 108);
        assert_eq!(
            backing_after_bpm.as_ref().unwrap().other.get("LegacyAudioSource"),
            Some(&serde_json::json!("wpf-1.9"))
        );

        // Stage 3: Undo BPM edit -> both score BPM and backing base_bpm return to 94, unknown backing fields intact!
        let (undone_bpm, backing_undone) = lib
            .move_history_with_backing(&imported.id, rev, HistoryAction::Undo)
            .expect("undo bpm");
        rev = undone_bpm.revision;
        assert_eq!(undone_bpm.score.bpm(), Some(94));
        assert_eq!(backing_undone.as_ref().unwrap().base_bpm, 94);
        assert_eq!(
            backing_undone.as_ref().unwrap().other.get("CustomCueMarkers"),
            Some(&serde_json::json!([0.5, 2.0, 3.25]))
        );

        // Undo TAB edit too, then Redo both TAB edit and BPM edit
        let (undone_tab, _) = lib
            .move_history_with_backing(&imported.id, rev, HistoryAction::Undo)
            .expect("undo tab");
        rev = undone_tab.revision;
        assert_eq!(undone_tab.score.tab_sections[0].bars[2].notes.len(), 1);

        let (redone_tab, _) = lib
            .move_history_with_backing(&imported.id, rev, HistoryAction::Redo)
            .expect("redo tab");
        rev = redone_tab.revision;
        assert_eq!(redone_tab.score.tab_sections[0].bars[2].notes.len(), 2);

        let (redone_bpm, backing_redone) = lib
            .move_history_with_backing(&imported.id, rev, HistoryAction::Redo)
            .expect("redo bpm");
        rev = redone_bpm.revision;
        assert_eq!(redone_bpm.score.bpm(), Some(108));
        assert_eq!(backing_redone.as_ref().unwrap().base_bpm, 108);

        // Stage 4: Save practice settings (updating sync offset, A/B loop, speed) -> preserves BackingMetadata.other!
        let (rev_after_settings, saved_backing) = lib
            .save_practice_settings(&imported.id, rev, 108, -0.375, Some((0.25, 2.75)), Some(0.75))
            .expect("save practice settings");
        rev = rev_after_settings;
        assert_eq!(saved_backing.sync_offset_sec, -0.375);
        assert_eq!((saved_backing.loop_a_sec, saved_backing.loop_b_sec), (Some(0.25), Some(2.75)));
        assert_eq!(saved_backing.speed_ratio, Some(0.75));
        assert_eq!(
            saved_backing.other.get("LegacyAudioSource"),
            Some(&serde_json::json!("wpf-1.9"))
        );

        let steps_s0 = redone_bpm.score.tab_preview(0).unwrap();
        let steps_s1 = redone_bpm.score.tab_preview(1).unwrap();
        (imported.id, rev, steps_s0, steps_s1)
    };

    // Stage 5: Reopen Library A from disk, verify FTS search, then re-export BOTH .xianpu.json and .xianpu.zip.
    let (exported_json, exported_zip) = {
        let reopened = Library::open(lib_a_dir.path()).unwrap();
        assert_eq!(reopened.search("深夜").unwrap().len(), 1);
        let entry = reopened.load(&song_id).unwrap();
        assert_eq!(entry.revision, final_revision);
        assert_eq!(entry.pack.score.tab_preview(0).unwrap(), expected_s0_after_redo);
        assert_eq!(entry.pack.score.tab_preview(1).unwrap(), expected_s1_after_redo);

        let score_json = reopened.export_score(&song_id, final_revision).unwrap();
        let zip_bytes = entry.pack.into_archive().unwrap();
        (score_json, zip_bytes)
    };

    // Stage 6: Re-import exported .xianpu.json and .xianpu.zip into a brand-new Library B.
    let lib_b_dir = tempfile::tempdir().unwrap();
    let mut lib_b = Library::open(lib_b_dir.path()).unwrap();

    let from_json = decode_score_file(exported_json.as_bytes()).expect("re-decode exported .xianpu.json");
    assert_eq!(from_json.tab_preview(0).unwrap(), expected_s0_after_redo);
    assert_eq!(from_json.tab_preview(1).unwrap(), expected_s1_after_redo);

    let from_zip = PracticePack::read(Cursor::new(&exported_zip)).expect("re-read exported .xianpu.zip");
    let imported_b = lib_b.import(from_zip).expect("import into fresh library B");
    let reloaded_b = lib_b.load(&imported_b.id).expect("reload from library B");

    // Verify full semantic equivalence after full cycle:
    assert_eq!(reloaded_b.pack.audio.as_deref(), Some(wav.as_slice()));
    assert_eq!(reloaded_b.pack.score.lines[0].text, "深夜🎸风e\u{0301}起");
    assert_eq!(reloaded_b.pack.score.lines[0].alt_lyrics, vec!["海面微光起"]);
    assert_eq!(
        reloaded_b.pack.score.lines[0]
            .chords
            .iter()
            .map(|c| (c.name.as_str(), c.position, c.before_char, c.shape_id.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("Am7", 0, true, "pinned:x02010:002010"),
            ("G6", 4, true, ""),
            ("Fmaj7", 5, false, ""),
            ("Cadd9", 8, false, ""),
        ]
    );
    assert_eq!(reloaded_b.pack.score.tab_preview(0).unwrap(), expected_s0_after_redo);
    assert_eq!(reloaded_b.pack.score.tab_preview(1).unwrap(), expected_s1_after_redo);

    // Verify ALL 8 levels of unknown extension fields survived the entire lifecycle!
    let final_score_val = serde_json::to_value(&reloaded_b.pack.score).unwrap();
    assert_eq!(
        final_score_val["LegacyWorkspaceHint"],
        serde_json::json!({ "version": "1.9", "keep": true })
    );
    assert_eq!(final_score_val["Lines"][0]["LineExt"], "preserve-line");
    assert_eq!(final_score_val["Lines"][0]["Chords"][0]["ChordExt"], "before-zero");
    assert_eq!(final_score_val["TabSections"][0]["SectionExt"], "preserve-section");
    assert_eq!(final_score_val["TabSections"][0]["Bars"][0]["BarExt"], "bar-0-repeat-start");
    assert_eq!(
        final_score_val["TabSections"][0]["Bars"][0]["Notes"][0]["NoteExt"],
        "grace-and-hammer"
    );
    assert_eq!(
        final_score_val["TabSections"][0]["Bars"][0]["ColumnMetas"][0]["MetaExt"],
        "col-0-expr"
    );
    let final_backing = reloaded_b.pack.backing.expect("backing preserved");
    assert_eq!(final_backing.base_bpm, 108);
    assert_eq!(final_backing.sync_offset_sec, -0.375);
    assert_eq!((final_backing.loop_a_sec, final_backing.loop_b_sec), (Some(0.25), Some(2.75)));
    assert_eq!(final_backing.speed_ratio, Some(0.75));
    assert_eq!(
        final_backing.other.get("LegacyAudioSource"),
        Some(&serde_json::json!("wpf-1.9"))
    );
    assert_eq!(
        final_backing.other.get("CustomCueMarkers"),
        Some(&serde_json::json!([0.5, 2.0, 3.25]))
    );
}

#[test]
fn p21_interrupted_schema_upgrades_roll_back_atomically_and_future_versions_are_rejected() {
    let song_id = "v1compat000000000000000000000001";
    let mut score_v0 = Score::new_lyric_score();
    score_v0.title = "旧库升级测试".into();
    score_v0.lines[0].edit_text("原始版本歌词");
    let mut score_v1 = score_v0.clone();
    score_v1.lines[0].edit_text("第二版本歌词");

    // 1. Interrupted v1 -> v3 migration rolls back atomically, preserving version='1' and song data.
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("stringnote.db");
        create_v1_schema_db(&db_path, song_id, &score_v0);

        // Inject a trigger that aborts when schema_meta updates to '3' (AFTER v1->v2 already ran inside tx).
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TRIGGER fail_v3_upgrade BEFORE UPDATE ON schema_meta
                 WHEN NEW.value = '3'
                 BEGIN SELECT RAISE(ABORT, 'simulated interrupted v1->v3 upgrade'); END;",
            )
            .unwrap();
        }
        assert!(Library::open(dir.path()).is_err());

        // Inspect raw DB: version MUST still be '1', song_history & library_categories MUST NOT exist!
        {
            let conn = Connection::open(&db_path).unwrap();
            let version: String = conn
                .query_row("SELECT value FROM schema_meta WHERE key = 'version'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, "1", "aborted upgrade must roll back schema_meta to v1");
            let has_history: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'song_history')",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(!has_history, "aborted v1->v3 upgrade must not leave half-migrated tables");
            conn.execute_batch("DROP TRIGGER fail_v3_upgrade;").unwrap();
        }

        // Reopen cleanly after fault cleared -> upgrades atomically to v3 and preserves song & FTS!
        let lib = Library::open(dir.path()).expect("retry upgrade succeeds");
        assert_eq!(lib.song_count().unwrap(), 1);
        let loaded = lib.load(song_id).unwrap();
        assert_eq!(loaded.pack.score.title, "旧库升级测试");
        assert_eq!(loaded.pack.score.lines[0].text, "原始版本歌词");
        assert_eq!(lib.search("原始版本").unwrap().len(), 1);
    }

    // 2. Interrupted v2 -> v3 migration rolls back to version='2' and succeeds on retry,
    //    AND v2 backup ZIP restore preserves existing song_history undo/redo snapshots!
    {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("stringnote.db");
        create_v2_schema_db(&db_path, song_id, &score_v0, &score_v1);
        let v2_backup_zip = zip_backup_db(&db_path, 1);

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TRIGGER fail_v2_to_v3 BEFORE UPDATE ON schema_meta
                 WHEN NEW.value = '3'
                 BEGIN SELECT RAISE(ABORT, 'simulated interrupted v2->v3 upgrade'); END;",
            )
            .unwrap();
        }
        assert!(Library::open_existing(dir.path()).is_err());
        {
            let conn = Connection::open(&db_path).unwrap();
            let version: String = conn
                .query_row("SELECT value FROM schema_meta WHERE key = 'version'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, "2", "aborted v2->v3 upgrade must roll back to v2");
            conn.execute_batch("DROP TRIGGER fail_v2_to_v3;").unwrap();
        }
        let mut upgraded = Library::open_existing(dir.path()).expect("v2->v3 retry succeeds");
        let loaded = upgraded.load(song_id).unwrap();
        assert!(loaded.history.can_undo);
        let undone = upgraded
            .move_history(song_id, loaded.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(undone.score.lines[0].text, "原始版本歌词");

        // Restore the v2 backup ZIP into a fresh v3 library and verify undo history survived!
        let fresh_dir = tempfile::tempdir().unwrap();
        let mut fresh = Library::open(fresh_dir.path()).unwrap();
        assert_eq!(fresh.restore_backup(&v2_backup_zip).unwrap().songs, 1);
        let restored = fresh.load(song_id).unwrap();
        assert_eq!(restored.pack.score.lines[0].text, "第二版本歌词");
        assert!(restored.history.can_undo);
        let undone_restored = fresh
            .move_history(song_id, restored.revision, HistoryAction::Undo)
            .unwrap();
        assert_eq!(undone_restored.score.lines[0].text, "原始版本歌词");
    }

    // 3. Unknown future schema version '4' is rejected everywhere without mutating a single byte.
    {
        let future_dir = tempfile::tempdir().unwrap();
        let future_db = future_dir.path().join("stringnote.db");
        {
            let lib = Library::open(future_dir.path()).unwrap();
            drop(lib);
            let conn = Connection::open(&future_db).unwrap();
            conn.execute_batch("PRAGMA journal_mode=DELETE; UPDATE schema_meta SET value = '4' WHERE key = 'version';")
                .unwrap();
        }
        let before_bytes = fs::read(&future_db).unwrap();
        assert!(Library::open(future_dir.path()).is_err());
        assert!(Library::open_existing(future_dir.path()).is_err());
        assert!(Library::open_read_only(future_dir.path()).is_err());
        assert_eq!(
            fs::read(&future_db).unwrap(),
            before_bytes,
            "rejecting unknown future schema version must leave database bytes untouched"
        );

        let future_zip = zip_backup_db(&future_db, 0);
        let live_dir = tempfile::tempdir().unwrap();
        let mut live = Library::open(live_dir.path()).unwrap();
        let err = live.restore_backup(&future_zip).unwrap_err();
        assert!(err.to_string().contains("不支持此版本"), "{err}");
    }
}
