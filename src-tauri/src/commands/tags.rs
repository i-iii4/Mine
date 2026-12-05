// Tag commands: add/remove an element's collections.
//
// Contract: SPEC_INTEGRATION.md#commands/tags

use rusqlite::Connection;
use std::path::PathBuf;
use tauri::State;

use crate::commands::channels::require_collection_page;
use crate::commands::state::{AppState, CommandError};
use crate::domain::element::{parse_markdown_document, ElementFile, DateTime};
use crate::domain::collection::{
    link_names_collection, normalize_collection_ref, patch_collections_frontmatter,
    validate_collection_ref,
};
use crate::domain::vault::{validate_slug, VaultLayout};
use crate::storage::source_mutation::{SourceFileWrite, StagedSourceMutation};
use crate::storage::{files, index, media_refs, note_write, reconcile};

// ─── Commands ───────────────────────────────────────────────────────────────

/// Add a tag to an element: read .md, update frontmatter, write back, re-index.
fn add_tag_unannounced(webview: tauri::Webview, state: State<'_, AppState>, slug: String, tag: String) -> Result<(), CommandError> {
    let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
    let vault = {
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        set_element_membership(&vs.conn, &vs.vault, &slug, &tag, true)?;
        vs.vault.clone()
    };
    recheck_written_previews(&webview, vault, vec![slug]);
    Ok(())
}

/// [`add_tag_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async)]
pub fn add_tag(webview: tauri::Webview, state: State<'_, AppState>, slug: String, tag: String) -> Result<super::effects::Changed<()>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = add_tag_unannounced(webview, state, slug, tag);
    outcome.map(|value| announcing.answer(value, Vec::new()))
}

/// Remove a tag from an element: read .md, update frontmatter, write back, re-index.
fn remove_tag_unannounced(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    slug: String,
    tag: String,
) -> Result<(), CommandError> {
    let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
    let vault = {
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        set_element_membership(&vs.conn, &vs.vault, &slug, &tag, false)?;
        vs.vault.clone()
    };
    recheck_written_previews(&webview, vault, vec![slug]);
    Ok(())
}

/// [`remove_tag_unannounced`], then the other tabs of the space hear of the
/// change (SPEC_TABS.md, В15).
#[tauri::command(async)]
pub fn remove_tag(webview: tauri::Webview, state: State<'_, AppState>, slug: String, tag: String) -> Result<super::effects::Changed<()>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = remove_tag_unannounced(webview, state, slug, tag);
    outcome.map(|value| announcing.answer(value, Vec::new()))
}

/// [`set_elements_membership_inner`] on the calling tab's space.
fn set_elements_membership_unannounced(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    slugs: Vec<String>,
    tag: String,
    connected: bool,
) -> Result<(), CommandError> {
    let space = state.space_for(webview.label()).ok_or(CommandError::NoVault)?;
    let (vault, written) = {
        let vault_state = space
            .vault_state
            .lock()
            .map_err(|_| CommandError::Internal("vault state mutex poisoned".into()))?;
        let vs = vault_state.as_ref().ok_or(CommandError::NoVault)?;
        let written = set_elements_membership_inner(&vs.conn, &vs.vault, &slugs, &tag, connected)?;
        (vs.vault.clone(), written)
    };
    recheck_written_previews(&webview, vault, written);
    Ok(())
}

/// The elements `slugs` were written by a membership command, and the watcher
/// passes over its writes (`note_write::expect_own_write`): their previews
/// are checked against the written notes here, in the space's preview queue,
/// as the watcher would have asked (SPEC_THUMBNAILS.md, «Свои записи Mine»).
/// A membership changes no picture, so nothing is drawn anew: the check
/// brings the elements' previews from `stale` back to `ready`. A failure to
/// queue it leaves that to the next pass over the space.
fn recheck_written_previews(webview: &tauri::Webview, vault: VaultLayout, slugs: Vec<String>) {
    use tauri::Manager;

    if slugs.is_empty() {
        return;
    }
    if let Err(error) =
        crate::commands::state::schedule_preview_reconcile(webview.app_handle(), vault, slugs, false)
    {
        log::warn!("membership written, its preview check not queued: {error}");
    }
}

/// Connect every element of `slugs` to the collection `tag`, or disconnect them
/// all, then the other tabs of the space hear of the change (SPEC_TABS.md,
/// В15). One command for the group selection's Connect and Disconnect and a
/// drop of several elements (SPEC_DEEP_AUDIT.md, Е6.1).
#[tauri::command(async)]
pub fn set_elements_membership(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    slugs: Vec<String>,
    tag: String,
    connected: bool,
) -> Result<super::effects::Changed<()>, CommandError> {
    let announcing = super::effects::ChangeNews::before(&webview)?;
    let outcome = set_elements_membership_unannounced(webview, state, slugs, tag, connected);
    outcome.map(|value| announcing.answer(value, Vec::new()))
}

