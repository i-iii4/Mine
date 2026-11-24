// UniFFI bindings for Local Arena core.
//
// Exposes domain and storage functionality to Swift/iOS via FFI.
// Types are mapped to UniFFI-compatible wrappers (Record, Object, Error).

uniffi::setup_scaffolding!();

use mine_core::domain::article_audio::prepare_article_speech;
use mine_core::domain::block::{parse_markdown_document, written_saved_at, BlockType, DateTime};
use mine_core::domain::collection::{list_collections, CollectionPage};
use mine_core::domain::collection_order::{self, OrderFile};
use mine_core::domain::markdown_link::inline_link_at;
use mine_lib::domain::vault::VaultLayout;
use mine_lib::storage::{block_queries, db, index};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

// ─── Types ──────────────────────────────────────────────────────────────────

/// Lightweight block for grid/list views (mirrors LightBlock from index.rs).
#[derive(uniffi::Record)]
pub struct FfiLightBlock {
    pub id: i64,
    pub slug: String,
    pub block_type: String,
    pub title: Option<String>,
    pub url: Option<String>,
    pub media_file: Option<String>,
    pub thumbnail: Option<String>,
    pub author: Option<String>,
    pub body: String,
    pub saved_at: String,
    pub first_image: Option<String>,
    pub media_urls: Option<String>,
    pub tags: Vec<String>,
}

#[derive(uniffi::Record)]
pub struct FfiPreparedArticleSpeech {
    pub speakable_text: String,
    pub text_hash: String,
    pub language_tag: Option<String>,
}

/// One collection of the space for the channel list: its name (the
/// reference cards link it by) and how many cards are in it.
#[derive(Debug, PartialEq, Eq, uniffi::Record)]
pub struct FfiCollectionCount {
    pub tag: String,
    pub block_count: u64,
}

/// Error type exposed to Swift.
#[derive(Debug, uniffi::Error, thiserror::Error)]
pub enum ArenaError {
    #[error("Database error: {msg}")]
    Database { msg: String },
    #[error("Parse error: {msg}")]
    Parse { msg: String },
    #[error("IO error: {msg}")]
    Io { msg: String },
    #[error("Article audio error: {msg}")]
    ArticleAudio { msg: String },
}

// ─── Vault handle ───────────────────────────────────────────────────────────

/// Main entry point for iOS app. Wraps a SQLite connection to the vault index.
/// UniFFI Object = passed by reference (Arc), safe across threads via Mutex.
#[derive(uniffi::Object)]
pub struct ArenaVault {
    session: Mutex<(VaultLayout, rusqlite::Connection)>,
    vault_path: String,
}

#[uniffi::export]
impl ArenaVault {
    /// Open (or create) a vault at the given path.
    #[uniffi::constructor]
    fn open(vault_path: String) -> Result<Self, ArenaError> {
        let (vault, conn, _) = db::open_vault_index(VaultLayout::new(PathBuf::from(&vault_path)))
            .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        std::fs::create_dir_all(vault.mine_dir())
            .map_err(|e| ArenaError::Io { msg: e.to_string() })?;
        if !vault.vault_id_path().exists() && vault.legacy_vault_id_path().exists() {
            std::fs::copy(vault.legacy_vault_id_path(), vault.vault_id_path())
                .map_err(|e| ArenaError::Io { msg: e.to_string() })?;
        }
        Ok(Self {
            session: Mutex::new((vault, conn)),
            vault_path,
        })
    }

    /// List all blocks (lightweight, for grid views).
    fn list_blocks(&self) -> Result<Vec<FfiLightBlock>, ArenaError> {
        let mut session = self
            .session
            .lock()
            .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        let (recovered, blocks) =
            db::read_vault_projection_from(&session.1, &session.0, index::list_blocks)
                .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        if recovered.index_db_path() != session.0.index_db_path() {
            let conn = db::open_or_create(&recovered.index_db_path())
                .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
            *session = (recovered, conn);
        }
        Ok(blocks.into_iter().map(light_block_to_ffi).collect())
    }

