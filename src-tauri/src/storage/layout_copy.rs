//! This Mac's copy of the space's write layout (SPEC_CLOUD_STORAGE.md, Х12;
//! SPEC_VAULT_LIFECYCLE.md, П2).
//!
//! `.mine/layout.json` travels with the space, and iCloud takes its contents
//! off this Mac like any other file's. On 13.10.2026 macOS evicted it in the
//! space «Тест», and each action that read it waited about 9 s for the
//! download: `mine element delete`, the clipper's list of collections (Е4.17).
//! Every read of the file while its contents are here leaves its layout and
//! its stamp in the derived store of this Mac
//! (`vaults/<vault-id>/space-layout.json`); while the contents are in iCloud,
//! the layout comes from that copy (`files::load_vault_write_layout`). The
//! stamp, the place and the writing of the copy are the shared copy of a
//! `.mine/` service file ([`crate::storage::mine_file_copy`]).

use serde::{Deserialize, Serialize};

use crate::domain::vault::{VaultLayout, VaultWriteLayout};
use crate::storage::mine_file_copy;

const COPY_NAME: &str = "space-layout.json";

/// What the file was when its layout was read.
pub type LayoutStamp = mine_file_copy::FileStamp;

/// The layout this Mac last read from the space, and the file it read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LayoutCopy {
    pub stamp: LayoutStamp,
    pub layout: VaultWriteLayout,
}

/// This Mac's copy, if there is a valid one. One that cannot be read counts
/// as none and is logged.
#[must_use]
pub fn read(vault: &VaultLayout) -> Option<LayoutCopy> {
    let copy = mine_file_copy::read::<LayoutCopy>(vault, COPY_NAME)?;
    if copy.layout.validate().is_err() {
        log::warn!("this Mac's copy of the layout is not a valid layout");
        return None;
    }
    Some(copy)
}

/// Keep `layout`, read from the file `stamp` describes, as this Mac's copy.
/// Best effort: a copy not written leaves the next action without one, and
/// such an action is told why (`files::LayoutInCloud`), never kept waiting.
pub fn record(vault: &VaultLayout, stamp: &LayoutStamp, layout: &VaultWriteLayout) {
    mine_file_copy::record(
        vault,
        COPY_NAME,
        &LayoutCopy {
            stamp: stamp.clone(),
            layout: layout.clone(),
        },
    );
}

/// The space has no saved layout, or an invalid one: no copy stands for it.
pub fn forget(vault: &VaultLayout) {
    mine_file_copy::forget(vault, COPY_NAME);
}
