// Media reference resolution for Markdown and Obsidian inline embeds.
//
// Standard Markdown image paths are resolved relative to the containing note.
// Obsidian embeds additionally support basename lookup through the vault.

use mine_core::links::{LinkIndex, LinkResolution, LinkSyntax};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, thiserror::Error)]
#[error("ambiguous media reference: {0}")]
pub struct AmbiguousMediaReference(pub String);

use crate::domain::element::{FileReference, InlineMediaReference, InlineMediaSyntax};
use crate::domain::vault::VaultLayout;

/// Media resolver over one snapshot of the vault's file list.
///
/// Resolving a bare name (`![[photo.jpg]]`, `file: "[[photo.jpg]]"`) needs
/// the list of every file in the vault, and building that list walks the
/// whole tree. The resolver walks at most once, on its first lookup that
/// needs the list, and answers every later lookup from that snapshot. A bulk
/// pass (reconcile, the preview pass, the thumbnail sweep) owns one resolver
/// and hands it to every element it visits, so the pass walks the vault once,
/// not once per reference: on a space of hundreds of notes in iCloud Drive
/// the per-reference walk turned indexing into minutes of directory listing.
///
/// The free functions below are for one-off lookups outside a pass: each
/// builds its own resolver and so its own snapshot.
///
/// A snapshot can miss a file that appears while the pass runs. Whoever
/// creates a resolver for a pass states, at that point, why that is safe.
pub struct MediaResolver<'a> {
    vault: &'a VaultLayout,
    link_index: Option<Arc<LinkIndex>>,
}

impl<'a> MediaResolver<'a> {
    pub fn new(vault: &'a VaultLayout) -> Self {
        Self {
            vault,
            link_index: None,
        }
    }

    /// A resolver over a path index the caller already holds: it never walks
    /// the vault. `index` must hold every file of `vault` that
    /// [`list_files`] lists, as they are now; whoever passes it states why
    /// it does (the pass over a space lists the files itself,
    /// `reconcile::keep_files`). It answers every lookup as a resolver that
    /// walked would.
    pub fn with_link_index(vault: &'a VaultLayout, index: Arc<LinkIndex>) -> Self {
        Self {
            vault,
            link_index: Some(index),
        }
    }

