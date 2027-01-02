use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum TabStrike {
    #[default]
    None,
    DeadString,
    Mute,
    Slap,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum TabStrumKind {
    #[default]
    None,
    Down,
    Up,
    Arpeggio,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum TabArticulation {
    #[default]
    Normal,
    Ghost,
    NaturalHarmonic,
    ArtificialHarmonic,
    PinchHarmonic,
    Tap,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct TabPitchEffect {
    pub curve: Vec<(f64, f64)>,
    pub vibrato: Option<(f64, f64, f64)>,
}

fn technique_code(technique: &Value) -> Option<u64> {
    const NAMES: [&str; 17] = [
        "None", "BendFull", "BendHalf", "BendRelease", "NaturalHarmonic", "ArtificialHarmonic",
        "Vibrato", "GhostNote", "SlideIn", "SlideOut", "BendHalfRelease", "Tap", "BendFullVibrato",
        "PreBend", "PreBendRelease", "WideVibrato", "PinchHarmonic",
    ];
    technique.as_u64().or_else(|| {
        let name = technique.as_str()?;
        NAMES.iter().position(|&candidate| candidate == name).map(|index| index as u64)
    })
}

pub(super) fn note_articulation(technique: Option<&Value>) -> TabArticulation {
    match technique.and_then(technique_code) {
        Some(4) => TabArticulation::NaturalHarmonic,
        Some(5) => TabArticulation::ArtificialHarmonic,
        Some(7) => TabArticulation::Ghost,
        Some(11) => TabArticulation::Tap,
        Some(16) => TabArticulation::PinchHarmonic,
        _ => TabArticulation::Normal,
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabTechniqueShortcut {
    Bend,
    Vibrato,
    Tap,
    Harmonic,
    GhostNote,
    SlideOut,
}

impl TabTechniqueShortcut {
    pub(super) fn next(self, technique: Option<&Value>) -> u64 {
        let (cycle, fallback): (&[u64], u64) = match self {
            Self::Bend => (&[0, 1, 12, 2, 3, 10, 13, 14], 0),
            Self::Vibrato => (&[0, 6, 15], 0),
            Self::Tap => (&[0, 11], 11),
            Self::Harmonic => (&[0, 4, 5, 16], 4),
            Self::GhostNote => (&[0, 7], 7),
            Self::SlideOut => (&[0, 9], 9),
        };
        let current = technique.and_then(technique_code).unwrap_or_default();
        cycle.iter().position(|&value| value == current)
            .map_or(fallback, |index| cycle[(index + 1) % cycle.len()])
    }
}

pub(super) fn pitch_effect(
    technique: Option<&Value>,
    curve: Option<&Value>,
) -> Option<TabPitchEffect> {
    let code = technique.and_then(technique_code);
    let preset: &[(f64, f64)] = match code {
        Some(1 | 12) => &[(0.0, 0.0), (0.08, 0.0), (0.38, 2.0)],
        Some(2) => &[(0.0, 0.0), (0.08, 0.0), (0.38, 1.0)],
        Some(3) => &[(0.0, 0.0), (0.34, 2.0), (0.56, 2.0), (0.84, 0.0)],
        Some(10) => &[(0.0, 0.0), (0.34, 1.0), (0.56, 1.0), (0.84, 0.0)],
        Some(13) => &[(0.0, 2.0)],
        Some(14) => &[(0.0, 2.0), (0.28, 2.0), (0.72, 0.0)],
        Some(8) => &[(0.0, -2.0), (0.25, 0.0)],
        Some(9) => &[(0.0, 0.0), (0.72, 0.0), (1.0, -2.0)],
        _ => &[],
    };
    let vibrato = match code {
        Some(6) => Some((5.4, 0.24, 0.18)),
        Some(12) => Some((5.6, 0.30, 0.32)),
        Some(15) => Some((5.8, 0.48, 0.12)),
        _ => None,
    };
    let explicit = curve.and_then(Value::as_array).and_then(|points| {
        let points = points
            .iter()
            .map(|point| {
                let position = point
                    .get("Position")
                    .or_else(|| point.get("position"))?
                    .as_f64()?;
                let semitones = point
                    .get("Semitones")
                    .or_else(|| point.get("semitones"))?
                    .as_f64()?;
                (position.is_finite() && (0.0..=1.0).contains(&position) && semitones.is_finite())
                    .then(|| (position, semitones.clamp(-12.0, 12.0)))
            })
            .collect::<Option<Vec<_>>>()?;
        (!points.is_empty() && points.windows(2).all(|pair| pair[0].0 < pair[1].0))
            .then_some(points)
    });
    if explicit.is_none() && preset.is_empty() && vibrato.is_none() {
        return None;
    }
    Some(TabPitchEffect {
        curve: explicit.unwrap_or_else(|| preset.to_vec()),
        vibrato,
    })
}
