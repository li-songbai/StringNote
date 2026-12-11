use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TabStrike {
    #[default]
    None,
    DeadString,
    Mute,
    Slap,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TabPitchEffect {
    pub curve: Vec<(f64, f64)>,
    pub vibrato: Option<(f64, f64, f64)>,
}

pub(super) fn pitch_effect(
    technique: Option<&Value>,
    curve: Option<&Value>,
) -> Option<TabPitchEffect> {
    let code = technique.and_then(|value| {
        value.as_u64().or_else(|| {
            Some(match value.as_str()? {
                "BendFull" => 1,
                "BendHalf" => 2,
                "BendRelease" => 3,
                "Vibrato" => 6,
                "SlideIn" => 8,
                "SlideOut" => 9,
                "BendHalfRelease" => 10,
                "BendFullVibrato" => 12,
                "PreBend" => 13,
                "PreBendRelease" => 14,
                "WideVibrato" => 15,
                _ => return None,
            })
        })
    });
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