    /// The vault this resolver resolves against.
    pub fn vault(&self) -> &'a VaultLayout {
        self.vault
    }

    /// Resolve an inline media reference using syntax-specific rules:
    /// Markdown images relative to the note, Obsidian embeds by Obsidian's
    /// own link rule (a bare name anywhere in the vault, when unique).
    pub fn resolve_inline_media(
        &mut self,
        element_slug: &str,
        reference: &InlineMediaReference,
    ) -> Option<PathBuf> {
        let syntax = match reference.syntax {
            InlineMediaSyntax::MarkdownImage => LinkSyntax::MarkdownPath,
            InlineMediaSyntax::ObsidianEmbed => LinkSyntax::Obsidian,
        };
        let source = format!("{element_slug}.md");
        resolve_with_index(
            self.vault,
            self.link_index(),
            &source,
            &reference.source,
            syntax,
        )
    }

    /// The file a body reference of any link form names
    /// (`element::iter_file_references`, SPEC_AUDIT_FIXES.md, Г1.1).
    pub fn resolve_file_reference(
        &mut self,
        element_slug: &str,
        reference: &FileReference,
    ) -> Option<PathBuf> {
        let source = format!("{element_slug}.md");
        resolve_with_index(
            self.vault,
            self.link_index(),
            &source,
            &reference.target,
            reference.syntax,
        )
    }

    /// Resolve an inline media reference and render it vault-root-relative.
    pub fn resolve_inline_media_root_relative(
        &mut self,
        element_slug: &str,
        reference: &InlineMediaReference,
    ) -> Option<String> {
        self.resolve_inline_media(element_slug, reference)
            .and_then(|path| self.vault.root_relative_reference(&path))
    }

    pub fn resolve_note_target(&mut self, element_slug: &str, reference: &str) -> Option<String> {
        let source = format!("{element_slug}.md");
        match self
            .link_index()
            .resolve(&source, reference, LinkSyntax::Obsidian)
        {
            LinkResolution::Resolved(path) if path.ends_with(".md") => Some(path),
            _ => None,
        }
    }

    /// Resolve a frontmatter media field as a normal local path: `./` and
    /// `../` relative to the note, anything else by Obsidian's link rule.
    pub fn resolve_frontmatter_media(
        &mut self,
        element_slug: &str,
        reference: &str,
    ) -> Option<PathBuf> {
        let syntax = if reference.starts_with("./") || reference.starts_with("../") {
            LinkSyntax::MarkdownPath
        } else {
            LinkSyntax::Obsidian
        };
        let vault = self.vault;
        resolve_with_index(
            vault,
            self.link_index(),
            &format!("{element_slug}.md"),
            reference,
            syntax,
        )
    }

    /// Resolve a media path that already came from the SQLite index.
    ///
    /// Indexed media paths are normalized to vault-root-relative when
    /// possible, so an exact root path is tried first and needs no snapshot;
    /// legacy rows may still contain note-relative values.
    pub fn resolve_indexed_media(&mut self, element_slug: &str, reference: &str) -> Option<PathBuf> {
        if let Some(path) = exact_indexed_root_path(self.vault.root(), reference) {
            return Some(path);
        }
        self.resolve_frontmatter_media(element_slug, reference)
    }

    /// Find the document of a collection, wherever it sits in the vault.
    ///
    /// A collection is referred to by name (`[[Каталоги]]`), while its
    /// document is a file that may live in any folder. Returns `None` when
    /// no such document exists: the caller decides whether that is an error
    /// or an invitation to create one.
    pub fn resolve_collection_document(&mut self, collection_ref: &str) -> Option<PathBuf> {
        let vault = self.vault;
        resolve_with_index(
            vault,
            self.link_index(),
            "source.md",
            collection_ref,
            LinkSyntax::Obsidian,
        )
    }

    /// The vault's path index, built from one walk on first use.
    pub fn link_index(&mut self) -> &LinkIndex {
        self.link_index
            .get_or_insert_with(|| Arc::new(build_link_index(self.vault.root())))
    }

    /// Destructive actions may resolve a short name only when it is unique.
    pub fn unique_basename(
        &mut self,
        file_name: &str,
    ) -> Result<Option<PathBuf>, AmbiguousMediaReference> {
        match self.link_index().resolve_basename(file_name) {
            LinkResolution::Resolved(path) => Ok(Some(self.vault.root().join(path))),
            LinkResolution::Missing => Ok(None),
            LinkResolution::Ambiguous(_) => Err(AmbiguousMediaReference(file_name.into())),
        }
    }
}

/// Find the document of a collection, wherever it sits in the vault.
///
/// A collection is referred to by name (`[[Каталоги]]`), while its document is
/// a file that may live in any folder. Commands that open, rename or delete a
/// collection used to assume the vault root; once collections moved into their
/// own folder that assumption stopped holding.
///
/// Returns `None` when no such document exists — the caller decides whether
/// that is an error or an invitation to create one. One-off lookup: a pass
/// uses [`MediaResolver::resolve_collection_document`].
pub fn resolve_collection_document(vault: &VaultLayout, collection_ref: &str) -> Option<PathBuf> {
    MediaResolver::new(vault).resolve_collection_document(collection_ref)
}

