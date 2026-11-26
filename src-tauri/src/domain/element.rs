//! Compatibility path for the shared portable element model and rules.
pub use mine_core::domain::element::*;

/// `source` of the element a merge writes: the operation's provenance, not the
/// user's source address (SPEC_ELEMENT_MERGE.md, «New Frontmatter»). Its preview
/// is planned from every part of its body (`storage::index`, «Preview Tiles»).
pub const ELEMENT_MERGE_SOURCE: &str = "element-merge";

/// Whether `source` says a merge wrote the element: the name it writes, or
/// the one an earlier Mine wrote (SPEC_ELEMENT_NAMING.md, ЭН5).
pub fn is_element_merge_source(source: Option<&str>) -> bool {
    source.is_some_and(|value| {
        value == ELEMENT_MERGE_SOURCE || value == mine_core::legacy_names::LEGACY_ELEMENT_MERGE_SOURCE
    })
}
