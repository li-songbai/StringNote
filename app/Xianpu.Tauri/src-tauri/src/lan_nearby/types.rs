use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PayloadKind {
    Score,
    PracticePack,
}

impl PayloadKind {
    pub fn max_bytes(self) -> u64 {
        match self {
            Self::Score => 2 * 1024 * 1024,
            Self::PracticePack => 64 * 1024 * 1024,
        }
    }

    pub(super) fn tag(self) -> u8 {
        match self {
            Self::Score => 1,
            Self::PracticePack => 2,
        }
    }

    pub(super) fn from_tag(tag: u8) -> Result<Self, String> {
        match tag {
            1 => Ok(Self::Score),
            2 => Ok(Self::PracticePack),
            _ => Err("不支持这项附近分享的文件类型。".into()),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyEndpoint {
    pub device_id: String,
    pub fingerprint: String,
    pub port: u16,
    pub expires_at: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: String,
    pub code: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyOffer {
    pub id: String,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOfferItem {
    pub item_id: String,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOffer {
    pub batch_id: String,
    pub items: Vec<BatchOfferItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferItemRecord {
    pub item_id: String,
    pub song_id: Option<String>,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
    pub transferred: u64,
    pub status: &'static str,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
}

pub struct QueuedSendItem {
    pub item_id: String,
    pub song_id: Option<String>,
    pub kind: PayloadKind,
    pub title: String,
    pub bytes: u64,
    pub prepare: Box<dyn FnOnce() -> Result<NamedTempFile, String> + Send>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItemOutcome {
    pub item_id: String,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyStatus {
    pub id: Option<String>,
    pub phase: &'static str,
    pub role: Option<&'static str>,
    pub protocol_v2: bool,
    pub pairing: Option<Pairing>,
    pub offer: Option<NearbyOffer>,
    pub batch_offer: Option<BatchOffer>,
    pub items: Vec<TransferItemRecord>,
    pub active_item_id: Option<String>,
    pub imported_id: Option<String>,
    pub detail: Option<String>,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
}