/// Enumerate every matching path for destructive collection operations.
/// Unlike best-effort display lookup, an incomplete directory read is an error.
/// Callers must check document type before deleting a matching filename.
pub fn collection_document_candidates(
    vault: &VaultLayout,
    collection_ref: &str,
) -> std::io::Result<Vec<PathBuf>> {
    fn collect(dir: &Path, name: &str, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let path = entry.path();
            if kind.is_dir() && !is_ignored_media_search_dir(&path) {
                collect(&path, name, out)?;
            } else if kind.is_file() && entry.file_name() == std::ffi::OsStr::new(name) {
                out.push(path);
            }
        }
        Ok(())
    }
    let mut paths = Vec::new();
    let name = collection_ref.rsplit('/').next().unwrap_or(collection_ref);
    collect(vault.root(), &format!("{name}.md"), &mut paths)?;
    if has_path_separator(collection_ref) {
        let relative = paths
            .iter()
            .filter_map(|path| path.strip_prefix(vault.root()).ok())
            .filter_map(|path| path.to_str())
            .collect::<Vec<_>>();
        let index = LinkIndex::new(&relative);
        return match index.resolve("source.md", collection_ref, LinkSyntax::Obsidian) {
            LinkResolution::Resolved(path)
                if path == format!("{collection_ref}.md")
                    || path.ends_with(&format!("/{collection_ref}.md")) =>
            {
                Ok(vec![vault.root().join(path)])
            }
            LinkResolution::Resolved(_)
            | LinkResolution::Missing
            | LinkResolution::Ambiguous(_) => Ok(Vec::new()),
        };
    }
    paths.sort();
    Ok(paths)
}

/// Resolve a frontmatter media field as a normal local path. One-off lookup:
/// a pass uses [`MediaResolver::resolve_frontmatter_media`].
pub fn resolve_frontmatter_media(
    vault: &VaultLayout,
    element_slug: &str,
    reference: &str,
) -> Option<PathBuf> {
    MediaResolver::new(vault).resolve_frontmatter_media(element_slug, reference)
}

/// Resolve a media path that already came from the SQLite index.
///
/// Indexed media paths are normalized to vault-root-relative when possible,
/// but legacy rows may still contain note-relative values. One-off lookup: a
/// pass uses [`MediaResolver::resolve_indexed_media`].
pub fn resolve_indexed_media(
    vault: &VaultLayout,
    element_slug: &str,
    reference: &str,
) -> Option<PathBuf> {
    MediaResolver::new(vault).resolve_indexed_media(element_slug, reference)
}

fn exact_indexed_root_path(root: &Path, reference: &str) -> Option<PathBuf> {
    if reference.is_empty() || reference.contains('\\') || reference.contains('\0') {
        return None;
    }
    let mut path = root.to_path_buf();
    for component in Path::new(reference).components() {
        let std::path::Component::Normal(part) = component else {
            return None;
        };
        path.push(part);
        if std::fs::symlink_metadata(&path)
            .ok()?
            .file_type()
            .is_symlink()
        {
            return None;
        }
    }
    std::fs::symlink_metadata(&path)
        .ok()?
        .is_file()
        .then_some(path)
}

/// Resolve an inline media reference using syntax-specific rules. One-off
/// lookup: a pass uses [`MediaResolver::resolve_inline_media`].
pub fn resolve_inline_media(
    vault: &VaultLayout,
    element_slug: &str,
    reference: &InlineMediaReference,
) -> Option<PathBuf> {
    MediaResolver::new(vault).resolve_inline_media(element_slug, reference)
}

fn resolve_with_index(
    vault: &VaultLayout,
    index: &LinkIndex,
    source: &str,
    reference: &str,
    syntax: LinkSyntax,
) -> Option<PathBuf> {
    match index.resolve(source, reference, syntax) {
        LinkResolution::Resolved(path) => Some(vault.root().join(path)),
        LinkResolution::Missing | LinkResolution::Ambiguous(_) => None,
    }
}

#[cfg(test)]
thread_local! {
    static LINK_INDEX_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// What a test runs when a walk of the vault starts on this thread.
    static ON_WALK: std::cell::RefCell<Option<Box<dyn FnMut()>>> = const { std::cell::RefCell::new(None) };
}

/// Run `on_walk` whenever `build_link_index` walks a vault on this thread,
/// until [`clear_on_walk`].
#[cfg(test)]
pub(crate) fn set_on_walk(on_walk: impl FnMut() + 'static) {
    ON_WALK.with(|hook| *hook.borrow_mut() = Some(Box::new(on_walk)));
}

