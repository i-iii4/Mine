//! This Mac's copy of a service file of the space's `.mine/` folder
//! (SPEC_CLOUD_STORAGE.md, Х12; SPEC_COLLECTION_ORDER.md, КП3).
//!
//! `.mine/layout.json` and `.mine/collection-order.json` travel with the
//! space, and iCloud takes their contents off this Mac like any other file's.
//! Each read of such a file while its contents are here leaves what was read
//! and the file's stamp (size, modification time, which iCloud keeps on this
//! Mac with the contents gone) in the derived store of this Mac. While the
//! contents are in iCloud the copy serves, and nobody waits for the download
//! (SPEC_DEEP_AUDIT.md, Н7). Another stamp means another device changed the
//! file: the copy serves until the new contents arrive.
//!
//! This module owns the stamp, the copy's place and its reading and writing;
//! what a copy holds belongs to the file it copies (`layout_copy`,
//! `collection_order`).

use std::path::PathBuf;

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::domain::vault::VaultLayout;

/// What a file was when it was read: its size and modification time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileStamp {
    pub size: u64,
    pub mtime_ns: u128,
}

impl FileStamp {
    #[must_use]
    pub fn of(metadata: &std::fs::Metadata) -> Self {
        let mtime_ns = metadata
            .modified()
            .ok()
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |elapsed| elapsed.as_nanos());
        Self {
            size: metadata.len(),
            mtime_ns,
        }
    }
}

/// Where this Mac keeps the copy named `name`. A derived store inside the
/// space (`.mine`, tests and tools) travels with it and keeps none.
fn copy_path(vault: &VaultLayout, name: &str) -> Option<PathBuf> {
    let derived = vault.derived_root();
    (derived != vault.mine_dir()).then(|| derived.join(name))
}

/// This Mac's copy `name`, if there is one that reads as `T`. One that
/// cannot be read counts as none and is logged.
#[must_use]
pub fn read<T: DeserializeOwned>(vault: &VaultLayout, name: &str) -> Option<T> {
    let path = copy_path(vault, name)?;
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            log::warn!("this Mac's copy {} cannot be read: {error}", path.display());
            return None;
        }
    };
    match serde_json::from_slice::<T>(&bytes) {
        Ok(copy) => Some(copy),
        Err(error) => {
            log::warn!("this Mac's copy {} is damaged: {error}", path.display());
            None
        }
    }
}

/// Keep `copy` as this Mac's copy `name`. Best effort: a copy not written
/// leaves the next reader without one, and such a reader is told why, never
/// kept waiting. A copy equal to the one kept is not written again.
pub fn record<T: Serialize + DeserializeOwned + PartialEq>(vault: &VaultLayout, name: &str, copy: &T) {
    let Some(path) = copy_path(vault, name) else {
        return;
    };
    if read::<T>(vault, name).as_ref() == Some(copy) {
        return;
    }
    let written = serde_json::to_vec_pretty(copy)
        .map_err(anyhow::Error::from)
        .and_then(|bytes| {
            std::fs::create_dir_all(vault.derived_root())?;
            crate::storage::files::write_atomically(&path, &bytes)
        });
    if let Err(error) = written {
        log::warn!("cannot keep this Mac's copy at {}: {error:#}", path.display());
    }
}

/// The file is gone or invalid: no copy `name` stands for it.
pub fn forget(vault: &VaultLayout, name: &str) {
    let Some(path) = copy_path(vault, name) else {
        return;
    };
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => log::warn!("cannot remove this Mac's copy {}: {error}", path.display()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
    struct Copy {
        stamp: FileStamp,
        text: String,
    }

    fn copy(text: &str) -> Copy {
        Copy {
            stamp: FileStamp { size: 3, mtime_ns: 7 },
            text: text.into(),
        }
    }

    /// A copy kept is read back; a forgotten one is none.
    #[test]
    fn a_copy_is_kept_read_and_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(dir.path().join("space"), dir.path().join("derived"));
        assert_eq!(read::<Copy>(&vault, "copy.json"), None);

        record(&vault, "copy.json", &copy("one"));
        assert_eq!(read::<Copy>(&vault, "copy.json"), Some(copy("one")));
        record(&vault, "copy.json", &copy("two"));
        assert_eq!(read::<Copy>(&vault, "copy.json"), Some(copy("two")));

        forget(&vault, "copy.json");
        assert_eq!(read::<Copy>(&vault, "copy.json"), None);
        forget(&vault, "copy.json");
    }

    /// A damaged copy counts as none; a derived store inside the space keeps
    /// no copy, since it travels with the space.
    #[test]
    fn a_damaged_copy_or_one_inside_the_space_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(dir.path().join("space"), dir.path().join("derived"));
        std::fs::create_dir_all(vault.derived_root()).unwrap();
        std::fs::write(vault.derived_root().join("copy.json"), "{not json").unwrap();
        assert_eq!(read::<Copy>(&vault, "copy.json"), None);

        let inside = VaultLayout::new(dir.path().join("inside"));
        record(&inside, "copy.json", &copy("one"));
        assert_eq!(read::<Copy>(&inside, "copy.json"), None);
        assert!(!inside.mine_dir().join("copy.json").exists());
    }
}
