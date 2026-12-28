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
pub(crate) use coordinator::guitar_tone;
pub use tab_preview::{TabPreviewCacheKey, TabPreviewRequest};