/// The membership of many elements in one source mutation: every element changes,
/// or none does (SPEC_DEEP_AUDIT.md, Е6.1). Before 13.10.2026 the interface
/// called `add_tag` or `remove_tag` element after element, and a failure in the
/// middle left the first elements changed and the rest not.
///
/// An element that already is as asked is not written: a stale selection may
/// hold an element already out of the collection (SPEC_GROUP_SELECTION.md,
/// «Collection-Scoped Disconnect»). An element whose file is gone is skipped:
/// there is nothing left to connect. Connecting needs the collection's page,
/// as for one element (К7); an element that cannot take the change refuses the
/// whole batch, nothing written.
pub(crate) fn set_elements_membership_inner(
    conn: &Connection,
    vault: &VaultLayout,
    slugs: &[String],
    tag: &str,
    connected: bool,
) -> Result<Vec<String>, CommandError> {
    let collection_ref = normalize_collection_ref(tag);
    if collection_ref.is_empty() {
        return Err(CommandError::Internal("collection ref is empty".to_string()));
    }
    validate_collection_ref(&collection_ref).map_err(CommandError::Internal)?;
    if connected {
        require_collection_page(conn, vault, &collection_ref)?;
    }
    let names = collection_link_matcher(conn, &collection_ref)?;

    let mut seen = std::collections::HashSet::new();
    let mut rewrites = Vec::with_capacity(slugs.len());
    for slug in slugs {
        if !seen.insert(slug.as_str()) {
            continue;
        }
        validate_slug(slug).map_err(|e| CommandError::Internal(e.to_string()))?;
        let path = vault.element_path(slug);
        if !path.exists() {
            continue;
        }
        let (_, content) = files::read_element_file(vault, &path)?;
        let parsed = parse_markdown_document(slug, &content, file_saved_at(&path))
            .map_err(|e| CommandError::Internal(e.to_string()))?;
        let mut collections = parsed.element.frontmatter.tags;
        if collections.iter().any(|link| names(link)) == connected {
            continue;
        }
        if connected {
            collections.push(collection_ref.clone());
        } else {
            collections.retain(|link| !names(link));
        }
        rewrites.push(MembershipRewrite::prepare(vault, slug, path, content, &collections)?);
    }
    commit_own_rewrites(conn, vault, "set_elements_membership", rewrites)
}

/// Publish membership rewrites as Mine's own writes and return the slugs of
/// the elements written (SPEC_THUMBNAILS.md, «Свои записи Mine»). Each note is
/// told to the watcher by its bytes, so the watcher passes over exactly this
/// write and hears any other change of the note, however soon after; and each
/// is projected in the publishing transaction as a pass over the space
/// projects it, the row and the source stamp together, so no later pass finds
/// anything new in it.
///
/// Until 15.11.2026 a membership command wrote the row alone and left the
/// rest to the watcher, which indexed the note again and told every tab of
/// the space, the calling one included, to read its whole feed
/// (SPEC_INTEGRATION.md, «Список изменённых элементов»).
fn commit_own_rewrites(
    conn: &Connection,
    vault: &VaultLayout,
    operation: &'static str,
    rewrites: Vec<MembershipRewrite>,
) -> Result<Vec<String>, CommandError> {
    if rewrites.is_empty() {
        return Ok(Vec::new());
    }
    let written: Vec<(String, PathBuf)> = rewrites
        .iter()
        .map(|rewrite| (rewrite.projection.element.slug.clone(), rewrite.path.clone()))
        .collect();
    let own_bytes: Vec<Vec<u8>> = rewrites.iter().map(|rewrite| rewrite.bytes.clone()).collect();
    let staged = StagedSourceMutation::stage(
        rewrites
            .into_iter()
            .map(|rewrite| rewrite.into_source_write().0)
            .collect(),
    )?;
    for ((slug, _), bytes) in written.iter().zip(&own_bytes) {
        note_write::expect_own_write(vault, slug, bytes);
    }
    staged.commit_with_index(conn, operation, |index_conn| {
        for (_, path) in &written {
            reconcile::project_source_path(index_conn, vault, path)?;
        }
        Ok(())
    })?;
    Ok(written.into_iter().map(|(slug, _)| slug).collect())
}