    /// Scan all .md files in vault and index them in SQLite.
    /// Must be called after open() to populate the database.
    fn scan_vault(&self) -> Result<u32, ArenaError> {
        let mut session = self
            .session
            .lock()
            .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        let report = match mine_lib::storage::reconcile::reconcile_vault(&session.1, &session.0) {
            Ok(report) => report,
            Err(error) => {
                let error = error.into();
                if !db::is_index_corruption(&error) {
                    return Err(ArenaError::Database {
                        msg: error.to_string(),
                    });
                }
                let recovered = db::recover_vault_index_after_error(session.0.clone(), &error)
                    .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
                let conn = db::open_or_create(&recovered.index_db_path())
                    .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
                let report = mine_lib::storage::reconcile::reconcile_vault(&conn, &recovered)
                    .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
                *session = (recovered, conn);
                report
            }
        };
        u32::try_from(report.inventory_markdown)
            .map_err(|e| ArenaError::Database { msg: e.to_string() })
    }

    /// The collections of the space for the channel list: the collection
    /// pages (notes with `type: channel`) in the order of collections, each
    /// with how many cards are in it, by the core's one rule
    /// ([`list_collections`], SPEC_COLLECTION_ORDER.md, КП4, КП16).
    ///
    /// `read_order_file` is false while `.mine/collection-order.json` is in
    /// iCloud without its content on this device: the Swift side asks iCloud
    /// for it and until it arrives the list is the order without the file
    /// (КП3). The file is only read, never written (КП15).
    fn list_collections(
        &self,
        read_order_file: bool,
    ) -> Result<Vec<FfiCollectionCount>, ArenaError> {
        let mut session = self
            .session
            .lock()
            .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        let (recovered, (page_slugs, memberships)) =
            db::read_vault_projection_from(&session.1, &session.0, |conn| {
                Ok((
                    index::channel_page_slugs(conn)?,
                    block_queries::list_block_collections(conn)?,
                ))
            })
            .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
        if recovered.index_db_path() != session.0.index_db_path() {
            let conn = db::open_or_create(&recovered.index_db_path())
                .map_err(|e| ArenaError::Database { msg: e.to_string() })?;
            *session = (recovered, conn);
        }
        let vault = &session.0;
        let pages = collection_pages(vault, page_slugs.into_values())?;
        let order = if read_order_file {
            read_order_file_of(vault)?
        } else {
            None
        };
        Ok(
            list_collections(&pages, &card_memberships(memberships), order.as_ref())
                .into_iter()
                .map(|collection| FfiCollectionCount {
                    tag: collection.tag,
                    block_count: collection.block_count as u64,
                })
                .collect(),
        )
    }

    /// Get the vault path.
    fn vault_path(&self) -> String {
        self.vault_path.clone()
    }

    fn prepare_article_speech(&self, slug: String) -> Result<FfiPreparedArticleSpeech, ArenaError> {
        let vault = mine_lib::domain::vault::VaultLayout::new(PathBuf::from(&self.vault_path));
        let block = mine_lib::storage::article_audio::load_block_for_audio(&vault, &slug)
            .map_err(|e| ArenaError::Io { msg: e.to_string() })?;
        let prepared = prepare_article_speech(&block)
            .map_err(|e| ArenaError::ArticleAudio { msg: e.to_string() })?;

        Ok(FfiPreparedArticleSpeech {
            speakable_text: prepared.speakable_text,
            text_hash: prepared.text_hash,
            language_tag: prepared.language_tag,
        })
    }
}

// ─── Standalone functions ───────────────────────────────────────────────────

/// Parse a .md file content into a block. Useful for testing and direct file reads.
#[uniffi::export]
fn parse_block_file(slug: String, content: String) -> Result<FfiLightBlock, ArenaError> {
    let parsed = parse_markdown_document(&slug, &content, epoch())
        .map_err(|e| ArenaError::Parse { msg: e.to_string() })?;
    let block = parsed.block;
    Ok(FfiLightBlock {
        id: 0,
        slug: block.slug,
        block_type: block.frontmatter.block_type.as_str().to_string(),
        title: block.frontmatter.title,
        url: block.frontmatter.url,
        media_file: block.frontmatter.file,
        thumbnail: block.frontmatter.thumbnail,
        author: block.frontmatter.author,
        body: block.body,
        saved_at: block.frontmatter.saved_at.as_str().to_string(),
        first_image: None,
        media_urls: None,
        tags: block.frontmatter.tags,
    })
}

// ─── Internal helpers ───────────────────────────────────────────────────────

