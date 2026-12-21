use crate::{Library, Result};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

pub(crate) const NOTEBOOK_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS theory_notebook (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    cards_json TEXT NOT NULL
);";
const MAX_NOTES: usize = 2_000;
const MAX_NOTEBOOK_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct NotebookCard {
    pub id: String,
    pub title: String,
    pub tag: String,
    pub body: String,
    pub summary: String,
    pub snapshot: Value,
}

impl Library {
    pub fn theory_notebook(&self) -> Result<Vec<NotebookCard>> {
        read_notebook(&self.conn)
    }

    pub fn save_theory_notebook(&mut self, cards: &[NotebookCard]) -> Result<()> {
        self.ensure_writable()?;
        write_notebook(&self.conn, cards)
    }

    pub fn merge_theory_notebook(&mut self, incoming: Vec<NotebookCard>) -> Result<Vec<NotebookCard>> {
        self.ensure_writable()?;
        let tx = self.conn.transaction()?;
        let cards = merge_notebooks(read_notebook(&tx)?, incoming);
        write_notebook(&tx, &cards)?;
        tx.commit()?;
        Ok(cards)
    }
}

pub(super) fn read_notebook(conn: &Connection) -> Result<Vec<NotebookCard>> {
    if !crate::table_exists(conn, "theory_notebook")? {
        return Ok(Vec::new());
    }
    let mut statement = conn.prepare("SELECT cards_json FROM theory_notebook WHERE singleton = 1")?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else { return Ok(Vec::new()) };
    let value: String = row.get(0)?;
    if value.len() > MAX_NOTEBOOK_BYTES { return Err("乐理收集本超过 8 MiB。".into()); }
    let cards: Vec<NotebookCard> = serde_json::from_str(&value)?;
    validate_cards(&cards)?;
    Ok(cards)
}

fn validate_cards(cards: &[NotebookCard]) -> Result<()> {
    if cards.len() > MAX_NOTES { return Err("乐理收集本超过 2,000 张卡片。".into()); }
    let mut ids = HashSet::new();
    if cards.iter().any(|card| {
        card.id.trim().is_empty() || card.id.len() > 256 || !ids.insert(card.id.as_str())
            || !card.snapshot.is_object()
    }) {
        return Err("乐理收集本含有重复编号或无效快照。".into());
    }
    Ok(())
}

pub(super) fn write_notebook(conn: &Connection, cards: &[NotebookCard]) -> Result<()> {
    validate_cards(cards)?;
    let payload = serde_json::to_string(cards)?;
    if payload.len() > MAX_NOTEBOOK_BYTES { return Err("乐理收集本超过 8 MiB。".into()); }
    conn.execute(
        "INSERT INTO theory_notebook VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET cards_json = excluded.cards_json",
        params![payload],
    )?;
    Ok(())
}

/// Keep the current edition of a card on collisions, including when restoring backups.
pub(super) fn merge_notebooks(current: Vec<NotebookCard>, incoming: Vec<NotebookCard>) -> Vec<NotebookCard> {
    let mut ids: HashSet<String> = current.iter().map(|card| card.id.clone()).collect();
    current.into_iter().chain(incoming.into_iter().filter(|card| ids.insert(card.id.clone()))).collect()
}