/// Whether an element's link names the collection `collection_ref`: by the ref or
/// by the path of the page the index last saw for it
/// (`link_names_collection`, SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К4).
pub(crate) fn collection_link_matcher(
    conn: &Connection,
    collection_ref: &str,
) -> Result<impl Fn(&str) -> bool, CommandError> {
    let collection_ref = collection_ref.to_string();
    let page_slug = index::channel_source_slug(conn, &collection_ref)?;
    Ok(move |link: &str| link_names_collection(link, &collection_ref, page_slug.as_deref()))
}

/// Connect the element `slug` to the collection `tag`, or disconnect it.
///
/// Connecting needs the collection's page and refuses before anything is
/// written without one; disconnecting takes the link off whether the page
/// exists or not (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7 and К8). The new
/// list is built from the element's text, never from the index, so links to
/// names without a page stay where they are (К2).
pub(crate) fn set_element_membership(
    conn: &Connection,
    vault: &VaultLayout,
    slug: &str,
    tag: &str,
    connected: bool,
) -> Result<(), CommandError> {
    validate_slug(slug).map_err(|e| CommandError::Internal(e.to_string()))?;
    let collection_ref = normalize_collection_ref(tag);
    if connected && collection_ref.is_empty() {
        return Err(CommandError::Internal(
            "collection ref is empty".to_string(),
        ));
    }
    if !collection_ref.is_empty() {
        validate_collection_ref(&collection_ref).map_err(CommandError::Internal)?;
    }
    if connected {
        require_collection_page(conn, vault, &collection_ref)?;
    }
    let names = collection_link_matcher(conn, &collection_ref)?;

    let path = vault.element_path(slug);
    let (_, content) = files::read_element_file(vault, &path)?;
    let parsed = parse_markdown_document(slug, &content, file_saved_at(&path))
        .map_err(|e| CommandError::Internal(e.to_string()))?;
    let mut collections = parsed.element.frontmatter.tags;
    if connected {
        if !collections.iter().any(|link| names(link)) {
            collections.push(collection_ref);
        }
    } else {
        collections.retain(|link| !names(link));
    }

    let rewrite = MembershipRewrite::prepare(vault, slug, path, content, &collections)?;
    commit_own_rewrites(conn, vault, "rewrite_element_collections", vec![rewrite])?;
    Ok(())
}

/// An element's membership written into its source, with what the written file
/// reads as. The index holds that reading, never the model the change was
/// planned on: what the file says is what Mine shows.
pub(crate) struct MembershipRewrite {
    path: PathBuf,
    /// The bytes the rewrite was built from.
    pub(crate) expected: Vec<u8>,
    /// The bytes to write.
    pub(crate) bytes: Vec<u8>,
    /// The written file as the index holds it.
    projection: ElementProjection,
}

/// One element as the index holds it.
pub(crate) struct ElementProjection {
    element: ElementFile,
    origin: String,
    index_warning: Option<String>,
}

impl ElementProjection {
    /// Write the element's row.
    pub(crate) fn upsert(&self, conn: &Connection, vault: &VaultLayout) -> anyhow::Result<()> {
        index::upsert_element_with_diagnostics(
            conn,
            &self.element,
            Some(vault.root()),
            Some(self.origin.as_str()),
            self.index_warning.as_deref(),
        )
        .map(|_| ())
    }
}

impl MembershipRewrite {
    /// Write `collections` as the membership of `content`, the text read from
    /// `path`, and read the result back. Properties that cannot take the
    /// change in place are refused: nothing is written, nothing indexed
    /// (`SPEC_AUDIT_FIXES.md`, Ф1).
    pub(crate) fn prepare(
        vault: &VaultLayout,
        slug: &str,
        path: PathBuf,
        content: String,
        collections: &[String],
    ) -> Result<Self, CommandError> {
        let patched = patch_collections_frontmatter(&content, collections).map_err(|_| {
            CommandError::FrontmatterNotWritable {
                path: path.display().to_string(),
            }
        })?;
        let written = parse_markdown_document(slug, &patched, file_saved_at(&path))
            .map_err(|e| CommandError::Internal(e.to_string()))?;
        let mut element = written.element;
        files::normalize_element_media_refs_for_index(
            &mut media_refs::MediaResolver::new(vault),
            &mut element,
        );
        Ok(Self {
            path,
            expected: content.into_bytes(),
            bytes: patched.into_bytes(),
            projection: ElementProjection {
                element,
                origin: written.origin,
                index_warning: written.index_warning,
            },
        })
    }

    /// The source write, refused when the file no longer holds what was read,
    /// and the row the index takes with it.
    pub(crate) fn into_source_write(self) -> (SourceFileWrite, ElementProjection) {
        (
            SourceFileWrite::replace(self.path, self.expected, self.bytes),
            self.projection,
        )
    }
}

