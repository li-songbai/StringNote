use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

const MAX_TRACKED_CLIENTS: usize = 256;

/// Per-controller playback session identity (P1-1 / P2-1 / A2):
/// - `client_id` is unique per open Tone Studio panel instance (survives WebView reloads cleanly).
/// - Each first-seen `client_id` receives a monotonic `client_epoch`; once a newer instance claims
///   playback (`active_client_epoch`), every superseded older instance is permanently blocked from
///   hijacking playback even with a late higher `seq`.
/// - `seq` is monotonic within a controller: `stop(client_id, seq)` cancels BOTH any active owner
///   `<= seq` AND any in-flight start `<= seq` from that same controller.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSessionKey {
    pub client_id: String,
    pub seq: u64,
}

struct ClientWatermark {
    client_id: String,
    client_epoch: u64,
    highest_started_seq: u64,
    cancelled_up_to_seq: u64,
}

/// Pure, bounded session ownership, epoch supersession & cancellation tracker for `ToneStudioState`.
#[derive(Default)]
pub(crate) struct SessionGate {
    owner: Option<StudioSessionKey>,
    next_client_epoch: u64,
    active_client_epoch: u64,
    watermarks: VecDeque<ClientWatermark>,
}

impl SessionGate {
    fn entry_mut(&mut self, client_id: &str) -> &mut ClientWatermark {
        if let Some(pos) = self.watermarks.iter().position(|w| w.client_id == client_id) {
            return &mut self.watermarks[pos];
        }
        if self.watermarks.len() >= MAX_TRACKED_CLIENTS {
            self.watermarks.pop_front();
        }
        self.next_client_epoch = self.next_client_epoch.wrapping_add(1);
        self.watermarks.push_back(ClientWatermark {
            client_id: client_id.to_owned(),
            client_epoch: self.next_client_epoch,
            highest_started_seq: 0,
            cancelled_up_to_seq: 0,
        });
        self.watermarks.back_mut().unwrap()
    }

    /// Attempts to claim ownership for a new `start_loop` request.
    /// Rejects any superseded older controller (`client_epoch < active_client_epoch`) as well as
    /// any cancelled or lower `seq` from the same controller (A2).
    pub(crate) fn try_claim_start(&mut self, session: Option<&StudioSessionKey>) -> bool {
        if let Some(key) = session {
            let active_epoch = self.active_client_epoch;
            let wm = self.entry_mut(&key.client_id);
            if wm.client_epoch < active_epoch
                || key.seq <= wm.cancelled_up_to_seq
                || key.seq < wm.highest_started_seq
            {
                return false;
            }
            wm.highest_started_seq = key.seq;
            let claimed_epoch = wm.client_epoch;
            self.active_client_epoch = self.active_client_epoch.max(claimed_epoch);
            self.owner = Some(key.clone());
        } else {
            self.owner = None;
        }
        true
    }

    /// Records cancellation up to `key.seq` for `key.client_id`, returning `true` iff the currently
    /// active/starting owner must be stopped (`None` stops unconditionally; `Some(key)` stops iff
    /// the owner belongs to the same `client_id` with `owner.seq <= key.seq`).
    pub(crate) fn record_stop_and_should_halt(&mut self, session: Option<&StudioSessionKey>) -> bool {
        match session {
            None => {
                self.owner = None;
                true
            }
            Some(key) => {
                let wm = self.entry_mut(&key.client_id);
                wm.cancelled_up_to_seq = wm.cancelled_up_to_seq.max(key.seq);
                let matches_owned = self
                    .owner
                    .as_ref()
                    .is_some_and(|cur| cur.client_id == key.client_id && cur.seq <= key.seq);
                if matches_owned {
                    self.owner = None;
                    true
                } else {
                    false
                }
            }
        }
    }

    pub(crate) fn clear_owner(&mut self) -> Option<StudioSessionKey> {
        self.owner.take()
    }

    pub(crate) fn matches_exact_owner(&self, session: Option<&StudioSessionKey>) -> bool {
        match session {
            None => true,
            Some(key) => self.owner.as_ref() == Some(key),
        }
    }

    #[cfg(test)]
    pub(crate) fn owner(&self) -> Option<&StudioSessionKey> {
        self.owner.as_ref()
    }
}