#[cfg(test)]
pub(crate) fn clear_on_walk() {
    ON_WALK.with(|hook| *hook.borrow_mut() = None);
}

/// How many vault walks `build_link_index` has made on this thread. Tests use
/// the difference across a pass to prove the pass walks once, not per note.
#[cfg(test)]
pub(crate) fn link_index_builds() -> usize {
    LINK_INDEX_BUILDS.with(std::cell::Cell::get)
}

/// Walk the whole vault and index every file by path and basename.
///
/// The walk costs one directory listing per folder, which on iCloud Drive is
/// far from free: a pass keeps the result in a [`MediaResolver`] instead of
/// calling this per reference.
pub fn build_link_index(root: &Path) -> LinkIndex {
    #[cfg(test)]
    LINK_INDEX_BUILDS.with(|builds| builds.set(builds.get() + 1));
    #[cfg(test)]
    ON_WALK.with(|hook| {
        if let Some(on_walk) = hook.borrow_mut().as_mut() {
            on_walk();
        }
    });
    LinkIndex::new(list_files(root))
}

/// Every file under `root` by its path from `root`: the list
/// [`build_link_index`] indexes. Folders no note looks into are skipped
/// (hidden ones, `node_modules`, `target`, `__pycache__`), and a folder that
/// cannot be listed is skipped too.
pub fn list_files(root: &Path) -> Vec<String> {
    let mut files = Vec::new();
    collect_all_files(root, root, &mut files);
    files
}

fn collect_all_files(root: &Path, dir: &Path, files: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if !is_ignored_media_search_dir(&path) {
                collect_all_files(root, &path, files);
            }
        } else if kind.is_file() {
            if let Ok(relative) = path.strip_prefix(root) {
                if let Some(relative) = relative.to_str() {
                    files.push(relative.to_string());
                }
            }
        }
    }
}

/// Find a file by name anywhere under `root`, nearest to the root first.
///
/// The vault writes media references as Obsidian wikilinks — a bare name, not
/// a path — so a name alone is all a consumer outside the index has to go on.
/// Used by the asset protocol, which receives `<vault>/<name>` URLs built by
/// the frontend and must still find the file after the vault was sorted into
/// folders.
///
/// A feed asks for one name per image, so the walk is not made per request
/// (SPEC_DEEP_AUDIT.md, Е2.19, Н5): the index of names under each root is
/// kept and answers while the file it names is there. A name it does not
/// know, or knows at a path that is gone, walks the folder again, at most
/// once per [`NAME_INDEX_REFRESH`] for that root.
pub fn resolve_basename_under(root: &Path, file_name: &str) -> Option<PathBuf> {
    if file_name.contains('/') || file_name.contains('\\') {
        return None;
    }
    let resolve = |index: &LinkIndex| match index.resolve_basename(file_name) {
        LinkResolution::Resolved(path) => Some(root.join(path)),
        LinkResolution::Missing | LinkResolution::Ambiguous(_) => None,
    };
    let mut indexes = NAME_INDEXES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(known) = indexes.get(root) {
        if let Some(path) = resolve(&known.index).filter(|path| path.is_file()) {
            return Some(path);
        }
        if known.built.elapsed() < NAME_INDEX_REFRESH {
            return None;
        }
    }
    let index = build_link_index(root);
    let found = resolve(&index);
    indexes.insert(
        root.to_path_buf(),
        NameIndex {
            index,
            built: std::time::Instant::now(),
        },
    );
    found
}

/// The shortest time between two walks of one root for names it did not know.
const NAME_INDEX_REFRESH: std::time::Duration = std::time::Duration::from_secs(2);

/// Every file of a root by name, as of `built`.
struct NameIndex {
    index: LinkIndex,
    built: std::time::Instant,
}

/// The kept name indexes, by root. A space holds one; the map grows only
/// with the spaces opened in this process.
static NAME_INDEXES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<PathBuf, NameIndex>>> =
    std::sync::LazyLock::new(Default::default);

