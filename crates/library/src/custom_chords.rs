use crate::{Library, Result};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const CUSTOM_CHORDS_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS library_custom_chords (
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

pub(super) fn read_custom_chords(conn: &Connection) -> Result<Vec<LibraryCustomChord>> {
    let mut statement =
        conn.prepare("SELECT entries_json FROM library_custom_chords WHERE singleton = 1")?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Ok(Vec::new());
    };
    let value: String = row.get(0)?;
    if value.len() > MAX_CUSTOM_CHORDS_BYTES {
        return Err("自定义和弦配置超过 512 KiB。".into());
    }
    let entries: Vec<LibraryCustomChord> = serde_json::from_str(&value)?;
    Ok(entries)
}

pub(super) fn write_custom_chords(conn: &Connection, entries: &[LibraryCustomChord]) -> Result<()> {
    if entries.len() > MAX_CUSTOM_CHORDS {
        return Err("自定义和弦数量不能超过 512 个。".into());
    }
    let payload = serde_json::to_string(entries)?;
    if payload.len() > MAX_CUSTOM_CHORDS_BYTES {
        return Err("自定义和弦配置超过 512 KiB。".into());
    }
    conn.execute(
        "INSERT INTO library_custom_chords VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET entries_json = excluded.entries_json",
        params![payload],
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
