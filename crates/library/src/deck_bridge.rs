use crate::{CreatedAssets, Entry, Library, Result, store_audio};
use rusqlite::{TransactionBehavior, params};
use stringnote_score::{BackingMetadata, PracticePack, Score, ScoreDetails, ScoreHeaderEdit};

#[derive(Default)]
pub struct DeckBackingSettings {
    pub loop_range: Option<(f64, f64)>,
    pub speed: Option<f64>,
    pub tonic: Option<u8>,
    pub minor: bool,
}

impl DeckBackingSettings {
    fn key(&self) -> Result<Option<String>> {
        const ROOTS: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
        self.tonic
            .map(|pc| {
                let root = *ROOTS.get(pc as usize).ok_or("原曲主音无效。")?;
                let root = if self.minor && pc == 8 { "G#" } else { root };
                Ok(format!("{root}{}", if self.minor { "m" } else { "" }))
            })
            .transpose()
    }

    fn metadata(&self, score: &Score, filename: &str, audio: &[u8], key: Option<&str>) -> Result<BackingMetadata> {
        if self.speed.is_some_and(|speed| !(0.5..=1.5).contains(&speed)) {
            return Err("伴奏速度须在 0.5× 至 1.5× 之间。".into());
        }
        if self.loop_range.is_some_and(|(a, b)| !a.is_finite() || !b.is_finite() || a < 0.0 || b - a < 0.1) {
            return Err("无效的原曲 A–B 循环。".into());
        }
        let mut metadata = BackingMetadata::for_audio(score, filename, audio)?;
        metadata.loop_a_sec = self.loop_range.map(|(a, _)| a);
        metadata.loop_b_sec = self.loop_range.map(|(_, b)| b);
        metadata.speed_ratio = self.speed;
        metadata.user_key = key.unwrap_or_default().into();
        metadata.is_minor = key.is_some() && self.minor;
        Ok(metadata)
    }
}

fn set_score_key(score: &mut Score, key: &str) -> std::result::Result<(), &'static str> {
    score.edit_header(ScoreHeaderEdit::OriginalKey { value: key.into() })?;
    score.edit_header(ScoreHeaderEdit::SelectedKey { value: key.into() })
}

impl Library {
    pub fn bind_deck_track(
        &mut self,
        target: Option<(&str, i64)>,
        filename: &str,
        audio: Vec<u8>,
        settings: DeckBackingSettings,
    ) -> Result<Entry> {
        self.ensure_writable()?;
        let key = settings.key()?;
        let Some((id, revision)) = target else {
            let safe_name = filename.rsplit(['/', '\\']).next().unwrap_or_default();
            let title = safe_name.rsplit_once('.').map_or(safe_name, |(stem, _)| stem);
            let clean: String = title.chars().map(|ch| if ch.is_control() { ' ' } else { ch }).collect();
            let title = clean.trim();
            let mut score = Score::new_lyric_score();
            score.edit_details(ScoreDetails {
                title: if title.is_empty() { "未命名扒谱歌曲" } else { title }.into(),
                artist: String::new(),
                category: "扒谱".into(),
            })?;
            set_score_key(&mut score, key.as_deref().unwrap_or("C"))?;
            score.set_column_mode(0)?;
            score.lines[0].text = "（在此输入或导入歌词，也可以直接去「上琴练曲」跟伴奏练）".into();
            let metadata = settings.metadata(&score, filename, &audio, key.as_deref())?;
            return self.import(PracticePack { score, backing: Some(metadata), audio: Some(audio) });
        };

        // Preserve the key of real arrangements. Only fill an unset/default key on a draft.
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created = CreatedAssets::default();
        let updated = Self::edit_in_transaction(&tx, id, revision, |score| {
            let is_draft = score.lines.iter().all(|line| line.chords.is_empty()) && score.tab_sections.is_empty();
            if let Some(key) = key.as_deref().filter(|_| is_draft
                && matches!(score.original_key.trim(), "" | "C")
                && matches!(score.selected_key.trim(), "" | "C")) {
                set_score_key(score, key)?;
            }
            Ok(())
        })?;
        let metadata = settings.metadata(&updated.score, filename, &audio, key.as_deref())?;
        let hash = store_audio(&tx, &self.assets, &audio, &mut created)?;
        let next_revision = revision + 1;
        crate::history::forget_bpm(&tx, id)?;
        tx.execute(
            "UPDATE songs SET audio_sha256 = ?2, backing_json = ?3, revision = ?4 WHERE id = ?1",
            params![id, hash, serde_json::to_string(&metadata)?, next_revision],
        )?;
        tx.commit()?;
        created.commit();
        Ok(Entry {
            id: id.into(),
            revision: next_revision,
            history: updated.history,
            audio_path: Some(self.assets.join(&hash)),
            pack: PracticePack { score: updated.score, backing: Some(metadata), audio: Some(audio) },
        })
    }
}
