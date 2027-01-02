//! Native audio subsystem organized by internal responsibility (P1-1 / P1-6):
//! - `coordinator`: playback ownership, coexistence matrix, interruption/resume lifecycle, idle device release
//! - `backing_track`: backing stream decoding, speed/loop/seek transport, and score-tagged position queries
//! - `metronome`: standalone & Windows tray metronome isolation (distinct from backing-coupled clicks)
//! - `tab_preview`: TAB synthesis cache (3 entries / 96 MiB, epoch-safe clear), count-in, pause/seek, editor live loop
//! - `guide_cache`: backing-coupled guitar guide window cache (2 entries / 64 MiB) & cancellable lazy render
//! - `audition`: short guitar chord/progression/theory audition slot

pub(crate) mod audition;
pub(crate) mod backing_track;
pub(crate) mod coordinator;
pub(crate) mod guide_cache;
pub(crate) mod metronome;
pub(crate) mod tab_preview;
#[cfg(test)]
mod tests;

pub use backing_track::BackingInfo;
pub use coordinator::BackingState;
pub(crate) use coordinator::{guitar_tone, validate_tone_key};
pub use tab_preview::{TabPreviewCacheKey, TabPreviewRequest};