fn file_saved_at(path: &std::path::Path) -> DateTime {
    let time = std::fs::metadata(path)
        .ok()
        .and_then(|metadata| metadata.created().ok().or_else(|| metadata.modified().ok()))
        .unwrap_or_else(std::time::SystemTime::now);
    DateTime::new(&crate::util::system_time_to_iso8601(time))
        // infallible inner unwrap: parsing a hardcoded valid ISO-8601 literal.
        .unwrap_or_else(|_| DateTime::new("1970-01-01T00:00:00Z").unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db;

    #[test]
    fn patch_collections_frontmatter_inserts_minimal_frontmatter_for_foreign_markdown() {
        let input = "# Note\n\nBody";
        let output = patch_collections_frontmatter(input, &["design".to_string()]).unwrap();
        assert_eq!(
            output,
            "---\nMine Collections:\n  - \"[[design]]\"\n---\n# Note\n\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_preserves_unknown_fields_and_obsidian_tags() {
        let input = "---\naliases:\n  - A\n# keep me\ntags:\n  - old\ncssclasses: wide\n---\nBody";
        let output =
            patch_collections_frontmatter(input, &["design/typography".to_string()]).unwrap();
        assert_eq!(
            output,
            "---\naliases:\n  - A\n# keep me\ntags:\n  - old\ncssclasses: wide\nMine Collections:\n  - \"[[design/typography]]\"\n---\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_preserves_scalar_obsidian_tags() {
        let input = "---\ntype: meeting\ntags: \"design typography\"\n---\nBody";
        let output = patch_collections_frontmatter(
            input,
            &[
                "design".to_string(),
                "typography".to_string(),
                "аркада".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(
            output,
            "---\ntype: meeting\ntags: \"design typography\"\nMine Collections:\n  - \"[[design]]\"\n  - \"[[typography]]\"\n  - \"[[аркада]]\"\n---\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_updates_existing_mine_collections() {
        let input = "---\ntags: design typography\nMine Collections:\n  - old\n---\nBody";
        let output = patch_collections_frontmatter(
            input,
            &[
                "design".to_string(),
                "typography".to_string(),
                "local-first".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(
            output,
            "---\ntags: design typography\nMine Collections:\n  - \"[[design]]\"\n  - \"[[typography]]\"\n  - \"[[local-first]]\"\n---\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_removes_collections_but_preserves_obsidian_tags() {
        let input = "---\ntags:\n  - old\nMine Collections:\n  - design\n---\nBody";
        let output = patch_collections_frontmatter(input, &[]).unwrap();
        assert_eq!(
            output,
            "---\ntags:\n  - old\nMine Collections: []\n---\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_writes_empty_override_for_legacy_tags() {
        let input = "---\ntags:\n  - old\n---\nBody";
        let output = patch_collections_frontmatter(input, &[]).unwrap();
        assert_eq!(
            output,
            "---\ntags:\n  - old\nMine Collections: []\n---\nBody"
        );
    }

    #[test]
    fn patch_collections_frontmatter_treats_unclosed_fence_as_body() {
        let input = "---\ntags:\n  - old";
        let output = patch_collections_frontmatter(input, &["new".to_string()]).unwrap();
        assert_eq!(
            output,
            "---\nMine Collections:\n  - \"[[new]]\"\n---\n---\ntags:\n  - old"
        );
    }

    #[test]
    fn patch_collections_frontmatter_rejects_invalid_yaml_inside_fence() {
        let input = "---\ntype: article\n\tbad\n---\nBody";
        let err = patch_collections_frontmatter(input, &["new".to_string()]).unwrap_err();
        assert_eq!(
            err,
            crate::domain::source_patch::SourcePatchError::MalformedFrontmatter {
                field: crate::domain::collection::MINE_COLLECTIONS_FIELD
            }
        );
    }

    /// A space with one indexed element written as `source`.
    fn space_with_element(source: &str) -> (tempfile::TempDir, VaultLayout, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let path = vault.element_path("Note");
        std::fs::write(&path, source).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let parsed = parse_markdown_document("Note", source, file_saved_at(&path)).unwrap();
        index::upsert_element(&conn, &parsed.element, Some(vault.root())).unwrap();
        (dir, vault, conn)
    }

    /// A collection page `<name>.md` at the root of the space, indexed: only a
    /// collection with a page is one (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    fn collection_page(vault: &VaultLayout, conn: &Connection, name: &str) {
        let source = "---\ntype: channel\nsaved_at: 2026-07-10T00:00:00Z\n---\n";
        let path = vault.element_path(name);
        std::fs::write(&path, source).unwrap();
        let parsed = parse_markdown_document(name, source, file_saved_at(&path)).unwrap();
        index::upsert_element(conn, &parsed.element, Some(vault.root())).unwrap();
        let facts = index::page_order_facts(&parsed.element, source);
        index::upsert_channel_from_element_in_vault(conn, vault, &parsed.element, &facts).unwrap();
    }

    /// The membership Mine reads from the element on disk, after checking that
    /// its properties are still valid YAML.
    fn membership_on_disk(vault: &VaultLayout) -> Vec<String> {
        let path = vault.element_path("Note");
        let source = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_markdown_document("Note", &source, file_saved_at(&path)).unwrap();
        assert_eq!(parsed.origin, "partial_frontmatter", "{source}");
        assert_eq!(parsed.index_warning, None, "{source}");
        parsed.element.frontmatter.tags
    }

    /// Г1.5: an element whose properties are a flow mapping joins a collection
    /// inside the braces; the file stays valid YAML and the index says what
    /// the file says.
    #[test]
    fn flow_mapping_element_joins_a_collection_and_stays_valid() {
        let (_dir, vault, conn) = space_with_element(
            "---\n{aliases: [A], saved_at: 2026-07-10T00:00:00Z}\n---\nBody",
        );
        collection_page(&vault, &conn, "Design");

        set_element_membership(&conn, &vault, "Note", "Design", true).unwrap();

        assert_eq!(
            std::fs::read_to_string(vault.element_path("Note")).unwrap(),
            "---\n{aliases: [A], saved_at: 2026-07-10T00:00:00Z, Mine Collections: [\"[[Design]]\"]}\n---\nBody"
        );
        assert_eq!(membership_on_disk(&vault), vec!["Design"]);
        assert_eq!(index::get_element(&conn, "Note").unwrap().unwrap().tags, vec!["Design"]);

        set_element_membership(&conn, &vault, "Note", "Design", false).unwrap();

        assert_eq!(
            std::fs::read_to_string(vault.element_path("Note")).unwrap(),
            "---\n{aliases: [A], saved_at: 2026-07-10T00:00:00Z}\n---\nBody"
        );
        assert!(index::get_element(&conn, "Note").unwrap().unwrap().tags.is_empty());
    }

    /// Г1.5: properties the writer would break are refused with a typed error;
    /// the file stays byte for byte and the index keeps its row.
    #[test]
    fn properties_the_writer_would_break_are_refused_and_left_alone() {
        let source = "---\n  aliases: [A]\n  saved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_element(source);
        collection_page(&vault, &conn, "Design");

        let refused = set_element_membership(&conn, &vault, "Note", "Design", true);

        assert!(
            matches!(refused, Err(CommandError::FrontmatterNotWritable { .. })),
            "{refused:?}"
        );
        assert_eq!(std::fs::read_to_string(vault.element_path("Note")).unwrap(), source);
        assert!(index::get_element(&conn, "Note").unwrap().unwrap().tags.is_empty());
    }

    /// Г1.5: a collection rename across elements refuses as a whole when one
    /// element cannot take it; no element is written.
    #[test]
    fn membership_write_refuses_an_element_edited_after_it_was_read() {
        let source = "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_element(source);
        let path = vault.element_path("Note");
        let rewrite =
            MembershipRewrite::prepare(&vault, "Note", path.clone(), source.to_string(), &["New".to_string()])
                .unwrap();
        std::fs::write(&path, "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nEdited in Obsidian").unwrap();

        let refused = commit_own_rewrites(&conn, &vault, "rewrite_element_collections", vec![rewrite]);

        assert!(matches!(refused, Err(CommandError::SourceChanged { .. })), "{refused:?}");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nEdited in Obsidian"
        );
    }

    /// A membership write is Mine's own: the watcher passes over the note
    /// while it holds exactly the bytes the command wrote, and hears any
    /// other change of it, however soon after (SPEC_INTEGRATION.md, «Список
    /// изменённых элементов»; SPEC_EDITING.md, Л3.6).
    #[test]
    fn membership_write_is_passed_over_and_a_change_after_it_is_heard() {
        let (_dir, vault, conn) = space_with_element("---
saved_at: 2026-07-10T00:00:00Z
---
Body");
        collection_page(&vault, &conn, "Design");
        let path = vault.element_path("Note");
        assert!(!note_write::is_own_write(&vault, &path));

        set_element_membership(&conn, &vault, "Note", "Design", true).unwrap();
        assert!(note_write::is_own_write(&vault, &path));

        // Obsidian saves the note a moment later: not Mine's bytes.
        let written = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, format!("{written}\nEdited in Obsidian")).unwrap();
        assert!(!note_write::is_own_write(&vault, &path));
    }

    /// The command does the watcher's part of the write: the note is in the
    /// index with its source stamp, so a pass over the space finds nothing
    /// new in it and tells no tab to read again.
    #[test]
    fn membership_write_leaves_nothing_for_a_pass_over_the_space() {
        let (_dir, vault, conn) = space_with_elements(&[
            ("One", "---
saved_at: 2026-07-10T00:00:00Z
---
Body one"),
            ("Two", "---
saved_at: 2026-07-11T00:00:00Z
---
Body two"),
        ]);
        collection_page(&vault, &conn, "Design");
        // The pass that brings the fixture's index up to its files.
        reconcile::reconcile_vault(&conn, &vault).unwrap();
        let stamp = |slug: &str| -> Option<String> {
            conn.query_row(
                "SELECT source_stamp FROM source_index_state WHERE slug = ?1",
                [slug],
                |row| row.get(0),
            )
            .ok()
        };
        let before = stamp("One");

        let written = set_elements_membership_inner(
            &conn,
            &vault,
            &["One".to_string(), "Two".to_string(), "One".to_string()],
            "Design",
            true,
        )
        .unwrap();
        assert_eq!(written, vec!["One".to_string(), "Two".to_string()]);
        // The stamp moved with the row, in the publishing transaction.
        assert!(stamp("One").is_some());
        assert_ne!(stamp("One"), before);
        let generation = crate::storage::projection::current_generation(&conn).unwrap();

        reconcile::reconcile_vault(&conn, &vault).unwrap();
        assert_eq!(
            crate::storage::projection::current_generation(&conn).unwrap(),
            generation,
            "the pass wrote the index again"
        );

        // An element that already is as asked is not written and not named.
        let again = set_elements_membership_inner(&conn, &vault, &["One".to_string()], "Design", true).unwrap();
        assert!(again.is_empty());
    }

    #[test]
    fn element_rewrite_restores_source_when_index_update_fails() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let path = vault.element_path("Note");
        let original = "---\ntype: article\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[Old]]\"\n---\nBody";
        std::fs::write(&path, original).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let original_parsed =
            parse_markdown_document("Note", original, file_saved_at(&path)).unwrap();
        index::upsert_element(&conn, &original_parsed.element, Some(vault.root())).unwrap();
        collection_page(&vault, &conn, "Old");
        let rewrite = MembershipRewrite::prepare(
            &vault,
            "Note",
            path.clone(),
            original.to_string(),
            &["New".to_string()],
        )
        .unwrap();
        conn.execute_batch(
            "CREATE TRIGGER reject_tag_update
             BEFORE UPDATE ON elements
             WHEN new.slug = 'Note'
             BEGIN
                 SELECT RAISE(ABORT, 'injected tag index failure');
             END;",
        )
        .unwrap();

        let result = commit_own_rewrites(&conn, &vault, "rewrite_element_collections", vec![rewrite]);

        assert!(result.is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert_eq!(
            index::get_element(&conn, "Note").unwrap().unwrap().tags,
            vec!["Old"]
        );
    }

    /// A space with elements `slug -> source`, indexed.
    fn space_with_elements(elements: &[(&str, &str)]) -> (tempfile::TempDir, VaultLayout, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        for (slug, source) in elements {
            let path = vault.element_path(slug);
            std::fs::write(&path, source).unwrap();
            let parsed = parse_markdown_document(slug, source, file_saved_at(&path)).unwrap();
            index::upsert_element(&conn, &parsed.element, Some(vault.root())).unwrap();
        }
        (dir, vault, conn)
    }

    fn tags_on_disk(vault: &VaultLayout, slug: &str) -> Vec<String> {
        let path = vault.element_path(slug);
        let source = std::fs::read_to_string(&path).unwrap();
        parse_markdown_document(slug, &source, file_saved_at(&path))
            .unwrap()
            .element
            .frontmatter
            .tags
    }

    /// Е6.1: the group selection's Connect and Disconnect change every element
    /// at once, file and index.
    #[test]
    fn many_elements_join_and_leave_a_collection_in_one_mutation() {
        let plain = "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_elements(&[("A", plain), ("B", plain), ("C", plain)]);
        collection_page(&vault, &conn, "Design");
        let slugs = vec!["A".to_string(), "B".to_string(), "C".to_string(), "A".to_string()];

        set_elements_membership_inner(&conn, &vault, &slugs, "Design", true).unwrap();
        for slug in ["A", "B", "C"] {
            assert_eq!(tags_on_disk(&vault, slug), vec!["Design"], "{slug}");
        }
        assert_eq!(index::list_elements_by_tag(&conn, "Design").unwrap().len(), 3);

        set_elements_membership_inner(&conn, &vault, &slugs, "Design", false).unwrap();
        for slug in ["A", "B", "C"] {
            assert!(tags_on_disk(&vault, slug).is_empty(), "{slug}");
        }
        assert!(index::list_elements_by_tag(&conn, "Design").unwrap().is_empty());
    }

    /// Е6.1: one element that cannot take the change leaves every element as it
    /// was; element after element, the elements before it were already changed.
    #[test]
    fn one_element_that_cannot_change_leaves_the_whole_selection_as_it_was() {
        let plain = "---\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[Design]]\"\n---\nBody";
        let unwritable = "---\n  saved_at: 2026-07-10T00:00:00Z\n  Mine Collections: [\"[[Design]]\"]\n---\nBody";
        let (_dir, vault, conn) = space_with_elements(&[("A", plain), ("B", unwritable), ("C", plain)]);
        collection_page(&vault, &conn, "Design");
        let slugs = vec!["A".to_string(), "B".to_string(), "C".to_string()];

        let refused = set_elements_membership_inner(&conn, &vault, &slugs, "Design", false);

        assert!(matches!(refused, Err(CommandError::FrontmatterNotWritable { .. })), "{refused:?}");
        assert_eq!(std::fs::read_to_string(vault.element_path("A")).unwrap(), plain);
        assert_eq!(std::fs::read_to_string(vault.element_path("B")).unwrap(), unwritable);
        assert_eq!(std::fs::read_to_string(vault.element_path("C")).unwrap(), plain);
        assert_eq!(index::list_elements_by_tag(&conn, "Design").unwrap().len(), 3);
    }

    /// Е6.1: an element already out of the collection (a stale selection) and a
    /// element gone from the space are skipped; the rest leave it. Connecting to
    /// a name without a page refuses before anything is written (К7).
    #[test]
    fn a_stale_or_vanished_element_is_skipped_and_a_pageless_name_refuses() {
        let member = "---\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[Design]]\"\n---\nBody";
        let outsider = "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_elements(&[("A", member), ("B", outsider), ("Gone", member)]);
        collection_page(&vault, &conn, "Design");
        std::fs::remove_file(vault.element_path("Gone")).unwrap();
        let slugs = vec!["A".to_string(), "B".to_string(), "Gone".to_string()];

        set_elements_membership_inner(&conn, &vault, &slugs, "Design", false).unwrap();
        assert!(tags_on_disk(&vault, "A").is_empty());
        assert_eq!(std::fs::read_to_string(vault.element_path("B")).unwrap(), outsider);

        let refused = set_elements_membership_inner(&conn, &vault, &slugs, "Pageless", true);
        assert!(matches!(refused, Err(CommandError::CollectionNotFound { .. })), "{refused:?}");
        assert_eq!(std::fs::read_to_string(vault.element_path("B")).unwrap(), outsider);
    }

    /// The links of the element on disk, in file order, pages or not.
    fn links_on_disk(vault: &VaultLayout) -> Vec<String> {
        let path = vault.element_path("Note");
        let source = std::fs::read_to_string(&path).unwrap();
        parse_markdown_document("Note", &source, file_saved_at(&path))
            .unwrap()
            .element
            .frontmatter
            .tags
    }

    /// К7 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md): connecting to a name without
    /// a page refuses with `CollectionNotFound`, and the element stays byte for
    /// byte; nothing reaches the index.
    #[test]
    fn connecting_to_a_name_without_a_page_refuses_and_writes_nothing() {
        let source = "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_element(source);

        let refused = set_element_membership(&conn, &vault, "Note", "Pageless", true);

        match refused {
            Err(CommandError::CollectionNotFound { collection }) => assert_eq!(collection, "Pageless"),
            other => panic!("expected CollectionNotFound, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(vault.element_path("Note")).unwrap(), source);
        assert!(index::list_elements_by_tag(&conn, "Pageless").unwrap().is_empty());
        // A note of that name that is no collection page is no page either.
        std::fs::write(vault.element_path("Pageless"), "---\ntype: article\n---\nJust a note").unwrap();
        assert!(matches!(
            set_element_membership(&conn, &vault, "Note", "Pageless", true),
            Err(CommandError::CollectionNotFound { .. })
        ));
        assert_eq!(std::fs::read_to_string(vault.element_path("Note")).unwrap(), source);
    }

    /// К7: the page is found on disk, as rename and delete find it, even when
    /// the index has not seen it yet.
    #[test]
    fn connecting_finds_a_page_the_index_has_not_seen() {
        let (_dir, vault, conn) = space_with_element("---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody");
        std::fs::write(
            vault.element_path("Fresh"),
            "---\ntype: channel\nsaved_at: 2026-07-10T00:00:00Z\n---\n",
        )
        .unwrap();

        set_element_membership(&conn, &vault, "Note", "Fresh", true).unwrap();

        assert_eq!(links_on_disk(&vault), vec!["Fresh"]);
    }

    /// К7: a bare name two pages share is ambiguous and refuses with the
    /// ambiguity error rename and delete give; the element is untouched.
    #[test]
    fn connecting_to_an_ambiguous_name_refuses_like_rename_and_delete() {
        let source = "---\nsaved_at: 2026-07-10T00:00:00Z\n---\nBody";
        let (_dir, vault, conn) = space_with_element(source);
        for folder in ["A", "B"] {
            std::fs::create_dir_all(vault.root().join(folder)).unwrap();
            std::fs::write(
                vault.element_path(&format!("{folder}/Design")),
                "---\ntype: channel\nsaved_at: 2026-07-10T00:00:00Z\n---\n",
            )
            .unwrap();
        }
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();

        let refused = set_element_membership(&conn, &vault, "Note", "Design", true);

        match refused {
            Err(CommandError::Internal(message)) => assert!(message.contains("ambiguous"), "{message}"),
            other => panic!("expected the ambiguity error, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(vault.element_path("Note")).unwrap(), source);
    }

    /// К4: an element that names the collection with its page's folder,
    /// `[[Collections/Design]]`, is a member: connecting adds no second link,
    /// disconnecting takes that link off, for one element and for a selection.
    #[test]
    fn a_link_with_the_page_folder_is_taken_off_on_disconnect() {
        let by_folder = "---\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[Collections/Design]]\"\n  - \"[[Other]]\"\n---\nBody";
        let (_dir, vault, conn) =
            space_with_elements(&[("Note", by_folder), ("A", by_folder), ("B", by_folder)]);
        std::fs::create_dir_all(vault.root().join("Collections")).unwrap();
        collection_page(&vault, &conn, "Collections/Design");

        set_element_membership(&conn, &vault, "Note", "Design", true).unwrap();
        assert_eq!(std::fs::read_to_string(vault.element_path("Note")).unwrap(), by_folder);
        set_element_membership(&conn, &vault, "Note", "Design", false).unwrap();
        assert_eq!(tags_on_disk(&vault, "Note"), vec!["Other"]);

        let slugs = vec!["A".to_string(), "B".to_string()];
        set_elements_membership_inner(&conn, &vault, &slugs, "Design", true).unwrap();
        assert_eq!(std::fs::read_to_string(vault.element_path("A")).unwrap(), by_folder);
        set_elements_membership_inner(&conn, &vault, &slugs, "Design", false).unwrap();
        for slug in ["A", "B"] {
            assert_eq!(tags_on_disk(&vault, slug), vec!["Other"], "{slug}");
        }
        assert!(index::get_all_tags(&conn).unwrap().is_empty());
    }

    /// К8: disconnecting takes off a link whose collection has no page.
    #[test]
    fn disconnecting_a_link_without_a_page_takes_it_off() {
        let (_dir, vault, conn) = space_with_element(
            "---\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[Pageless]]\"\n---\nBody",
        );

        set_element_membership(&conn, &vault, "Note", "Pageless", false).unwrap();

        assert!(links_on_disk(&vault).is_empty());
        assert!(index::list_elements_by_tag(&conn, "Pageless").unwrap().is_empty());
    }

    /// К2: connecting and disconnecting another collection leaves a link
    /// whose name has no page where it is: the write is built from the file.
    #[test]
    fn other_membership_writes_keep_a_link_without_a_page_in_place() {
        let (_dir, vault, conn) = space_with_element(
            "---\nsaved_at: 2026-07-10T00:00:00Z\nMine Collections:\n  - \"[[First]]\"\n  - \"[[Pageless]]\"\n  - \"[[Last]]\"\n---\nBody",
        );
        for name in ["First", "Last", "Design"] {
            collection_page(&vault, &conn, name);
        }

        set_element_membership(&conn, &vault, "Note", "Design", true).unwrap();
        assert_eq!(links_on_disk(&vault), vec!["First", "Pageless", "Last", "Design"]);

        set_element_membership(&conn, &vault, "Note", "First", false).unwrap();
        assert_eq!(links_on_disk(&vault), vec!["Pageless", "Last", "Design"]);
        // The index shows the collections with pages only, and still
        // mirrors the link (К9).
        assert_eq!(index::get_element(&conn, "Note").unwrap().unwrap().tags, vec!["Design", "Last"]);
        assert_eq!(index::list_elements_by_tag(&conn, "Pageless").unwrap().len(), 1);
    }
}