/// The collection pages the index names, with the facts the order of
/// collections reads from each page as written: `position` and `saved_at`
/// (SPEC_COLLECTION_ORDER.md, КП4). The facts come from the file, not the
/// index, whose rows hold a substituted time. A collection exists only as
/// its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1): a row whose page is
/// gone or no longer `type: channel` is not listed.
fn collection_pages(
    vault: &VaultLayout,
    slugs: impl IntoIterator<Item = String>,
) -> Result<Vec<CollectionPage>, ArenaError> {
    let mut pages = Vec::new();
    for slug in slugs {
        if mine_core::domain::vault::validate_slug(&slug).is_err() {
            continue;
        }
        let path = vault.block_path(&slug);
        let content = match std::fs::read_to_string(&path) {
            Ok(content) => content,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                return Err(ArenaError::Io {
                    msg: format!("read collection page {}: {error}", path.display()),
                })
            }
        };
        let Ok(parsed) = parse_markdown_document(&slug, &content, epoch()) else {
            continue;
        };
        if parsed.block.frontmatter.block_type != BlockType::Channel {
            continue;
        }
        pages.push(CollectionPage {
            position: parsed.block.frontmatter.position,
            saved_at: written_saved_at(&content).map(|time| time.as_str().to_string()),
            slug,
        });
    }
    Ok(pages)
}

/// Each card's collections, grouped from the index's `(card, collection)`
/// pairs, the input [`list_collections`] counts.
fn card_memberships(pairs: Vec<(i64, String)>) -> Vec<Vec<String>> {
    let mut by_card: BTreeMap<i64, Vec<String>> = BTreeMap::new();
    for (card, collection) in pairs {
        by_card.entry(card).or_default().push(collection);
    }
    by_card.into_values().collect()
}

/// The space's order file, `None` without it or when it is unusable: the
/// reader then follows the order without the file (SPEC_COLLECTION_ORDER.md,
/// КП3, КП14).
fn read_order_file_of(vault: &VaultLayout) -> Result<Option<OrderFile>, ArenaError> {
    let path = vault.mine_dir().join(collection_order::ORDER_FILE_NAME);
    match std::fs::read(&path) {
        Ok(bytes) => Ok(collection_order::parse(&bytes).ok()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ArenaError::Io {
            msg: format!("read {}: {error}", path.display()),
        }),
    }
}

/// The time a parse substitutes for a missing `saved_at`; the order reads
/// the written one instead ([`written_saved_at`]).
fn epoch() -> DateTime {
    // infallible: parsing a hardcoded valid ISO-8601 literal.
    DateTime::new(EPOCH).unwrap()
}

const EPOCH: &str = "1970-01-01T00:00:00Z";

fn light_block_to_ffi(b: index::IndexedBlock) -> FfiLightBlock {
    let media_urls = extract_markdown_media_urls(&b.body);
    FfiLightBlock {
        id: b.id,
        slug: b.slug,
        block_type: b.block_type.as_str().to_string(),
        title: b.title,
        url: b.url,
        media_file: b.media_file,
        thumbnail: b.thumbnail,
        author: b.author,
        body: b.body,
        saved_at: b.saved_at,
        first_image: None,
        media_urls: if media_urls.is_empty() {
            None
        } else {
            serde_json::to_string(&media_urls).ok()
        },
        tags: b.tags,
    }
}

