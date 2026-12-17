use crate::{Library, Result};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const CUSTOM_CHORDS_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS library_custom_chords (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    entries_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS library_chord_suggestions (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    entries_json TEXT NOT NULL
);";

const MAX_CUSTOM_CHORDS: usize = 512;
const MAX_CUSTOM_CHORDS_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCustomChord {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frets: Option<[Option<u8>; 6]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingers: Option<[u8; 6]>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub suggestion_only: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn normalized_key(key: &str) -> String {
    key.trim().replace('♯', "#").replace('♭', "b")
}

fn normalized_name(name: &str) -> String {
    name.trim().replace('♯', "#").replace('♭', "b")
}

fn chord_identity(entry: &LibraryCustomChord) -> (String, String) {
    (
        normalized_key(&entry.key).to_ascii_lowercase(),
        normalized_name(&entry.name).to_ascii_lowercase(),
    )
}

fn sanitize(entry: LibraryCustomChord) -> Result<LibraryCustomChord> {
    let key = normalized_key(&entry.key);
    let name = normalized_name(&entry.name);
    if key.is_empty() || key.len() > 16 || name.is_empty() || name.len() > 32 {
        return Err("自定义和弦的调号或名称无效。".into());
    }
    if let Some(frets) = entry.frets
        && (!frets.iter().any(Option::is_some)
            || frets.iter().flatten().any(|&fret| fret > 24))
    {
        return Err("自定义和弦指法需至少包含一根有效弦且品位不超过 24。".into());
    }
    let fingers = entry.fingers.map(|list| list.map(|f| f.min(4)));
    Ok(LibraryCustomChord {
        key,
        name,
        frets: entry.frets,
        fingers,
        suggestion_only: entry.suggestion_only,
    })
}

impl Library {
    pub fn custom_chords(&self) -> Result<Vec<LibraryCustomChord>> {
        read_custom_chords(&self.conn)
    }

    pub fn upsert_custom_chord(&mut self, entry: LibraryCustomChord) -> Result<Vec<LibraryCustomChord>> {
        self.ensure_writable()?;
        let entry = sanitize(entry)?;
        let tx = self.conn.transaction()?;
        let mut entries = read_custom_chords(&tx)?;
        let target = chord_identity(&entry);
        if let Some(existing) = entries.iter_mut().find(|item| chord_identity(item) == target) {
            *existing = entry;
        } else {
            entries.push(entry);
        }
        write_custom_chords(&tx, &entries)?;
        tx.commit()?;
        Ok(entries)
    }

    /// Save a reusable suggestion without replacing an existing library shape.
    /// Unlike an explicitly edited palette default, it must not affect old diagrams.
    pub fn add_custom_fingering_suggestion(
        &mut self,
        mut entry: LibraryCustomChord,
    ) -> Result<Vec<LibraryCustomChord>> {
        self.ensure_writable()?;
        entry.suggestion_only = true;
        let entry = sanitize(entry)?;
        if entry.frets.is_none() {
            return Err("请选择或填写一组有效指法。".into());
        }
        let target = chord_identity(&entry);
        let tx = self.conn.transaction()?;
        let mut entries = read_custom_chords(&tx)?;
        if entries.iter().any(|item| chord_identity(item) == target) {
            return Err("常用库中已有同名和弦，原指法未修改。".into());
        }
        entries.push(entry);
        write_custom_chords(&tx, &entries)?;
        tx.commit()?;
        Ok(entries)
    }

    pub fn remove_custom_chord(&mut self, key: &str, name: &str) -> Result<Vec<LibraryCustomChord>> {
        self.ensure_writable()?;
        let target = (
            normalized_key(key).to_ascii_lowercase(),
            normalized_name(name).to_ascii_lowercase(),
        );
        let tx = self.conn.transaction()?;
        let mut entries = read_custom_chords(&tx)?;
        entries.retain(|item| chord_identity(item) != target);
        write_custom_chords(&tx, &entries)?;
        tx.commit()?;
        Ok(entries)
    }
}

fn read_custom_table(conn: &Connection, table: ChordTable) -> Result<Vec<LibraryCustomChord>> {
    let (name, query, suggested) = match table {
        ChordTable::Defaults => ("library_custom_chords", "SELECT entries_json FROM library_custom_chords WHERE singleton = 1", false),
        ChordTable::Suggestions => ("library_chord_suggestions", "SELECT entries_json FROM library_chord_suggestions WHERE singleton = 1", true),
    };
    // Read-only old libraries don't have the new table. Older versions in
    // turn never see new suggestions as legacy defaults after a downgrade.
    let table_exists = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [name],
        |row| row.get::<_, bool>(0),
    )?;
    if !table_exists {
        return Ok(Vec::new());
    }
    let mut statement = conn.prepare(query)?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else { return Ok(Vec::new()); };
    let value: String = row.get(0)?;
    if value.len() > MAX_CUSTOM_CHORDS_BYTES {
        return Err("自定义和弦配置超过 512 KiB。".into());
    }
    let mut entries: Vec<LibraryCustomChord> = serde_json::from_str(&value)?;
    for entry in &mut entries { entry.suggestion_only = suggested; }
    Ok(entries)
}

#[derive(Clone, Copy)]
enum ChordTable { Defaults, Suggestions }

pub(super) fn read_custom_chords(conn: &Connection) -> Result<Vec<LibraryCustomChord>> {
    let mut ordinary = read_custom_table(conn, ChordTable::Defaults)?;
    ordinary.extend(read_custom_table(conn, ChordTable::Suggestions)?);
    Ok(ordinary)
}

pub(super) fn write_custom_chords(conn: &Connection, entries: &[LibraryCustomChord]) -> Result<()> {
    if entries.len() > MAX_CUSTOM_CHORDS {
        return Err("自定义和弦数量不能超过 512 个。".into());
    }
    let (suggestions, regular): (Vec<_>, Vec<_>) = entries.iter().partition(|entry| entry.suggestion_only);
    let regular = serde_json::to_string(&regular)?;
    let suggestions = serde_json::to_string(&suggestions)?;
    if regular.len() + suggestions.len() > MAX_CUSTOM_CHORDS_BYTES {
        return Err("自定义和弦配置超过 512 KiB。".into());
    }
    conn.execute(
        "INSERT INTO library_custom_chords VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET entries_json = excluded.entries_json",
        params![regular],
    )?;
    conn.execute(
        "INSERT INTO library_chord_suggestions VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET entries_json = excluded.entries_json",
        params![suggestions],
    )?;
    Ok(())
}

pub(super) fn merge_custom_chords(
    current: Vec<LibraryCustomChord>,
    incoming: Vec<LibraryCustomChord>,
) -> Vec<LibraryCustomChord> {
    let mut seen: HashSet<(String, String)> = current.iter().map(chord_identity).collect();
    let mut merged = current;
    for raw in incoming {
        let Ok(clean) = sanitize(raw) else { continue };
        if seen.insert(chord_identity(&clean)) && merged.len() < MAX_CUSTOM_CHORDS {
            merged.push(clean);
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn persists_upserts_removes_and_imports_legacy_custom_chords() {
        let dir = tempdir().unwrap();
        let mut library = Library::open(dir.path()).unwrap();
        let saved = library
            .upsert_custom_chord(LibraryCustomChord {
                key: "G".into(),
                name: "Cadd9".into(),
                frets: Some([None, Some(3), Some(2), Some(0), Some(3), Some(3)]),
                fingers: Some([0, 2, 1, 0, 3, 4]),
                suggestion_only: false,
            })
            .unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].fingers, Some([0, 2, 1, 0, 3, 4]));

        let legacy_json = br#"{
            "Songs": [],
            "CustomChordsByKey": { "C": ["G/B"] },
            "CustomChordShapes": [{ "Name": "G/B", "Frets": [-1, 2, 0, 0, 3, 3], "Fingers": [0, 1, 0, 0, 3, 4] }]
        }"#;
        library.import_legacy_json(legacy_json).unwrap();
        let all = library.custom_chords().unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|c| c.key == "C" && c.name == "G/B" && c.frets == Some([None, Some(2), Some(0), Some(0), Some(3), Some(3)])));

        let remaining = library.remove_custom_chord("G", "cadd9").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].name, "G/B");
    }
}
