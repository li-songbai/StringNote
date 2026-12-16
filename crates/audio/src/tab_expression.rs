use stringnote_score::{TabPitchEffect, TabStrike};

pub(super) fn pitch_at(effect: &TabPitchEffect, position: f64, seconds: f64) -> f64 {
    let points = &effect.curve;
    let next = points.partition_point(|(time, _)| *time < position);
    let bend = match (
        next.checked_sub(1).and_then(|index| points.get(index)),
        points.get(next),
    ) {
        (Some((left, from)), Some((right, to))) => {
            from + (to - from) * (position - left) / (right - left)
        }
        (Some((_, value)), None) | (None, Some((_, value))) => *value,
        (None, None) => 0.0,
    };
    let vibrato = effect.vibrato.map_or(0.0, |(hz, depth, delay)| {
        let rise = ((position - delay) / 0.22).clamp(0.0, 1.0);
        (std::f64::consts::TAU * hz * seconds).sin() * depth * rise
    });
    bend + vibrato
}

pub(super) fn mix_strike(pcm: &mut [f32], origin: usize, start: usize, rate: u32, strike: TabStrike) {
    let (length_ms, thump, wire) = match strike {
        TabStrike::None => return,
        TabStrike::DeadString => (35, 0.13, 0.30),
        TabStrike::Mute => (44, 0.24, 0.39),
        TabStrike::Slap => (55, 0.36, 0.48),
    };
    let mut random = (1741_u32).wrapping_add(start as u32);
    let mut low_pass = 0.0_f64;
    for index in 0..(rate * length_ms / 1000) as usize {
        let frame = start + index;
        if frame >= origin + pcm.len() / 2 { break; }
        let seconds = index as f64 / f64::from(rate);
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let noise = f64::from(random) * (2.0 / f64::from(u32::MAX)) - 1.0;
        low_pass = 0.62 * low_pass + 0.38 * noise;
        let body =
            (std::f64::consts::TAU * 138.0 * seconds).sin() * (-seconds * 95.0).exp() * thump;
        let sample = (body + low_pass * (-seconds * 170.0).exp() * wire) as f32;
        if let Some(frame) = frame.checked_sub(origin) {
            pcm[frame * 2] += sample;
            pcm[frame * 2 + 1] += sample;
        }
    }
}