/// The local destinations of the body's Markdown images, as written, read by
/// the one Markdown link reader Mine shares: a title, angle brackets and
/// parentheses in a file name are told apart (`SPEC_AUDIT_FIXES.md`, В1.1).
fn extract_markdown_media_urls(body: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut index = 0usize;

    while let Some(image_start) = body[index..].find("![") {
        let absolute_start = index + image_start;
        let Some(link) = inline_link_at(body, absolute_start) else {
            index = absolute_start + 2;
            continue;
        };
        let candidate = body[link.destination].trim();
        if !candidate.starts_with("http://") && !candidate.starts_with("https://") {
            urls.push(candidate.to_string());
        }
        index = link.end;
    }

    urls
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_parser_preserves_foreign_markdown_without_synthetic_metadata() {
        let body = "# Existing heading\n\nUser-authored content.\n";
        let parsed = parse_block_file("Notes/Заметка".into(), body.into())
            .expect("ordinary Markdown is supported by the shared parser");
        assert_eq!(parsed.slug, "Notes/Заметка");
        assert_eq!(parsed.body, body);
        assert_eq!(parsed.title, None);
        assert_eq!(parsed.saved_at, "1970-01-01T00:00:00Z");
    }

    /// A space on disk, indexed the way the iOS app does: open, then scan.
    fn indexed_space(files: &[(&str, &str)]) -> (tempfile::TempDir, ArenaVault) {
        let space = tempfile::tempdir().expect("temporary folder");
        for (path, content) in files {
            let path = space.path().join(path);
            std::fs::create_dir_all(path.parent().expect("a file has a folder")).expect("folder");
            std::fs::write(path, content).expect("write");
        }
        let vault = ArenaVault::open(space.path().to_string_lossy().into_owned()).expect("open");
        vault.scan_vault().expect("scan");
        (space, vault)
    }

    fn tags(collections: Vec<FfiCollectionCount>) -> Vec<String> {
        collections
            .into_iter()
            .map(|collection| collection.tag)
            .collect()
    }

    const PAGES: [(&str, &str); 4] = [
        (
            "Collections/Art.md",
            "---\ntype: channel\nposition: 0\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
        ),
        // Renamed outside Mine from "Travel".
        (
            "Collections/Trips.md",
            "---\ntype: channel\nposition: 1\nsaved_at: 2026-02-02T00:00:00Z\n---\n",
        ),
        (
            "Collections/New.md",
            "---\ntype: channel\nsaved_at: 2026-11-24T00:00:00Z\n---\n",
        ),
        (
            "Cards/Trip.md",
            "---\nMine Collections:\n  - \"[[Trips]]\"\n  - \"[[Pageless]]\"\nsaved_at: 2026-03-03T00:00:00Z\n---\nText\n",
        ),
    ];

    const ORDER: &str = "{\"version\":1,\"collections\":[\
        {\"name\":\"Travel\",\"saved_at\":\"2026-02-02T00:00:00Z\",\"placed_at\":null},\
        {\"name\":\"Art\",\"saved_at\":\"2026-01-01T00:00:00Z\",\"placed_at\":null}]}\n";

    /// SPEC_COLLECTION_ORDER.md, КП-Т24: with the order file the list follows
    /// it (a page unknown to it first, a page renamed outside Mine on its
    /// entry's place by `saved_at`), with counts; the file is not written.
    #[test]
    fn list_collections_follows_the_order_file() {
        let mut files = PAGES.to_vec();
        files.push((".mine/collection-order.json", ORDER));
        let (space, vault) = indexed_space(&files);

        let listed = vault.list_collections(true).expect("list");
        assert_eq!(
            listed,
            vec![
                FfiCollectionCount {
                    tag: "New".into(),
                    block_count: 0
                },
                FfiCollectionCount {
                    tag: "Trips".into(),
                    block_count: 1
                },
                FfiCollectionCount {
                    tag: "Art".into(),
                    block_count: 0
                },
            ]
        );
        let order_path = space.path().join(".mine/collection-order.json");
        assert_eq!(
            std::fs::read_to_string(order_path).expect("order file"),
            ORDER
        );
    }

    /// КП-Т24: without the file, with an unusable one, or while its content
    /// is in iCloud (`read_order_file` false) the list is the order without
    /// the file: pages by `position`, a page without one above (КП4, step 5).
    #[test]
    fn list_collections_without_the_order_file_follows_the_pages() {
        let (space, vault) = indexed_space(&PAGES);
        let without_file = ["New", "Art", "Trips"];
        assert_eq!(
            tags(vault.list_collections(true).expect("list")),
            without_file
        );

        let order_path = space.path().join(".mine/collection-order.json");
        std::fs::write(&order_path, ORDER).expect("write order");
        assert_eq!(
            tags(vault.list_collections(false).expect("list")),
            without_file
        );

        std::fs::write(&order_path, "not json").expect("write order");
        assert_eq!(
            tags(vault.list_collections(true).expect("list")),
            without_file
        );
    }

    /// К1: a collection is its page; a page removed since the index saw it is
    /// not listed.
    #[test]
    fn list_collections_skips_a_page_gone_from_disk() {
        let (space, vault) = indexed_space(&PAGES);
        std::fs::remove_file(space.path().join("Collections/Art.md")).expect("remove");
        assert_eq!(
            tags(vault.list_collections(true).expect("list")),
            ["New", "Trips"]
        );
    }

    #[test]
    fn ffi_parser_uses_shared_attachment_and_collection_rules() {
        let parsed = parse_block_file(
            "Cards/Photo".into(),
            "---\nfile: \"[[Photo.jpg]]\"\nMine Collections:\n  - \"[[Чтение]]\"\nsaved_at: 2026-08-31T12:00:00Z\n---\n".into(),
        )
        .expect("canonical Mine Markdown is accepted");
        assert_eq!(parsed.media_file.as_deref(), Some("Photo.jpg"));
        assert_eq!(parsed.tags, ["Чтение"]);
        assert_eq!(parsed.title, None);
    }
}