fn has_path_separator(reference: &str) -> bool {
    reference.contains('/') || reference.contains('\\')
}

fn is_ignored_media_search_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.starts_with('.') || matches!(name, "node_modules" | "target" | "__pycache__")
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{InlineMediaReference, InlineMediaSyntax};

    fn reference(source: &str, syntax: InlineMediaSyntax) -> InlineMediaReference {
        InlineMediaReference {
            source: source.to_string(),
            syntax,
        }
    }

    #[test]
    fn resolves_a_bare_name_from_a_sorted_vault() {
        // What the asset protocol faces: the frontend builds `<vault>/<name>`
        // from the index, but a sorted vault keeps media under Media/.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("Media")).unwrap();
        std::fs::write(root.join("Media/Work by — Hassco Design©.jpg"), b"jpg").unwrap();

        let resolved = resolve_basename_under(root, "Work by — Hassco Design©.jpg").unwrap();

        assert_eq!(resolved, root.join("Media/Work by — Hassco Design©.jpg"));
    }

    /// Е2.19 (Н5): the asset protocol asks for one name per image request;
    /// a feed of images must not walk the whole space for each of them.
    #[test]
    fn repeated_name_lookups_walk_the_space_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("Media")).unwrap();
        for index in 0..10 {
            std::fs::write(root.join(format!("Media/shot-{index}.png")), b"png").unwrap();
        }
        let before = link_index_builds();
        for index in 0..10 {
            let name = format!("shot-{index}.png");
            assert_eq!(resolve_basename_under(root, &name), Some(root.join("Media").join(&name)));
        }
        assert_eq!(link_index_builds() - before, 1, "every lookup walked the space");
    }

    #[test]
    fn ambiguous_basename_does_not_choose_the_root_copy() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("Media/nested")).unwrap();
        std::fs::write(root.join("shot.png"), b"png").unwrap();
        std::fs::write(root.join("Media/nested/shot.png"), b"png").unwrap();

        assert_eq!(resolve_basename_under(root, "shot.png"), None);
    }

    #[test]
    fn missing_name_resolves_to_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(resolve_basename_under(dir.path(), "absent.jpg").is_none());
    }

    #[test]
    fn markdown_image_stays_relative_to_note() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Notes")).unwrap();
        std::fs::create_dir_all(dir.path().join("Images")).unwrap();
        std::fs::write(dir.path().join("Notes/Note.md"), "").unwrap();
        std::fs::write(dir.path().join("Images/photo.jpg"), b"img").unwrap();

        let got = resolve_inline_media(
            &vault,
            "Notes/Note",
            &reference("photo.jpg", InlineMediaSyntax::MarkdownImage),
        );

        assert!(got.is_none());
    }

    #[test]
    fn obsidian_embed_finds_attachment_by_basename_in_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Библиотека/images/images")).unwrap();
        std::fs::write(dir.path().join("Библиотека/Азбука.md"), "").unwrap();
        let image = dir.path().join("Библиотека/images/images/01.jpg");
        std::fs::write(&image, b"img").unwrap();

        let got = resolve_inline_media(
            &vault,
            "Библиотека/Азбука",
            &reference("01.jpg", InlineMediaSyntax::ObsidianEmbed),
        );

        assert_eq!(got, Some(image));
    }

    #[test]
    fn collection_document_is_found_in_its_folder() {
        // Commands that open, rename or delete a collection used to assume the
        // vault root. A sorted vault keeps collections elsewhere, and the name
        // in `[[Каталоги]]` says nothing about where.
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Collections")).unwrap();
        let doc = dir.path().join("Collections/Каталоги.md");
        std::fs::write(&doc, "---\ntype: channel\n---\n").unwrap();

        assert_eq!(resolve_collection_document(&vault, "Каталоги"), Some(doc));
        assert_eq!(resolve_collection_document(&vault, "Нет такой"), None);
    }

    #[test]
    fn collection_document_in_a_flat_vault_is_still_found() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        let doc = dir.path().join("Каталоги.md");
        std::fs::write(&doc, "---\ntype: channel\n---\n").unwrap();

        assert_eq!(resolve_collection_document(&vault, "Каталоги"), Some(doc));
    }

    #[test]
    fn collection_candidates_accept_a_unique_folder_suffix() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Archive/A")).unwrap();
        let nested = dir.path().join("Archive/A/Design.md");
        std::fs::write(&nested, "---\ntype: channel\n---\n").unwrap();
        assert_eq!(
            collection_document_candidates(&vault, "A/Design").unwrap(),
            vec![nested.clone()]
        );

        std::fs::create_dir_all(dir.path().join("Other/A")).unwrap();
        std::fs::write(
            dir.path().join("Other/A/Design.md"),
            "---\ntype: channel\n---\n",
        )
        .unwrap();
        assert!(collection_document_candidates(&vault, "A/Design")
            .unwrap()
            .is_empty());

        std::fs::create_dir_all(dir.path().join("A")).unwrap();
        let exact = dir.path().join("A/Design.md");
        std::fs::write(&exact, "---\ntype: channel\n---\n").unwrap();
        assert_eq!(
            collection_document_candidates(&vault, "A/Design").unwrap(),
            vec![exact]
        );
    }

    #[test]
    fn indexed_media_finds_a_frontmatter_file_that_moved_to_another_folder() {
        // The layout this exists for: notes in Elements/, media in Media/, and
        // `file: "[[photo.jpg]]"` naming the file without a path. Resolving that
        // only against the note's folder finds nothing, and every element with a
        // frontmatter medium loses its preview.
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Elements")).unwrap();
        std::fs::create_dir_all(dir.path().join("Media")).unwrap();
        std::fs::write(dir.path().join("Elements/note.md"), "").unwrap();
        let image = dir.path().join("Media/photo.jpg");
        std::fs::write(&image, b"img").unwrap();

        assert_eq!(
            resolve_indexed_media(&vault, "Elements/note", "photo.jpg"),
            Some(image),
        );
    }

    #[test]
    fn indexed_media_keeps_preferring_an_explicit_path() {
        // A reference that states a path means that path; the basename search
        // is a fallback, not an override.
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Elements")).unwrap();
        std::fs::create_dir_all(dir.path().join("Media")).unwrap();
        std::fs::write(dir.path().join("Elements/note.md"), "").unwrap();
        let stated = dir.path().join("Media/photo.jpg");
        std::fs::write(&stated, b"img").unwrap();
        std::fs::write(dir.path().join("Elements/photo.jpg"), b"other").unwrap();

        assert_eq!(
            resolve_indexed_media(&vault, "Elements/note", "Media/photo.jpg"),
            Some(stated),
        );
    }

    #[test]
    fn indexed_media_still_reports_a_missing_file_as_missing() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Elements")).unwrap();
        std::fs::write(dir.path().join("Elements/note.md"), "").unwrap();

        assert_eq!(
            resolve_indexed_media(&vault, "Elements/note", "gone.jpg"),
            None
        );
    }

    #[test]
    fn indexed_exact_path_rejects_parent_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::write(dir.path().join("safe.jpg"), b"safe").unwrap();
        assert_eq!(
            exact_indexed_root_path(vault.root(), "safe.jpg"),
            Some(dir.path().join("safe.jpg"))
        );
        assert_eq!(exact_indexed_root_path(vault.root(), "../safe.jpg"), None);
    }

    #[test]
    fn obsidian_embed_with_path_uses_explicit_path() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Библиотека/images")).unwrap();
        std::fs::write(dir.path().join("Библиотека/Азбука.md"), "").unwrap();
        let image = dir.path().join("Библиотека/images/01.jpg");
        std::fs::write(&image, b"img").unwrap();

        let got = resolve_inline_media(
            &vault,
            "Библиотека/Азбука",
            &reference("images/01.jpg", InlineMediaSyntax::ObsidianEmbed),
        );

        assert_eq!(got, Some(image));
    }

    /// `![[../Media/one.svg]]` is a path from the note's folder, as Obsidian
    /// writes embeds with relative links; it never leaves the space.
    #[test]
    fn obsidian_embed_up_a_folder_resolves_from_the_note_folder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Nested")).unwrap();
        std::fs::create_dir_all(dir.path().join("Media")).unwrap();
        std::fs::write(dir.path().join("Nested/Unicode ñ 日本.md"), "").unwrap();
        let image = dir.path().join("Media/one.svg");
        std::fs::write(&image, b"<svg/>").unwrap();

        let mut resolver = MediaResolver::new(&vault);
        let embed = |source: &str| reference(source, InlineMediaSyntax::ObsidianEmbed);
        assert_eq!(
            resolver.resolve_inline_media("Nested/Unicode ñ 日本", &embed("../Media/one.svg")),
            Some(image)
        );
        assert_eq!(
            resolver.resolve_inline_media("Nested/Unicode ñ 日本", &embed("../../Media/one.svg")),
            None
        );
    }

    #[test]
    fn obsidian_embed_ignores_trash_and_service_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join(".trash")).unwrap();
        std::fs::write(dir.path().join("Note.md"), "").unwrap();
        std::fs::write(dir.path().join(".trash/01.jpg"), b"img").unwrap();

        let got = resolve_inline_media(
            &vault,
            "Note",
            &reference("01.jpg", InlineMediaSyntax::ObsidianEmbed),
        );

        assert!(got.is_none());
    }

    #[test]
    fn obsidian_embed_leaves_duplicate_basename_unresolved() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("A/media")).unwrap();
        std::fs::create_dir_all(dir.path().join("B")).unwrap();
        std::fs::write(dir.path().join("A/Note.md"), "").unwrap();
        let nearby = dir.path().join("A/media/photo.jpg");
        std::fs::write(&nearby, b"near").unwrap();
        std::fs::write(dir.path().join("B/photo.jpg"), b"far").unwrap();

        let got = resolve_inline_media(
            &vault,
            "A/Note",
            &reference("photo.jpg", InlineMediaSyntax::ObsidianEmbed),
        );

        assert_eq!(got, None);
    }

    #[test]
    fn a_resolver_walks_the_vault_once_for_all_its_lookups() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        for folder in ["Elements", "Media", "Collections"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        std::fs::write(dir.path().join("Elements/Note.md"), "").unwrap();
        let photo = dir.path().join("Media/photo.jpg");
        let clip = dir.path().join("Media/clip.png");
        let collection = dir.path().join("Collections/Каталоги.md");
        std::fs::write(&photo, b"img").unwrap();
        std::fs::write(&clip, b"img").unwrap();
        std::fs::write(&collection, "").unwrap();
        let mut resolver = MediaResolver::new(&vault);
        let before = link_index_builds();

        // An exact vault-root path needs no list of files at all.
        assert_eq!(
            resolver.resolve_indexed_media("Elements/Note", "Media/photo.jpg"),
            Some(photo.clone())
        );
        assert_eq!(link_index_builds() - before, 0);

        assert_eq!(
            resolver.resolve_frontmatter_media("Elements/Note", "photo.jpg"),
            Some(photo)
        );
        assert_eq!(
            resolver.resolve_inline_media(
                "Elements/Note",
                &reference("clip.png", InlineMediaSyntax::ObsidianEmbed)
            ),
            Some(clip.clone())
        );
        assert_eq!(
            resolver.resolve_inline_media_root_relative(
                "Elements/Note",
                &reference("../Media/clip.png", InlineMediaSyntax::MarkdownImage)
            ),
            Some("Media/clip.png".to_string())
        );
        assert_eq!(resolver.resolve_indexed_media("Elements/Note", "clip.png"), Some(clip));
        assert_eq!(resolver.resolve_collection_document("Каталоги"), Some(collection));
        assert_eq!(link_index_builds() - before, 1, "one walk serves every lookup");
    }

    /// A resolver over an index made of [`list_files`] answers every kind
    /// of lookup as a resolver that walked the vault itself, the ambiguous
    /// and the missing ones included, and never walks.
    #[test]
    fn a_resolver_over_a_ready_index_answers_as_one_that_walked() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        for file in [
            "Elements/Note.md",
            "Elements/Sub/Deep.md",
            "Collections/Каталоги.md",
            "Media/photo.jpg",
            "Media/twice.png",
            "Other/twice.png",
            "Elements/beside.png",
            "Media/Sub/nested clip.mp4",
            ".obsidian/hidden.png",
            "node_modules/vendored.png",
            ".top-hidden.png",
        ] {
            let path = dir.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"file").unwrap();
        }
        let listed = list_files(dir.path());
        assert!(!listed.iter().any(|file| file.contains("hidden.png") && file.starts_with(".obsidian")));
        assert!(!listed.iter().any(|file| file.starts_with("node_modules")));
        let before = link_index_builds();
        let mut ready =
            MediaResolver::with_link_index(&vault, Arc::new(LinkIndex::new(listed)));
        let mut walked = MediaResolver::new(&vault);

        for slug in ["Elements/Note", "Elements/Sub/Deep"] {
            for name in [
                "photo.jpg",
                "twice.png",
                "Media/twice.png",
                "beside.png",
                "./beside.png",
                "../Media/photo.jpg",
                "nested clip.mp4",
                "Sub/nested clip.mp4",
                "hidden.png",
                "vendored.png",
                ".top-hidden.png",
                "missing.png",
                "Каталоги",
            ] {
                for syntax in [InlineMediaSyntax::ObsidianEmbed, InlineMediaSyntax::MarkdownImage] {
                    let inline = reference(name, syntax);
                    assert_eq!(
                        ready.resolve_inline_media(slug, &inline),
                        walked.resolve_inline_media(slug, &inline),
                        "{slug}: {name} as {syntax:?}"
                    );
                }
                assert_eq!(
                    ready.resolve_frontmatter_media(slug, name),
                    walked.resolve_frontmatter_media(slug, name),
                    "{slug}: {name} in the properties"
                );
                assert_eq!(
                    ready.resolve_indexed_media(slug, name),
                    walked.resolve_indexed_media(slug, name),
                    "{slug}: {name} from the index"
                );
                assert_eq!(
                    ready.resolve_note_target(slug, name),
                    walked.resolve_note_target(slug, name),
                    "{slug}: {name} as a note"
                );
                assert_eq!(
                    ready.resolve_collection_document(name),
                    walked.resolve_collection_document(name),
                    "{name} as a collection"
                );
                assert_eq!(
                    ready.unique_basename(name).ok(),
                    walked.unique_basename(name).ok(),
                    "{name} as a unique name"
                );
            }
        }
        assert_eq!(
            ready.resolve_frontmatter_media("Elements/Note", "photo.jpg"),
            Some(dir.path().join("Media/photo.jpg"))
        );
        assert_eq!(ready.resolve_frontmatter_media("Elements/Note", "twice.png"), None);
        assert_eq!(link_index_builds() - before, 1, "only the resolver without an index walked");
    }

    #[test]
    fn cached_resolver_finds_attachment_by_basename() {
        let dir = tempfile::tempdir().unwrap();
        let vault = VaultLayout::new(dir.path().to_path_buf());
        std::fs::create_dir_all(dir.path().join("Журнал")).unwrap();
        std::fs::create_dir_all(dir.path().join("Медиафайлы")).unwrap();
        std::fs::write(dir.path().join("Журнал/04.12.2025.md"), "").unwrap();
        let image = dir
            .path()
            .join("Медиафайлы/telegram-cloud-photo-size-2-5298783204590424341-x.jpg");
        std::fs::write(&image, b"img").unwrap();

        let mut resolver = MediaResolver::new(&vault);
        let got = resolver.resolve_inline_media(
            "Журнал/04.12.2025",
            &reference(
                "telegram-cloud-photo-size-2-5298783204590424341-x.jpg",
                InlineMediaSyntax::ObsidianEmbed,
            ),
        );

        assert_eq!(got, Some(image));
    }
}
