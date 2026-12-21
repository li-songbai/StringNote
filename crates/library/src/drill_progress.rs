use crate::{Library, Result, legacy::{LegacyBest, LegacyDrillLog, LegacySpeed, LegacyWorkoutDay}};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

pub(crate) const DRILL_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS drill_progress (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    log_json TEXT NOT NULL
);";
const MAX_ROWS: usize = 20_000;
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DrillProgress {
    sessions: Vec<DrillSession>,
    legacy: LegacyDrillLog,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DrillSession {
    date: String,
    preset_id: String,
    title: String,
    bpm: i32,
    seconds: i32,
    kind: Option<String>,
    recorded_at: Option<String>,
}

impl DrillProgress {
    pub(super) fn len(&self) -> usize {
        self.sessions.len() + self.legacy.speeds.len() + self.legacy.bests.len() + self.legacy.days.len()
    }

    pub(crate) fn from_legacy(legacy: LegacyDrillLog) -> Self {
        Self {
            sessions: Vec::new(),
            legacy,
        }
    }
}

impl Library {
    pub fn drill_progress(&self) -> Result<DrillProgress> {
        read_drill_progress(&self.conn)
    }

    pub fn merge_drill_progress(&mut self, incoming: DrillProgress) -> Result<DrillProgress> {
        self.ensure_writable()?;
        let tx = self.conn.transaction()?;
        let progress = merge_drill_progress(read_drill_progress(&tx)?, incoming)?;
        write_drill_progress(&tx, &progress)?;
        tx.commit()?;
        Ok(progress)
    }
}

fn valid_date(value: &str) -> bool {
    let now = value.as_bytes();
    now.len() == 10 && now.iter().enumerate().all(|(i, ch)| if i == 4 || i == 7 { *ch == b'-' } else { ch.is_ascii_digit() })
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.bytes().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_'))
}

fn validate(log: &DrillProgress) -> Result<()> {
    if log.len() > MAX_ROWS { return Err("练功历史超过 20,000 条。".into()); }
    if log.sessions.iter().any(|entry| {
        !valid_date(&entry.date) || !valid_id(&entry.preset_id) || entry.title.len() > 1024
            || !(30..=240).contains(&entry.bpm) || !(0..=86_400).contains(&entry.seconds)
            || !matches!(entry.kind.as_deref(), None | Some("session" | "stamp"))
            || entry.recorded_at.as_ref().is_some_and(|time| time.len() > 64)
    }) || log.legacy.speeds.iter().any(|entry| {
        !valid_id(&entry.preset_id) || !(25..=300).contains(&entry.bpm) || entry.recorded_at.len() > 64
            || !entry.recorded_at.get(..10).is_some_and(valid_date)
    }) || log.legacy.bests.iter().any(|entry| {
        !valid_id(&entry.preset_id) || !(25..=300).contains(&entry.bpm)
    }) || log.legacy.days.iter().any(|day| {
        !valid_date(&day.date) || !(0..=1440).contains(&day.minutes) || !(0..=10_000).contains(&day.completed_drills)
    }) {
        return Err("练功历史包含无效日期、速度或时长。".into());
    }
    Ok(())
}

pub(super) fn read_drill_progress(conn: &Connection) -> Result<DrillProgress> {
    if !crate::table_exists(conn, "drill_progress")? {
        return Ok(DrillProgress::default());
    }
    let mut statement = conn.prepare("SELECT log_json FROM drill_progress WHERE singleton = 1")?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else { return Ok(DrillProgress::default()); };
    let value: String = row.get(0)?;
    if value.len() > MAX_BYTES { return Err("练功历史超过 8 MiB。".into()); }
    let log = serde_json::from_str(&value)?;
    validate(&log)?;
    Ok(log)
}

pub(super) fn write_drill_progress(conn: &Connection, log: &DrillProgress) -> Result<()> {
    validate(log)?;
    let value = serde_json::to_string(log)?;
    if value.len() > MAX_BYTES { return Err("练功历史超过 8 MiB。".into()); }
    conn.execute(
        "INSERT INTO drill_progress VALUES (1, ?1)
         ON CONFLICT(singleton) DO UPDATE SET log_json = excluded.log_json", params![value],
    )?;
    Ok(())
}

fn session_key(entry: &DrillSession) -> (&str, &str, i32, i32, &str, Option<&str>) {
    (&entry.date, &entry.preset_id, entry.bpm, entry.seconds, entry.kind.as_deref().unwrap_or("session"), entry.recorded_at.as_deref())
}

pub(super) fn merge_drill_progress(current: DrillProgress, incoming: DrillProgress) -> Result<DrillProgress> {
    validate(&incoming)?;
    let mut counts = HashMap::new();
    for entry in &current.sessions { *counts.entry(session_key(entry)).or_insert(0_u32) += 1; }
    let mut from_backup = HashMap::new();
    let mut unique = Vec::new();
    for entry in &incoming.sessions {
        let key = session_key(entry);
        let count = from_backup.entry(key).or_insert(0_u32);
        *count += 1;
        if *count > counts.get(&key).copied().unwrap_or(0) { unique.push(entry.clone()); }
    }
    drop(counts);
    drop(from_backup);
    let mut sessions = current.sessions;
    sessions.extend(unique);
    sessions.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.recorded_at.cmp(&b.recorded_at)));
    let mut speeds = BTreeMap::new();
    let mut bests = BTreeMap::new();
    let mut days = BTreeMap::new();
    for legacy in [current.legacy, incoming.legacy] {
        for speed in legacy.speeds {
            speeds.entry((speed.preset_id.clone(), speed.recorded_at.clone(), speed.bpm)).or_insert(speed);
        }
        for best in legacy.bests {
            let item: &mut LegacyBest = bests.entry(best.preset_id.clone()).or_insert_with(|| best.clone());
            item.bpm = item.bpm.max(best.bpm);
        }
        for day in legacy.days {
            let item: &mut LegacyWorkoutDay = days.entry(day.date.clone()).or_insert_with(|| day.clone());
            item.minutes = item.minutes.max(day.minutes);
            item.completed_drills = item.completed_drills.max(day.completed_drills);
        }
    }
    let speeds: Vec<LegacySpeed> = speeds.into_values().collect();
    let result = DrillProgress { sessions, legacy: LegacyDrillLog { speeds, bests: bests.into_values().collect(), days: days.into_values().collect() } };
    validate(&result)?;
    Ok(result)
}
