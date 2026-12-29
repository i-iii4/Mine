//! The `mine` command-line interface — AI and human access to the vault.
//!
//! Reads open the index read-only, without watchers or reconciliation. Mutations
//! keep the known-space guard and delegate to shared capture or native source
//! transactions; field/body patches retain their surgical backup semantics.
//!
//! Lives in the library so the commands are testable against a fixture vault;
//! the `mine-cli` binary is a thin `main` around [`run`].

use std::path::PathBuf;

use serde_json::json;

use crate::cli_mutations::{self, MutationError};
#[cfg(test)]
use crate::domain::element::DateTime;
use crate::domain::vault::VaultLayout;
use crate::storage::{element_queries, db, media_refs, search_engine};

/// Exit codes per SPEC_AI_ACCESS: 0 success, 2 bad arguments, 3 space
/// unavailable, 4 not found, 5 the browser or its page (SPEC_AGENT_CLIP.md).
pub const EXIT_OK: i32 = 0;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_SPACE: i32 = 3;
pub const EXIT_NOT_FOUND: i32 = 4;
pub const EXIT_BROWSER: i32 = 5;

pub(crate) const CONTRACT_VERSION: u32 = 2;

/// Where the app keeps its config and derived stores. Overridable so tests
/// run against a fixture directory instead of the user's real one.
pub struct CliEnv {
    pub app_data_dir: PathBuf,
    /// The space an MCP process acts on when a call names none: the app's
    /// current space at the first such call, kept for the life of the
    /// process (SPEC_TABS.md, В75).
    pub pinned_space: std::sync::OnceLock<Option<String>>,
}

impl CliEnv {
    pub fn from_system() -> Option<Self> {
        let home = std::env::var_os("HOME")?;
        Some(Self::in_dir(
            PathBuf::from(home).join("Library/Application Support/com.mine.app"),
        ))
    }

    /// An environment reading the app's data in `app_data_dir`.
    pub fn in_dir(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            pinned_space: std::sync::OnceLock::new(),
        }
    }

    /// A line saying this program is another build than the Mine app, when it
    /// is (SPEC_DEEP_AUDIT.md, Е2.22): an old CLI keeps working after the app
    /// changed and gives answers the app would not.
    pub fn build_warning(&self) -> Option<String> {
        let app = crate::runtime_protocol::recorded_app_build(&self.app_data_dir);
        crate::runtime_protocol::build_mismatch_warning(
            &crate::runtime_protocol::BuildIdentity::this_build(),
            app.as_ref(),
        )
    }

    /// The space a call that names none acts on, pinned at first use.
    pub fn default_space(&self) -> Option<String> {
        self.pinned_space
            .get_or_init(|| {
                load_space_config(self)
                    .active
                    .map(|path| path.to_string_lossy().into_owned())
            })
            .clone()
    }
}

struct SpaceConfig {
    active: Option<PathBuf>,
    known: Vec<PathBuf>,
    /// The identity the app recorded for each space it opened, by path.
    identities: Vec<(String, String)>,
}

fn load_space_config(env: &CliEnv) -> SpaceConfig {
    // Read through the settings' one owner (SPEC_VAULT_LIFECYCLE.md, П28);
    // unreadable settings list no space rather than a guessed one.
    let settings = crate::app_config::AppConfig::in_dir(&env.app_data_dir)
        .read()
        .unwrap_or_default();
    let active = crate::space_registry::current_path(&settings).map(PathBuf::from);
    let records = crate::space_registry::records(&settings);
    let identities = records
        .iter()
        .filter_map(|record| Some((record.path.clone(), record.vault_id.clone()?)))
        .collect();
    let mut known: Vec<PathBuf> = records
        .into_iter()
        .map(|record| PathBuf::from(record.path))
        .collect();
    if let Some(ref active) = active {
        if !known.contains(active) {
            known.insert(0, active.clone());
        }
    }
    SpaceConfig {
        active,
        known,
        identities,
    }
}

/// The identity of the space at `root`, never waited for
/// (SPEC_CLOUD_STORAGE.md, Х12): while the contents of `.mine/vault-id` are
/// in iCloud, the identity the app recorded when it opened the space at this
/// folder answers, as the registry takes a folder whose identity is in
/// iCloud for the space recorded there (`space_registry::is_available`).
fn space_identity_of(config: &SpaceConfig, root: &std::path::Path) -> Result<String, CliError> {
    use crate::space_registry::{read_identity_file, CloudRead, IdentityUnreadable};
    let not_initialized = || {
        CliError::space(format!(
            "{} has no .mine/vault-id — not an initialized space",
            root.display()
        ))
    };
    match read_identity_file(&root.join(".mine/vault-id"), CloudRead::NoWait) {
        Ok(Some(id)) => Ok(id),
        Ok(None) | Err(IdentityUnreadable::Unreadable { .. }) => Err(not_initialized()),
        Err(IdentityUnreadable::InCloud { path }) => {
            let root_text = root.to_string_lossy();
            config
                .identities
                .iter()
                .find(|(path, _)| crate::space_registry::same_path(path, &root_text))
                .map(|(_, id)| id.clone())
                .ok_or_else(|| {
                    crate::storage::icloud_downloads::request_downloads([path.as_path()]);
                    CliError::space(format!(
                        "the identity of {} is still in iCloud and Mine has not opened this space on this Mac; \
                         Mine asked iCloud for it, try again once it arrives",
                        root.display()
                    ))
                })
        }
    }
}

/// A space the CLI may read: the app's active vault or one of the known ones.
/// Anything else is refused — the CLI must not wander the file system.
pub(crate) fn resolve_space(
    env: &CliEnv,
    requested: Option<&str>,
) -> Result<VaultLayout, CliError> {
    resolve_space_held(env, requested, false).map(|(_, vault)| vault)
}

/// [`resolve_space`] for a command that writes an element: the lock of the
/// folder of elements is held from before the layout is read to the end of
/// the command, so a move of the folder in the app waits for the write and
/// the write never aims at a folder that moved (SPEC_ELEMENT_NAMING.md,
/// ЭН7.5).
fn resolve_space_for_write(
    env: &CliEnv,
    requested: Option<&str>,
) -> Result<(crate::storage::element_folder::ElementFolderHold, VaultLayout), CliError> {
    let (hold, vault) = resolve_space_held(env, requested, true)?;
    let hold = hold.ok_or_else(|| CliError::internal("the lock of the folder of elements was not taken".into()))?;
    Ok((hold, vault))
}

fn resolve_space_held(
    env: &CliEnv,
    requested: Option<&str>,
    writes: bool,
) -> Result<(Option<crate::storage::element_folder::ElementFolderHold>, VaultLayout), CliError> {
    let config = load_space_config(env);
    let root = match requested {
        Some(path) => {
            let requested_path = PathBuf::from(path);
            if !config.known.contains(&requested_path) {
                return Err(CliError::space(format!(
                    "{path} is not a known space; `mine spaces` lists them"
                )));
            }
            requested_path
        }
        None => config.active.clone().ok_or_else(|| {
            CliError::space("no active space in the app config; pass --space".to_string())
        })?,
    };
    let vault_id = space_identity_of(&config, &root)?;
    let derived = env.app_data_dir.join("vaults").join(vault_id);
    let vault = VaultLayout::with_derived_root(root, derived);
    let hold = writes
        .then(|| crate::storage::element_folder::hold_shared(&vault))
        .transpose()
        .map_err(|error| CliError::internal(format!("{error:#}")))?;
    // What writes no new file needs no layout: one in iCloud this Mac has
    // no copy of leaves the default, and every command that creates a file
    // reads it again strictly (`for_new_files`), so a new file never lands
    // in the root by default (SPEC_VAULT_LIFECYCLE.md, П2;
    // SPEC_CLOUD_STORAGE.md, Х12).
    let layout = match crate::storage::files::load_vault_write_layout(&vault) {
        Ok(layout) => layout,
        Err(error) if crate::storage::files::is_layout_in_cloud(&error) => {
            crate::domain::vault::VaultWriteLayout::flat()
        }
        Err(error) => return Err(CliError::space(format!("invalid write layout: {error:#}"))),
    };
    let vault = vault.with_write_layout(layout);
    // The index generation Mine selected, looked up without creating,
    // migrating or recovering anything: the index belongs to the app
    // (SPEC_AI_ACCESS.md, «Read-only гарантия»; SPEC_DEEP_AUDIT.md, Е2.21).
    // A space without one keeps the layout's own path, and opening it says
    // the space needs Mine first.
    match db::existing_selected_index(&vault) {
        Ok(Some(selected)) => Ok((hold, selected)),
        Ok(None) => Ok((hold, vault)),
        Err(error) => Err(CliError::space(format!("index of {}: {error:#}", vault.root().display()))),
    }
}

/// The slug of an element as it is now: a slug kept from before the folder
/// of elements moved names the element in its new place
/// (SPEC_ELEMENT_NAMING.md, ЭН5.4).
fn element_slug(vault: &VaultLayout, slug: &str) -> String {
    cli_mutations::element_slug_now(vault, slug)
}

/// The space with the layout new files go by, read again strictly: a layout
/// in iCloud this Mac has no copy of refuses the new file with the reason,
/// never waiting for it (SPEC_VAULT_LIFECYCLE.md, П2; SPEC_CLOUD_STORAGE.md,
/// Х12).
fn for_new_files(vault: &VaultLayout) -> Result<VaultLayout, CliError> {
    crate::storage::files::layout_for_new_files(vault)
        .map_err(|error| CliError::space(format!("{error:#}")))
}

/// What a read says when the space has no index it can read.
fn index_not_built(vault: &VaultLayout) -> CliError {
    CliError::space(format!(
        "the index of {} is not built yet; open the space in Mine to build it",
        vault.root().display()
    ))
}

pub(crate) struct CliError {
    pub(crate) code: i32,
    pub(crate) message: String,
}

impl CliError {
    pub(crate) fn usage(message: String) -> Self {
        Self {
            code: EXIT_USAGE,
            message,
        }
    }
    fn space(message: String) -> Self {
        Self {
            code: EXIT_SPACE,
            message,
        }
    }
    pub(crate) fn browser(message: String) -> Self {
        Self {
            code: EXIT_BROWSER,
            message,
        }
    }
    fn not_found(message: String) -> Self {
        Self {
            code: EXIT_NOT_FOUND,
            message,
        }
    }
    pub(crate) fn internal(message: String) -> Self {
        // Internal errors are space-class: the caller can do nothing finer.
        Self {
            code: EXIT_SPACE,
            message,
        }
    }
}

/// Parsed common flags; whatever remains is positional.
struct Flags {
    space: Option<String>,
    limit: usize,
    offset: usize,
    collection: Option<String>,
    json: bool,
    dry_run: bool,
    allow_media_changes: bool,
    from_file: Option<String>,
    title: Option<String>,
    url: Option<String>,
    file: Option<String>,
    delete_unused_media: bool,
    positional: Vec<String>,
}

fn parse_flags(args: &[String]) -> Result<Flags, CliError> {
    let mut flags = Flags {
        space: None,
        limit: 20,
        offset: 0,
        collection: None,
        json: false,
        dry_run: false,
        allow_media_changes: false,
        from_file: None,
        title: None,
        url: None,
        file: None,
        delete_unused_media: false,
        positional: Vec::new(),
    };
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        let mut take_value = |name: &str| -> Result<String, CliError> {
            i += 1;
            args.get(i)
                .cloned()
                .ok_or_else(|| CliError::usage(format!("{name} needs a value")))
        };
        match arg.as_str() {
            "--space" => flags.space = Some(take_value("--space")?),
            "--limit" => {
                flags.limit = take_value("--limit")?
                    .parse()
                    .map_err(|_| CliError::usage("--limit needs a number".into()))?;
            }
            "--offset" => {
                flags.offset = take_value("--offset")?
                    .parse()
                    .map_err(|_| CliError::usage("--offset needs a number".into()))?;
            }
            "--collection" => flags.collection = Some(take_value("--collection")?),
            "--json" => flags.json = true,
            "--dry-run" => flags.dry_run = true,
            "--allow-media-changes" => flags.allow_media_changes = true,
            "--from" => flags.from_file = Some(take_value("--from")?),
            "--title" => flags.title = Some(take_value("--title")?),
            "--url" => flags.url = Some(take_value("--url")?),
            "--file" => flags.file = Some(take_value("--file")?),
            "--delete-unused-media" => flags.delete_unused_media = true,
            other if other.starts_with("--") => {
                return Err(CliError::usage(format!("unknown flag {other}")));
            }
            _ => flags.positional.push(arg.clone()),
        }
        i += 1;
    }
    Ok(flags)
}

pub struct CliOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Run one CLI invocation. Pure with respect to the process: no exit, no
/// global state — the binary prints and exits with what this returns.
pub fn run(env: &CliEnv, args: &[String]) -> CliOutput {
    let mut output = match run_inner(env, args) {
        Ok(stdout) => CliOutput {
            code: EXIT_OK,
            stdout,
            stderr: String::new(),
        },
        Err(e) => CliOutput {
            code: e.code,
            stdout: String::new(),
            stderr: format!("{}\n", e.message),
        },
    };
    // Stderr, so the JSON on stdout stays whole.
    if let Some(warning) = env.build_warning() {
        output.stderr = format!("{warning}\n{}", output.stderr);
    }
    output
}

/// `mine --version`: the build of this program, and of the app when it
/// recorded one (Е2.22).
fn version_text(env: &CliEnv) -> String {
    let own = crate::runtime_protocol::BuildIdentity::this_build();
    let mut text = format!("mine {} build {} commit {}\n", own.version, own.build_id, own.commit);
    if let Some(app) = crate::runtime_protocol::recorded_app_build(&env.app_data_dir) {
        text.push_str(&format!("Mine app {} build {} commit {}\n", app.version, app.build_id, app.commit));
    }
    text
}

const USAGE: &str = "mine — read access to Mine spaces\n\n\
  mine spaces [--json]\n\
  mine search <query> [--space P] [--limit N] [--json]\n\
  mine collections [--space P] [--json]\n\
  mine elements --collection C [--space P] [--limit N] [--offset K] [--json]\n\
  mine element <slug> [--space P] [--json]\n\
  mine element body <slug>\n\
  mine element set <slug> <field> <value> [--dry-run]   (title|description|url|author|source)\n\
  mine element unset <slug> <field> [--dry-run]\n\
  mine element set-body <slug> [--from FILE] [--allow-media-changes] [--dry-run]\n\
  mine connect <slug> <collection> [--dry-run]\n\
  mine disconnect <slug> <collection> [--dry-run]\n\
  mine restore <slug>\n\
  mine element create [--title T] [--url U] [--collection C] [--file PATH] [--from BODYFILE]\n\
  mine element rename <slug> <new-name>\n\
  mine element delete <slug> [--delete-unused-media] [--dry-run]\n\
  mine merge <slug> <slug> [...]\n\
  mine clip [<url>] [--type content|screenshot|link] [--dry-run] [--area X,Y,W,H] [--select TEXT]\n\
    [--image URL] [--space P] [--collection C]... [--browser NAME|NUMBER] [--json]\n\
  mine collection create <name>\n\
  mine collection rename <old> <new>\n\
  mine collection delete <name>\n\
  mine mcp\n\
  mine --version\n";

fn run_inner(env: &CliEnv, args: &[String]) -> Result<String, CliError> {
    let Some((command, rest)) = args.split_first() else {
        return Err(CliError::usage(USAGE.to_string()));
    };
    if command == "--version" {
        return Ok(version_text(env));
    }
    if command == "clip" {
        return crate::cli_clip::cmd_clip(env, rest);
    }
    let flags = parse_flags(rest)?;
    match command.as_str() {
        "spaces" => cmd_spaces(env, &flags),
        "search" => cmd_search(env, &flags),
        "collections" => cmd_collections(env, &flags),
        "elements" => cmd_elements(env, &flags),
        "element" => match flags.positional.first().map(String::as_str) {
            Some("body") => cmd_element_body(env, &flags),
            Some("set") => cmd_element_set(env, &flags, true),
            Some("unset") => cmd_element_set(env, &flags, false),
            Some("set-body") => cmd_element_set_body(env, &flags),
            Some("create") => cmd_element_create(env, &flags),
            Some("rename") => cmd_element_rename(env, &flags),
            Some("delete") => cmd_element_delete(env, &flags),
            _ => cmd_element(env, &flags),
        },
        "merge" => cmd_merge(env, &flags),
        "collection" => match flags.positional.first().map(String::as_str) {
            Some("create") => cmd_collection_create(env, &flags),
            Some("rename") => cmd_collection_rename(env, &flags),
            Some("delete") => cmd_collection_delete(env, &flags),
            _ => Err(CliError::usage(
                "collection needs a subcommand: create, rename, delete".into(),
            )),
        },
        "connect" => cmd_membership(env, &flags, true),
        "disconnect" => cmd_membership(env, &flags, false),
        "restore" => cmd_restore(env, &flags),
        other => Err(CliError::usage(format!(
            "unknown command {other}\n\n{USAGE}"
        ))),
    }
}

/// Open the space's index for a read: read-only, as Mine left it. Reading
/// builds nothing and reconciles nothing (SPEC_AI_ACCESS.md, «Read-only
/// гарантия»; SPEC_DEEP_AUDIT.md, Е2.21): until 13.10.2026 a read created the
/// index of a space Mine never opened and ran a full reconciliation of one
/// still being built. An index not built, still being built or damaged is
/// said so; Mine builds and repairs it when it opens the space.
pub(crate) fn open_index(vault: &VaultLayout) -> Result<rusqlite::Connection, CliError> {
    if !vault.index_db_path().is_file() {
        return Err(index_not_built(vault));
    }
    let conn = db::open_read_only(&vault.index_db_path())
        .map_err(|error| CliError::internal(format!("open index: {error:#}")))?;
    // A read migrates nothing, so an index of another schema version cannot
    // be read: its tables are not the ones the queries name. Mine brings the
    // index to its version when it opens the space.
    match conn.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0)) {
        Ok(db::CURRENT_SCHEMA_VERSION) => {}
        Ok(_) => {
            return Err(CliError::space(format!(
                "the index of {} was written by another version of Mine; open the space in Mine to update it",
                vault.root().display()
            )))
        }
        Err(error) => return Err(CliError::internal(format!("read index: {error:#}"))),
    }
    match db::index_is_ready(&conn) {
        Ok(true) => Ok(conn),
        Ok(false) => Err(index_not_built(vault)),
        Err(error) if db::is_index_corruption(&error) => Err(CliError::space(format!(
            "the index of {} is damaged; open the space in Mine to rebuild it",
            vault.root().display()
        ))),
        Err(error) => Err(CliError::internal(format!("read index: {error:#}"))),
    }
}

/// One read of the index. A damaged index is said so, not rebuilt: the
/// rebuild is a write, and it belongs to the app (Е2.21).
fn read_index<T>(
    conn: &rusqlite::Connection,
    query: impl FnOnce(&rusqlite::Connection) -> anyhow::Result<T>,
) -> anyhow::Result<T> {
    query(conn).map_err(|error| {
        if db::is_index_corruption(&error) {
            error.context("the index is damaged; open the space in Mine to rebuild it")
        } else {
            error
        }
    })
}

fn cmd_spaces(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let config = load_space_config(env);
    if flags.json {
        let spaces: Vec<_> = config
            .known
            .iter()
            .map(|path| {
                json!({
                    "path": path,
                    "active": Some(path) == config.active.as_ref(),
                })
            })
            .collect();
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "spaces": spaces })
        ));
    }
    let mut out = String::new();
    for path in &config.known {
        let marker = if Some(path) == config.active.as_ref() {
            "* "
        } else {
            "  "
        };
        out.push_str(&format!("{marker}{}\n", path.display()));
    }
    if out.is_empty() {
        out.push_str("no known spaces\n");
    }
    Ok(out)
}

fn cmd_search(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let query = flags.positional.join(" ");
    if query.trim().is_empty() {
        return Err(CliError::usage("search needs a query".into()));
    }
    let vault = resolve_space(env, flags.space.as_deref())?;
    let conn = open_index(&vault)?;
    let (elements, has_more) = read_index(&conn, |conn| {
        search_engine::search_grid_elements_read_only(conn, None, flags.offset, flags.limit, &query)
    })
    .map_err(|e| CliError::internal(format!("search: {e:#}")))?;
    // The embedding model is warmed inside the app process; a cold CLI process
    // runs the lexical half only. Said out loud per the honest-degrade rule.
    let semantic = false;
    if flags.json {
        let rows: Vec<_> = elements.iter().map(search_result_json).collect();
        return Ok(format!(
            "{}\n",
            json!({
                "contract": CONTRACT_VERSION,
                "query": query,
                "semantic": semantic,
                "has_more": has_more,
                "results": rows,
            })
        ));
    }
    let mut out = String::new();
    for element in &elements {
        out.push_str(&format!("{}\t{}\n", element.slug, element_file_name(&element.slug)));
    }
    if elements.is_empty() {
        out.push_str("nothing found (lexical search; semantic runs inside the app)\n");
    }
    Ok(out)
}

/// The collections of the space with how many elements each holds: the
/// collection pages, an empty one with 0, most elements first, then by name. A
/// name elements link without a page is no collection and is not listed
/// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1 and К9).
fn collection_counts(conn: &rusqlite::Connection) -> anyhow::Result<Vec<crate::storage::index::TagCount>> {
    let counts: std::collections::HashMap<String, usize> = element_queries::get_all_tags(conn)?
        .into_iter()
        .map(|tag| (tag.tag, tag.count))
        .collect();
    let mut collections: Vec<crate::storage::index::TagCount> = crate::storage::index::list_channels(conn)?
        .into_iter()
        .map(|channel| crate::storage::index::TagCount {
            count: counts.get(&channel.tag).copied().unwrap_or(0),
            tag: channel.tag,
        })
        .collect();
    collections.sort_by(|left, right| right.count.cmp(&left.count).then_with(|| left.tag.cmp(&right.tag)));
    Ok(collections)
}

/// Whether `collection` is a collection of the indexed space: it has a page
/// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
fn collection_has_page(conn: &rusqlite::Connection, collection: &str) -> anyhow::Result<bool> {
    let collection_ref = crate::domain::collection::normalize_collection_ref(collection);
    Ok(crate::storage::index::list_channels(conn)?
        .iter()
        .any(|channel| channel.tag == collection_ref))
}

fn cmd_collections(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let vault = resolve_space(env, flags.space.as_deref())?;
    let conn = open_index(&vault)?;
    let tags = read_index(&conn, collection_counts)
        .map_err(|e| CliError::internal(format!("collections: {e:#}")))?;
    if flags.json {
        let rows: Vec<_> = tags
            .iter()
            .map(|t| json!({ "name": t.tag, "count": t.count }))
            .collect();
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "collections": rows })
        ));
    }
    let mut out = String::new();
    for tag in &tags {
        out.push_str(&format!("{}\t{}\n", tag.tag, tag.count));
    }
    if out.is_empty() {
        out.push_str("no collections\n");
    }
    Ok(out)
}

fn cmd_elements(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(ref collection) = flags.collection else {
        return Err(CliError::usage("elements needs --collection".into()));
    };
    let vault = resolve_space(env, flags.space.as_deref())?;
    let conn = open_index(&vault)?;
    let listed = read_index(&conn, |conn| {
        if !collection_has_page(conn, collection)? {
            return Ok(None);
        }
        element_queries::list_grid_elements(conn, Some(collection), flags.offset, flags.limit).map(Some)
    })
    .map_err(|e| CliError::internal(format!("elements: {e:#}")))?;
    let Some((elements, has_more)) = listed else {
        return Err(CliError::not_found(cli_mutations::collection_not_found_message(
            &crate::domain::collection::normalize_collection_ref(collection),
        )));
    };
    if flags.json {
        let rows: Vec<_> = elements.iter().map(light_element_json).collect();
        return Ok(format!(
            "{}\n",
            json!({
                "contract": CONTRACT_VERSION,
                "collection": collection,
                "has_more": has_more,
                "elements": rows,
            })
        ));
    }
    let mut out = String::new();
    for element in &elements {
        out.push_str(&format!(
            "{}\t{}\n",
            element.slug,
            element
                .display_title
                .as_deref()
                .unwrap_or(&element.fallback_label),
        ));
    }
    if elements.is_empty() {
        out.push_str("no elements in this collection\n");
    }
    Ok(out)
}

fn cmd_element(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(slug) = flags.positional.first() else {
        return Err(CliError::usage("element needs a slug".into()));
    };
    let vault = resolve_space(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    let conn = open_index(&vault)?;
    let Some(element) =
        read_index(&conn, |conn| element_queries::get_element(conn, slug))
            .map_err(|e| CliError::internal(format!("element: {e:#}")))?
    else {
        return Err(CliError::not_found(format!("no element {slug}")));
    };

    // Media: absolute paths, resolved the same way the app resolves them.
    let mut media: Vec<PathBuf> = Vec::new();
    if let Some(ref file) = element.media_file {
        if let Some(path) = media_refs::resolve_indexed_media(&vault, slug, file) {
            media.push(path);
        }
    }
    for reference in crate::domain::element::iter_inline_media_sources(&element.body) {
        if let Some(path) = media_refs::resolve_indexed_media(&vault, slug, &reference) {
            if !media.contains(&path) {
                media.push(path);
            }
        }
    }

    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({
                "contract": CONTRACT_VERSION,
                "slug": element.slug,
                "title": element.display_title,
                "url": element.url,
                "author": element.author,
                "saved_at": crate::util::saved_at_with_zone(&element.saved_at),
                // Derived, not stored: how the element presents (decision 044).
                "element_kind": { "value": element.element_kind.as_str(), "derived": true },
                "collections": element.tags,
                "body": element.body,
                "media": media,
                "source_path": vault.element_path(&element.slug),
            })
        ));
    }
    let mut out = String::new();
    out.push_str(&format!("slug: {}\n", element.slug));
    if let Some(ref title) = element.display_title {
        out.push_str(&format!("title: {title}\n"));
    }
    if let Some(ref url) = element.url {
        out.push_str(&format!("url: {url}\n"));
    }
    out.push_str(&format!("saved_at: {}\n", crate::util::saved_at_with_zone(&element.saved_at)));
    if !element.tags.is_empty() {
        out.push_str(&format!("collections: {}\n", element.tags.join(", ")));
    }
    for path in &media {
        out.push_str(&format!("media: {}\n", path.display()));
    }
    out.push_str(&format!(
        "path: {}\n",
        vault.element_path(&element.slug).display()
    ));
    if !element.body.trim().is_empty() {
        out.push('\n');
        out.push_str(&element.body);
        if !element.body.ends_with('\n') {
            out.push('\n');
        }
    }
    Ok(out)
}

impl From<MutationError> for CliError {
    fn from(e: MutationError) -> Self {
        let message = e.message();
        match e {
            MutationError::Usage(_) => CliError::usage(message),
            MutationError::NotFound(_) | MutationError::CollectionNotFound { .. } => {
                CliError::not_found(message)
            }
            MutationError::Refused(_) => CliError {
                code: EXIT_USAGE,
                message,
            },
            MutationError::Internal(_) => CliError::internal(message),
        }
    }
}

/// The report of a field, body or membership mutation. `index` is how the
/// index took the written note: a failure is said, not swallowed
/// (SPEC_DEEP_AUDIT.md, Н11); the file is written either way, and Mine
/// indexes it when it next reads the space.
fn mutation_report(
    outcome: cli_mutations::MutationOutcome,
    json: bool,
    index: Result<(), String>,
) -> String {
    if json {
        let mut report = json!({
            "contract": CONTRACT_VERSION,
            "applied": !outcome.dry_run,
            "summary": outcome.summary,
        });
        if let Err(error) = &index {
            report["index_error"] = json!(error);
        }
        format!("{report}\n")
    } else {
        match index {
            Ok(()) => format!("{}\n", outcome.summary),
            Err(error) => format!(
                "{}\nthe index was not updated ({error}); Mine updates it when it next reads the space\n",
                outcome.summary
            ),
        }
    }
}

/// Index the note an applied mutation wrote, or nothing for a dry run.
fn reindex_applied(vault: &VaultLayout, slug: &str, outcome: &cli_mutations::MutationOutcome) -> Result<(), String> {
    if outcome.dry_run {
        Ok(())
    } else {
        reindex_note(vault, slug)
    }
}

fn cmd_element_body(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(slug) = flags.positional.get(1) else {
        return Err(CliError::usage("element body needs a slug".into()));
    };
    let vault = resolve_space(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    // The part after the closing fence the app finds; `element set-body`
    // writes exactly this part (SPEC_DEEP_AUDIT.md, Н1).
    Ok(cli_mutations::element_body(&vault, slug)?)
}

fn cmd_element_set(env: &CliEnv, flags: &Flags, set: bool) -> Result<String, CliError> {
    let (Some(slug), Some(field)) = (flags.positional.get(1), flags.positional.get(2)) else {
        return Err(CliError::usage(
            "element set/unset needs <slug> <field>".into(),
        ));
    };
    let value = if set {
        Some(
            flags
                .positional
                .get(3)
                .ok_or_else(|| CliError::usage("element set needs a value".into()))?
                .as_str(),
        )
    } else {
        None
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    let outcome = cli_mutations::set_field(&vault, slug, field, value, flags.dry_run)?;
    let index = reindex_applied(&vault, slug, &outcome);
    Ok(mutation_report(outcome, flags.json, index))
}

fn cmd_element_set_body(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(slug) = flags.positional.get(1) else {
        return Err(CliError::usage("element set-body needs a slug".into()));
    };
    let new_body = match flags.from_file.as_deref() {
        Some(path) => std::fs::read_to_string(path)
            .map_err(|e| CliError::usage(format!("cannot read {path}: {e}")))?,
        None => {
            use std::io::Read;
            let mut buffer = String::new();
            std::io::stdin()
                .read_to_string(&mut buffer)
                .map_err(|e| CliError::usage(format!("stdin: {e}")))?;
            buffer
        }
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    let outcome = cli_mutations::set_body(
        &vault,
        slug,
        &new_body,
        flags.allow_media_changes,
        flags.dry_run,
    )?;
    let index = reindex_applied(&vault, slug, &outcome);
    Ok(mutation_report(outcome, flags.json, index))
}

fn cmd_membership(env: &CliEnv, flags: &Flags, connected: bool) -> Result<String, CliError> {
    let (Some(slug), Some(collection)) = (flags.positional.first(), flags.positional.get(1)) else {
        return Err(CliError::usage(
            "connect/disconnect needs <slug> <collection>".into(),
        ));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    // A link by the page's path names the collection too (К4): where the
    // index last saw the page. Without an index only the name matches.
    let page_slug = open_index(&vault).ok().and_then(|conn| {
        let collection_ref = crate::domain::collection::normalize_collection_ref(collection);
        crate::storage::index::channel_source_slug(&conn, &collection_ref).ok().flatten()
    });
    // A connect needs the collection's page, found the way `collection
    // rename` and `delete` find it (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    let outcome = cli_mutations::set_collection_membership(
        &vault,
        slug,
        collection,
        page_slug.as_deref(),
        connected,
        flags.dry_run,
        |collection_ref| {
            let conn = open_index(&vault).map_err(|error| {
                MutationError::Internal(format!("collection page: {}", error.message))
            })?;
            cli_mutations::require_collection_page(&conn, &vault, collection_ref)
        },
    )?;
    let index = reindex_applied(&vault, slug, &outcome);
    Ok(mutation_report(outcome, flags.json, index))
}

fn cmd_restore(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(slug) = flags.positional.first() else {
        return Err(CliError::usage("restore needs a slug".into()));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    // The backup keeps the slug it was made under; the element may have
    // moved with its folder since (ЭН5.4).
    let current = element_slug(&vault, slug);
    let outcome = cli_mutations::restore_to(&vault, slug, &current)?;
    let index = reindex_applied(&vault, &current, &outcome);
    Ok(mutation_report(outcome, flags.json, index))
}

/// Index one note after an applied file mutation the way the app projects a
/// written note (`reconcile::project_source_path`): a collection page as its
/// collection, an element as an element (SPEC_DEEP_AUDIT.md, Е1.6), a note gone as
/// gone. Commands later in the same CLI session see it as written; the
/// app's watcher indexes the file too.
fn reindex_note(vault: &VaultLayout, slug: &str) -> Result<(), String> {
    let path = vault.element_path(slug);
    let conn = db::open_or_create(&vault.index_db_path()).map_err(|error| format!("{error:#}"))?;
    crate::storage::reconcile::project_paths_from_disk(&conn, vault, &[path])
        .map_err(|error| format!("{error:#}"))
}

fn open_index_rw(vault: &VaultLayout) -> Result<rusqlite::Connection, CliError> {
    let path = vault.index_db_path();
    if !path.is_file() {
        return Err(CliError::space(format!(
            "no index at {} — open the space in Mine once to build it",
            path.display()
        )));
    }
    db::open_or_create(&path).map_err(|e| CliError::internal(format!("open index: {e:#}")))
}

fn cmd_element_create(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let (_hold, space) = resolve_space_for_write(env, flags.space.as_deref())?;
    let vault = for_new_files(&space)?;
    let conn = open_index_rw(&vault)?;
    let body = match flags.from_file.as_deref() {
        Some(path) => std::fs::read_to_string(path)
            .map_err(|e| CliError::usage(format!("cannot read {path}: {e}")))?,
        None => String::new(),
    };
    if flags.title.is_none()
        && flags.url.is_none()
        && flags.file.is_none()
        && body.trim().is_empty()
    {
        return Err(CliError::usage(
            "element create needs at least one of --title, --url, --file, --from".into(),
        ));
    }
    let media_ext = flags.file.as_deref().map(|f| {
        std::path::Path::new(f)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("bin")
            .to_string()
    });
    if let Some(ref f) = flags.file {
        if !std::path::Path::new(f).is_file() {
            return Err(CliError::usage(format!("--file {f}: no such file")));
        }
    }
    // An element created into a collection links it only when it has a page;
    // the check runs before anything is written
    // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
    if let Some(collection) = flags.collection.as_deref() {
        cli_mutations::require_collection_page(&conn, &vault, collection)?;
    }
    let name = crate::commands::elements::select_capture_name(
        &conn,
        &vault,
        flags.title.as_deref(),
        flags.url.as_deref(),
    )
    .map_err(|e| CliError::internal(format!("slug: {e:#}")))?;
    let media_file = media_ext.as_ref().map(|ext| format!("{name}.{ext}"));
    let slug = vault.new_element_slug(&name);
    let now = crate::util::now_saved_at();
    let tags = flags
        .collection
        .as_deref()
        .map(|c| vec![c.to_owned()])
        .unwrap_or_default();
    let element = mine_core::save::build_capture(&mine_core::save::CaptureRequest {
        slug,
        intent: mine_core::save::CaptureIntent::Manual,
        title: flags.title.clone(),
        url: flags.url.clone(),
        file: media_file,
        tags,
        saved_at: now,
        body,
        ..Default::default()
    })
    .map_err(|error| CliError::usage(error.to_string()))?;
    let source = flags.file.as_deref().map(std::path::Path::new);
    let indexed = crate::storage::files::persist_new_element(&conn, &vault, &element, source)
        .map_err(|e| CliError::internal(format!("create: {e:#}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "created": indexed.slug })
        ));
    }
    Ok(format!("created {}\n", indexed.slug))
}

fn cmd_element_rename(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let (Some(slug), Some(new_name)) = (flags.positional.get(1), flags.positional.get(2)) else {
        return Err(CliError::usage(
            "element rename needs <slug> <new-name>".into(),
        ));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    let conn = open_index_rw(&vault)?;
    let result =
        crate::commands::elements::rename_element_file_inner(None, &conn, &vault, slug, new_name)
            .map_err(|e| CliError::internal(format!("rename: {e:?}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "renamed": slug, "to": result.new_slug })
        ));
    }
    Ok(format!("renamed {slug} -> {}\n", result.new_slug))
}

fn cmd_element_delete(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(slug) = flags.positional.get(1) else {
        return Err(CliError::usage("element delete needs a slug".into()));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let slug = &element_slug(&vault, slug);
    let conn = open_index_rw(&vault)?;
    if flags.dry_run {
        // The deletion builds its own plan: only a dry run needs one here.
        let plan = crate::commands::elements::build_delete_element_plan(&conn, &vault, slug)
            .map_err(|e| CliError::not_found(format!("delete plan: {e:?}")))?;
        let unused: Vec<_> = plan
            .unused_media
            .iter()
            .map(|m| m.file_name.clone())
            .collect();
        let shared: Vec<_> = plan
            .shared_media
            .iter()
            .map(|m| m.file_name.clone())
            .collect();
        if flags.json {
            return Ok(format!(
                "{}\n",
                json!({
                    "contract": CONTRACT_VERSION,
                    "applied": false,
                    "would_delete": slug,
                    "unused_media": unused,
                    "shared_media": shared,
                    "delete_unused_media": flags.delete_unused_media,
                })
            ));
        }
        return Ok(format!(
            "would delete {slug}; unused media: {}; shared media: {}\n",
            if unused.is_empty() {
                "none".to_string()
            } else {
                unused.join(", ")
            },
            if shared.is_empty() {
                "none".to_string()
            } else {
                shared.join(", ")
            },
        ));
    }
    // The element file is backed up before the transactional delete runs, so
    // `mine restore` can bring the text back even after a deletion; the
    // backup records that the deletion left no file, and restore puts the
    // text back only while none took its place (SPEC_DEEP_AUDIT.md, Е1.9).
    cli_mutations::checked_slug(slug)?;
    if !vault.element_path(slug).is_file() {
        return Err(CliError::not_found(format!("no element {slug}")));
    }
    let content = std::fs::read_to_string(vault.element_path(slug))
        .map_err(|error| CliError::internal(format!("read {slug} for its backup: {error}")))?;
    let backup = cli_mutations::CliBackup::record(&vault, slug, &content, &cli_mutations::Left::Absent)?;
    let deleted = crate::commands::elements::delete_element_inner(
        None,
        &conn,
        &vault,
        slug,
        Some(flags.delete_unused_media), None,
    )
    .map_err(|e| CliError::internal(format!("delete: {e:?}")))?
    .removed;
    backup.keep();
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "deleted": deleted, "slug": slug })
        ));
    }
    Ok(format!("deleted {slug}\n"))
}

fn cmd_merge(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    if flags.positional.len() < 2 {
        return Err(CliError::usage("merge needs at least two slugs".into()));
    }
    let (_hold, space) = resolve_space_for_write(env, flags.space.as_deref())?;
    let vault = for_new_files(&space)?;
    let conn = open_index_rw(&vault)?;
    let mutation =
        crate::commands::elements::merge_elements_inner(None, &conn, &vault, flags.positional.iter().map(|slug| element_slug(&vault, slug)).collect())
            .map_err(|e| CliError::internal(format!("merge: {e:?}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({
                "contract": CONTRACT_VERSION,
                "merged": mutation.result.merged_slug,
                "removed": mutation.result.removed_slugs,
            })
        ));
    }
    Ok(format!("merged into {}\n", mutation.result.merged_slug))
}

fn cmd_collection_create(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(name) = flags.positional.get(1) else {
        return Err(CliError::usage("collection create needs a name".into()));
    };
    let (_hold, space) = resolve_space_for_write(env, flags.space.as_deref())?;
    let vault = for_new_files(&space)?;
    let conn = open_index_rw(&vault)?;
    let dto = crate::commands::channels::create_channel_inner(&conn, &vault, name)
        .map_err(|e| CliError::internal(format!("collection create: {e:?}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "created": dto.tag })
        ));
    }
    Ok(format!("created collection {}\n", dto.tag))
}

fn cmd_collection_rename(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let (Some(old), Some(new)) = (flags.positional.get(1), flags.positional.get(2)) else {
        return Err(CliError::usage(
            "collection rename needs <old> <new>".into(),
        ));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let conn = open_index_rw(&vault)?;
    let dto = crate::commands::channels::rename_channel_inner(None, &conn, &vault, old, new)
        .map_err(|e| CliError::internal(format!("collection rename: {e:?}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({ "contract": CONTRACT_VERSION, "renamed": old, "to": dto.tag })
        ));
    }
    Ok(format!("renamed collection {old} -> {}\n", dto.tag))
}

fn cmd_collection_delete(env: &CliEnv, flags: &Flags) -> Result<String, CliError> {
    let Some(name) = flags.positional.get(1) else {
        return Err(CliError::usage("collection delete needs a name".into()));
    };
    let (_hold, vault) = resolve_space_for_write(env, flags.space.as_deref())?;
    let conn = open_index_rw(&vault)?;
    // One deletion with the app's: the page goes to the Trash and its link
    // comes off every element, in one mutation (SPEC_DEEP_AUDIT.md, Н2).
    let deletion = crate::commands::channels::delete_channel_inner(None, &conn, &vault, name)
        .map_err(|e| CliError::internal(format!("collection delete: {e:?}")))?;
    if flags.json {
        return Ok(format!(
            "{}\n",
            json!({
                "contract": CONTRACT_VERSION,
                "deleted": deletion.deleted,
                "collection": name,
                "kept_links": deletion.kept_links,
            })
        ));
    }
    let mut out = format!("deleted collection {name}\n");
    if !deletion.kept_links.is_empty() {
        out.push_str(&format!(
            "these elements could not be changed and still link it: {}\n",
            deletion.kept_links.join(", ")
        ));
    }
    Ok(out)
}

fn light_element_json(element: &crate::storage::index::LightElement) -> serde_json::Value {
    json!({
        "slug": element.slug,
        "title": element.display_title,
        "url": element.url,
        "saved_at": crate::util::saved_at_with_zone(&element.saved_at),
        // Derived, not stored: how the element presents (decision 044).
        "element_kind": { "value": element.element_kind.as_str(), "derived": true },
    })
}

/// One search result. Search names a result by its file name, as the app's
/// search list does (user's decision of 05.10.2026, SPEC_SEARCH.md): `name`
/// is that name. `title` keeps its contract-1 meaning, the note's visible
/// title (its H1 or legacy `frontmatter.title`), and is null without one.
fn search_result_json(element: &crate::storage::index::LightElement) -> serde_json::Value {
    let mut row = light_element_json(element);
    row["name"] = json!(element_file_name(&element.slug));
    row
}

/// The element's file name: its slug without the folder (a slug never carries
/// `.md`), the name `mine element rename` changes. The same text the search
/// `title` match field holds (`search_file_name` in `search_engine.rs`).
fn element_file_name(slug: &str) -> String {
    let name = crate::domain::element::fallback_title_from_slug(slug);
    if name.trim().is_empty() {
        slug.to_string()
    } else {
        name
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::domain::element::parse_markdown_document;
    use crate::domain::element::DateTime;

    /// A disposable app-data dir + one initialized space with two elements and
    /// the page of the collection `Nature` one of them is in: a collection
    /// exists only as its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    pub(crate) fn fixture() -> (tempfile::TempDir, CliEnv, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("appdata");
        let vault_root = dir.path().join("Space");
        std::fs::create_dir_all(vault_root.join(".mine")).unwrap();
        std::fs::create_dir_all(vault_root.join("Elements")).unwrap();
        std::fs::create_dir_all(vault_root.join("Collections")).unwrap();
        std::fs::write(
            vault_root.join("Collections/Nature.md"),
            "---\ntype: channel\nposition: 0\nsaved_at: 2026-01-01T00:00:00Z\n---\n",
        )
        .unwrap();
        std::fs::write(vault_root.join(".mine/vault-id"), "testspace").unwrap();

        std::fs::create_dir_all(&app_data).unwrap();
        std::fs::write(
            app_data.join("config.json"),
            serde_json::to_string(&json!({
                "vault_path": vault_root,
                "known_vaults": [vault_root],
            }))
            .unwrap(),
        )
        .unwrap();

        std::fs::write(
            vault_root.join("Elements/sunset.md"),
            "---\nsaved_at: 2026-01-01T00:00:00Z\nMine Collections:\n  - \"[[Nature]]\"\n---\nA sunset over the bay.",
        )
        .unwrap();
        std::fs::write(
            vault_root.join("Elements/plain.md"),
            "---\nsaved_at: 2026-01-02T00:00:00Z\n---\nNotes about typography.",
        )
        .unwrap();

        let derived = app_data.join("vaults/testspace");
        std::fs::create_dir_all(&derived).unwrap();
        let vault = VaultLayout::with_derived_root(vault_root.clone(), derived);
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        for slug in ["Elements/sunset", "Elements/plain"] {
            let content = std::fs::read_to_string(vault_root.join(format!("{slug}.md"))).unwrap();
            let parsed = parse_markdown_document(
                slug,
                &content,
                DateTime::new("2026-01-01T00:00:00Z").unwrap(),
            )
            .unwrap();
            crate::storage::index::upsert_element(&conn, &parsed.element, None).unwrap();
        }
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        drop(conn);

        (
            dir,
            CliEnv::in_dir(app_data),
            vault_root,
        )
    }

    pub(crate) fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn lists_spaces_with_the_active_marked() {
        let (_dir, env, root) = fixture();
        let out = run(&env, &args(&["spaces"]));
        assert_eq!(out.code, EXIT_OK);
        assert!(out.stdout.contains(&format!("* {}", root.display())));
    }

    #[test]
    fn cli_layout_uses_saved_paths_and_rejects_invalid_settings() {
        let (_dir, env, root) = fixture();
        let marker = root.join(".mine/layout.json");
        std::fs::write(
            &marker,
            r#"{"elements":"Notes/Clips","media":"Assets","collections":"Sets"}"#,
        )
        .unwrap();
        let vault = resolve_space(&env, None).unwrap_or_else(|error| panic!("{}", error.message));
        assert_eq!(vault.new_element_slug("New"), "Notes/Clips/New");
        assert_eq!(vault.new_media_stem("New.png"), "Assets/New.png");
        assert_eq!(vault.new_collection_slug("New"), "Sets/New");
        std::fs::write(&marker, "broken json").unwrap();
        assert!(resolve_space(&env, None).is_err());
    }

    /// An index of the previous schema version is said so, not read: a read
    /// migrates nothing, and its queries name tables that index lacks (the
    /// search word indexes of schema 8). The index is left as it was.
    #[test]
    fn reading_an_index_of_another_schema_version_says_so() {
        let (_dir, env, _root) = fixture();
        let index = resolve_space(&env, None)
            .unwrap_or_else(|error| panic!("{}", error.message))
            .index_db_path();
        let version = |index: &std::path::Path| -> i64 {
            rusqlite::Connection::open(index)
                .unwrap()
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .unwrap()
        };
        assert_eq!(version(&index), db::CURRENT_SCHEMA_VERSION);
        rusqlite::Connection::open(&index)
            .unwrap()
            .pragma_update(None, "user_version", 7)
            .unwrap();

        for command in [&["search", "sunset"][..], &["elements", "--collection", "Nature"][..]] {
            let out = run(&env, &args(command));
            assert_eq!(out.code, EXIT_SPACE, "{}", out.stderr);
            assert!(
                out.stderr.contains("was written by another version of Mine; open the space in Mine to update it"),
                "{}",
                out.stderr
            );
            assert!(!out.stderr.contains("no such table"), "{}", out.stderr);
        }
        assert_eq!(version(&index), 7, "a read migrated the index");
    }

    /// Е2.21: reading builds no index and runs no reconciliation
    /// (SPEC_AI_ACCESS.md, «Read-only гарантия»): a space Mine never opened
    /// and an index still being built are said so, and nothing is written.
    #[test]
    fn reading_builds_no_index_and_reconciles_nothing() {
        let (_dir, env, root) = fixture();
        let derived = env.app_data_dir.join("vaults/testspace");
        let index = resolve_space(&env, None)
            .unwrap_or_else(|error| panic!("{}", error.message))
            .index_db_path();

        // The index is not ready yet, and an element came meanwhile.
        let conn = db::open_or_create(&index).unwrap();
        crate::storage::db::set_index_ready(&conn, false).unwrap();
        drop(conn);
        std::fs::write(root.join("Elements/new.md"), "---\nsaved_at: 2026-01-04T00:00:00Z\n---\nA new element.").unwrap();
        let out = run(&env, &args(&["elements", "--collection", "Nature"]));
        assert_eq!(out.code, EXIT_SPACE, "{}", out.stdout);
        assert!(out.stderr.contains("open the space in Mine"), "{}", out.stderr);
        let conn = db::open_read_only(&index).unwrap();
        assert!(!db::index_is_ready(&conn).unwrap(), "a read finished the index");
        let indexed: i64 = conn.query_row("SELECT COUNT(*) FROM elements WHERE slug = 'Elements/new'", [], |row| row.get(0)).unwrap();
        assert_eq!(indexed, 0, "a read reconciled the space");
        drop(conn);

        // No index at all: nothing is built.
        std::fs::remove_dir_all(&derived).unwrap();
        for command in [&["collections"][..], &["search", "sunset"][..], &["element", "Elements/sunset"][..]] {
            let out = run(&env, &args(command));
            assert_eq!(out.code, EXIT_SPACE, "{command:?}: {}", out.stdout);
            assert!(out.stderr.contains("open the space in Mine"), "{command:?}: {}", out.stderr);
            assert!(!derived.exists(), "{command:?} built an index");
        }
    }

    /// Е2.22: `saved_at` written as local time without a zone goes out with
    /// the zone of this Mac, so an agent reads the moment, not a guess.
    #[test]
    fn saved_at_goes_out_with_its_zone() {
        let (_dir, env, root) = fixture();
        std::fs::write(root.join("Elements/local.md"), "---\nsaved_at: 2026-01-03T10:00:00\n---\nLocal time.").unwrap();
        let vault = resolve_space(&env, None).unwrap_or_else(|error| panic!("{}", error.message));
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        drop(conn);
        let out = run(&env, &args(&["element", "Elements/local", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let element: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        let saved_at = element["saved_at"].as_str().unwrap();
        assert!(saved_at.starts_with("2026-01-03T10:00:00"), "{saved_at}");
        let zone = &saved_at["2026-01-03T10:00:00".len()..];
        assert!(zone == "Z" || (zone.len() == 6 && (zone.starts_with('+') || zone.starts_with('-'))), "{saved_at}");
        // A value written in UTC names the same moment, in this Mac's zone.
        let out = run(&env, &args(&["element", "Elements/sunset", "--json"]));
        let element: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        let sunset = element["saved_at"].as_str().unwrap();
        assert!(
            sunset.ends_with('Z') || sunset.len() == "2026-01-01T00:00:00+00:00".len(),
            "{sunset}"
        );
    }

    /// Е2.22: the CLI names its build.
    #[test]
    fn the_cli_names_its_build() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["--version"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(out.stdout.contains(env!("MINE_BUILD_ID")), "{}", out.stdout);
    }

    /// Е2.22: a CLI of another build than the app says so on every call, on
    /// stderr, and its answer stays whole.
    #[test]
    fn a_cli_of_another_build_than_the_app_says_so() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["collections", "--json"]));
        assert!(out.stderr.is_empty(), "{}", out.stderr);
        std::fs::write(
            env.app_data_dir.join(crate::runtime_protocol::APP_BUILD_FILE),
            r#"{"version":"0.1.0","build_id":"0123456789abcdef","commit":"other"}"#,
        )
        .unwrap();
        let out = run(&env, &args(&["collections", "--json"]));
        assert_eq!(out.code, EXIT_OK);
        assert!(out.stderr.starts_with("warning: this mine CLI is build"), "{}", out.stderr);
        assert!(serde_json::from_str::<serde_json::Value>(&out.stdout).is_ok());
        let version = run(&env, &args(&["--version"]));
        assert!(version.stdout.contains("Mine app 0.1.0 build 0123456789abcdef"), "{}", version.stdout);
    }

    /// The app's record of a build of `source` other than this CLI's build:
    /// the app is built with other features than the CLI, so its build id
    /// never equals the CLI's.
    fn app_build_of_source(source: &str) -> String {
        format!(
            r#"{{"version":"0.1.0","build_id":"231de455861f0000","commit":"{}","source_id":"{source}"}}"#,
            env!("MINE_BUILD_COMMIT")
        )
    }

    /// SPEC_DEEP_AUDIT.md, Е2.25, live on 13.10.2026: the CLI and the app
    /// installed from one commit warned that they were different builds, and
    /// would on every call: they are built with different features, so their
    /// build ids never match. A CLI and an app of one source say nothing; an
    /// app of another source is named.
    #[test]
    fn a_cli_and_an_app_of_one_source_say_nothing() {
        let (_dir, env, _root) = fixture();
        let record = env.app_data_dir.join(crate::runtime_protocol::APP_BUILD_FILE);
        std::fs::write(&record, app_build_of_source(option_env!("MINE_SOURCE_ID").unwrap_or("none"))).unwrap();

        let out = run(&env, &args(&["collections", "--json"]));

        assert_eq!(out.code, EXIT_OK);
        assert!(out.stderr.is_empty(), "{}", out.stderr);
        assert!(env.build_warning().is_none());

        std::fs::write(&record, app_build_of_source("0123456789abcdef")).unwrap();
        let out = run(&env, &args(&["collections", "--json"]));
        assert!(out.stderr.starts_with("warning: this mine CLI is build"), "{}", out.stderr);
    }

    #[test]
    fn refuses_a_space_outside_the_known_list() {
        // The CLI must not wander the file system: unknown paths are refused,
        // not opened.
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["collections", "--space", "/tmp/elsewhere"]));
        assert_eq!(out.code, EXIT_SPACE);
        assert!(out.stderr.contains("not a known space"));
    }

    #[test]
    fn lists_collections_with_counts() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["collections", "--json"]));
        assert_eq!(out.code, EXIT_OK);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["contract"], 2);
        assert_eq!(value["collections"][0]["name"], "Nature");
        assert_eq!(value["collections"][0]["count"], 1);
    }

    #[test]
    fn lists_elements_of_a_collection() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["elements", "--collection", "Nature"]));
        assert_eq!(out.code, EXIT_OK);
        assert!(out.stdout.contains("Elements/sunset"));
        assert!(!out.stdout.contains("Elements/plain"));
    }

    #[test]
    fn returns_an_element_with_body_and_derived_kind() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["element", "Elements/sunset", "--json"]));
        assert_eq!(out.code, EXIT_OK);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["body"], "A sunset over the bay.");
        assert_eq!(value["element_kind"]["derived"], true);
        assert_eq!(value["element_kind"]["value"], "article");
        // No `type` anywhere: the taxonomy is gone (decision 044).
        assert!(!out.stdout.contains("\"type\""));
    }

    /// SPEC_ELEMENT_NAMING.md, ЭН-Т27 (ЭН8.2): the lists and the element go
    /// out as contract 2, with `elements` and `element_kind`.
    #[test]
    fn elements_and_element_go_out_as_contract_2() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["elements", "--collection", "Nature", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["contract"], 2);
        assert_eq!(value["elements"][0]["slug"], "Elements/sunset");
        assert_eq!(value["elements"][0]["element_kind"]["value"], "article");
        assert_eq!(value["elements"][0]["element_kind"]["derived"], true);

        let out = run(&env, &args(&["element", "Elements/sunset", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["contract"], 2);
        assert_eq!(value["element_kind"]["value"], "article");
    }

    /// The names of the two commands before 26.11.2026, named once, for the
    /// test that proves them gone (SPEC_ELEMENT_NAMING.md, ЭН8.3).
    const FORMER_COMMANDS: [&str; 2] = ["card", "cards"];

    /// SPEC_ELEMENT_NAMING.md, ЭН-Т27 (ЭН8.3): the former commands stay no
    /// synonym; each answers as any unknown command, code 2 and the list.
    #[test]
    fn the_former_command_names_are_unknown_commands() {
        let (_dir, env, root) = fixture();
        let [one, list] = FORMER_COMMANDS;
        for command in [
            vec![one, "Elements/sunset"],
            vec![list, "--collection", "Nature"],
            vec![one, "create", "--title", "Former"],
        ] {
            let out = run(&env, &args(&command));
            assert_eq!(out.code, EXIT_USAGE, "{command:?}: {}", out.stdout);
            assert!(out.stderr.starts_with(&format!("unknown command {}\n", command[0])), "{}", out.stderr);
            assert!(out.stderr.contains(USAGE), "{}", out.stderr);
            assert!(!root.join("Former.md").exists());
        }
        for name in FORMER_COMMANDS {
            assert!(!USAGE.contains(&format!("mine {name} ")), "{USAGE}");
        }
    }

    #[test]
    fn reports_a_missing_element_as_not_found() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["element", "Elements/absent"]));
        assert_eq!(out.code, EXIT_NOT_FOUND);
    }

    #[test]
    fn finds_by_lexical_search_and_says_semantic_was_off() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["search", "typography", "--json"]));
        assert_eq!(out.code, EXIT_OK);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["semantic"], false);
        assert_eq!(value["results"][0]["slug"], "Elements/plain");
    }

    #[test]
    fn search_names_a_result_by_its_file_name() {
        // Search names a result by the element's file name, as the app's search
        // list does (SPEC_SEARCH.md); the note's H1 stays its own field.
        let (dir, env, _root) = fixture();
        let body = dir.path().join("body.md");
        std::fs::write(&body, "# Typography notes\n\nNotes about typography.\n").unwrap();
        let out = run(
            &env,
            &args(&["element", "set-body", "Elements/plain", "--from", body.to_str().unwrap()]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);

        let out = run(&env, &args(&["search", "typography", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        let result = &value["results"][0];
        assert_eq!(result["slug"], "Elements/plain");
        assert_eq!(result["name"], "plain");
        assert_eq!(result["title"], "Typography notes");

        let out = run(&env, &args(&["search", "typography"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert_eq!(out.stdout, "Elements/plain\tplain\n");
    }

    #[test]
    fn never_writes_to_the_index() {
        // The whole read layer's contract in one assertion: the index file is
        // byte-identical after every command.
        let (_dir, env, root) = fixture();
        let db_path = resolve_space(&env, None)
            .map_err(|error| error.message)
            .unwrap()
            .index_db_path();
        use sha2::{Digest, Sha256};
        let before = Sha256::digest(std::fs::read(&db_path).unwrap());
        for command in [
            args(&["spaces"]),
            args(&["collections"]),
            args(&["elements", "--collection", "Nature"]),
            args(&["element", "Elements/sunset"]),
            args(&["search", "sunset"]),
        ] {
            let out = run(&env, &command);
            assert_eq!(out.code, EXIT_OK, "command failed: {:?}", command);
        }
        let after = Sha256::digest(std::fs::read(&db_path).unwrap());
        assert_eq!(before, after, "a read command changed the index");
        let _ = root;
    }
}

#[cfg(test)]
mod mutation_tests {
    use super::tests::*;
    use super::*;

    fn element_content(root: &std::path::Path, slug: &str) -> String {
        std::fs::read_to_string(root.join(format!("{slug}.md"))).unwrap()
    }

    #[test]
    fn sets_and_unsets_a_known_field_surgically() {
        let (_dir, env, root) = fixture();
        let before = element_content(&root, "Elements/sunset");

        let out = run(
            &env,
            &args(&["element", "set", "Elements/sunset", "title", "Evening: light"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let after = element_content(&root, "Elements/sunset");
        // The colon forces quoting; everything else is byte-identical.
        assert!(after.contains("title: \"Evening: light\""));
        assert_eq!(after.replace("title: \"Evening: light\"\n", ""), before);

        let out = run(&env, &args(&["element", "unset", "Elements/sunset", "title"]));
        assert_eq!(out.code, EXIT_OK);
        assert_eq!(element_content(&root, "Elements/sunset"), before);
    }

    #[test]
    fn creates_an_element_without_a_type_field() {
        let (dir, env, root) = fixture();
        let body = dir.path().join("body.md");
        std::fs::write(&body, "Первый абзац.\n").unwrap();
        let out = run(
            &env,
            &args(&[
                "element",
                "create",
                "--title",
                "Fresh Note",
                "--from",
                body.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        // The fixture has no layout.json, so new elements land in the vault root.
        let content = element_content(&root, "Fresh Note");
        assert!(content.starts_with("---\n"), "front matter present");
        assert!(!content.contains("type:"), "044: no type field on elements");
        assert!(
            !content.contains("title:"),
            "explicit title belongs to the body"
        );
        assert!(content.contains("# Fresh Note"));
        assert!(content.contains("saved_at:"));
        assert!(content.contains("Первый абзац."));
        // The new element is visible to the read side immediately.
        let out = run(&env, &args(&["element", "Fresh Note", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
    }

    #[test]
    fn create_requires_some_content() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["element", "create"]));
        assert_eq!(out.code, EXIT_USAGE);
    }

    #[test]
    fn title_only_creation_uses_the_shared_manual_heading_policy() {
        let (_dir, env, root) = fixture();
        let out = run(
            &env,
            &args(&["element", "create", "--title", "Explicit title"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let content = element_content(&root, "Explicit title");
        assert!(!content.contains("title:"));
        assert!(content.ends_with("# Explicit title"));
    }

    #[test]
    fn create_rejects_invalid_collection_before_writing_source() {
        let (_dir, env, root) = fixture();
        let out = run(
            &env,
            &args(&[
                "element",
                "create",
                "--title",
                "Invalid",
                "--collection",
                "../outside",
            ]),
        );
        assert_eq!(out.code, EXIT_USAGE, "{}", out.stderr);
        assert!(!root.join("Invalid.md").exists());
    }

    #[test]
    fn create_without_a_file_extension_keeps_a_reference_to_copied_bytes() {
        let (dir, env, root) = fixture();
        let source = dir.path().join("plain-file");
        std::fs::write(&source, b"local payload").unwrap();
        let out = run(
            &env,
            &args(&[
                "element",
                "create",
                "--title",
                "Attachment",
                "--file",
                source.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let content = element_content(&root, "Attachment");
        assert!(content.contains("[[Attachment.bin]]"));
        assert!(!content.contains("title:"));
        assert!(!content.contains("# Attachment"));
        assert_eq!(
            std::fs::read(root.join("Attachment.bin")).unwrap(),
            b"local payload"
        );
    }

    #[test]
    fn renames_an_element_on_disk_and_in_the_index() {
        let (_dir, env, root) = fixture();
        let out = run(
            &env,
            &args(&["element", "rename", "Elements/plain", "Typography Notes"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Elements/plain.md").exists());
        assert!(root.join("Elements/Typography Notes.md").exists());
        let out = run(&env, &args(&["element", "Elements/Typography Notes"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
    }

    #[test]
    fn delete_dry_run_touches_nothing_and_delete_backs_up() {
        let (_dir, env, root) = fixture();
        let before = element_content(&root, "Elements/plain");

        let out = run(&env, &args(&["element", "delete", "Elements/plain", "--dry-run"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert_eq!(element_content(&root, "Elements/plain"), before);

        let out = run(&env, &args(&["element", "delete", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Elements/plain.md").exists());
        let vault = resolve_space(&env, None).map_err(|e| e.message).unwrap();
        let backup = vault.derived_root().join("cli-backups/Elements/plain.md");
        assert_eq!(std::fs::read_to_string(backup).unwrap(), before);
    }

    const CLOUD_SPACE_ID: &str = "0123456789abcdef0123456789abcdef";

    /// A space of the standard layout as the app leaves it after opening it:
    /// its identity in the registry and in the derived store, the folder the
    /// store serves recorded, the index built, and this Mac's copy of the
    /// layout made when the layout was read. The element `Elements/Gone` uses
    /// `Media/Gone (image 1).jpg`.
    fn cloud_fixture() -> (tempfile::TempDir, CliEnv, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("appdata");
        let root = dir.path().join("Space");
        for folder in [".mine", "Elements", "Collections", "Media"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::fs::write(root.join(".mine/vault-id"), format!("{CLOUD_SPACE_ID}\n")).unwrap();
        std::fs::write(
            root.join(".mine/layout.json"),
            r#"{"elements":"Elements","media":"Media","collections":"Collections"}"#,
        )
        .unwrap();
        std::fs::write(root.join("Media/Gone (image 1).jpg"), b"\xff\xd8\xff\xdbphoto").unwrap();
        std::fs::write(
            root.join("Elements/Gone.md"),
            "---\nsaved_at: 2026-01-01T00:00:00Z\nfile: \"[[Gone (image 1).jpg]]\"\n---\nA photo.",
        )
        .unwrap();
        std::fs::write(root.join("Elements/Other.md"), "---\nsaved_at: 2026-01-02T00:00:00Z\n---\nText.").unwrap();
        std::fs::create_dir_all(&app_data).unwrap();
        std::fs::write(
            app_data.join("config.json"),
            serde_json::to_string(&json!({
                "vault_path": root,
                "known_vaults": [root],
                "spaces": [{ "vault_id": CLOUD_SPACE_ID, "path": root }],
            }))
            .unwrap(),
        )
        .unwrap();
        let derived = app_data.join("vaults").join(CLOUD_SPACE_ID);
        crate::space_registry::record_owner_path(&derived, &root);
        let vault = VaultLayout::with_derived_root(root.clone(), derived);
        let layout = crate::storage::files::load_vault_write_layout(&vault).unwrap();
        let vault = vault.with_write_layout(layout);
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        drop(conn);
        (dir, CliEnv::in_dir(app_data), root)
    }

    /// SPEC_CLOUD_STORAGE.md, Х12: the live case of 13.10.2026. On «Тест»
    /// macOS took away `.mine/layout.json`, `.mine/vault-id` and the notes,
    /// and `mine element delete … --delete-unused-media` waited minutes: for
    /// the layout, then for `Oct 15th! ⌨️.md`, a note the clipper saved
    /// while no pass read it. The deletion reads none of them: the identity
    /// comes from the registry, the layout from this Mac's copy, and the
    /// note is left to the background pass.
    #[test]
    fn element_delete_waits_for_no_evicted_service_file_or_other_note() {
        use crate::storage::cloud_files::test_seam;
        let (_dir, env, root) = cloud_fixture();
        let arrived = root.join("Elements/Oct 15th! ⌨️.md");
        std::fs::write(&arrived, "---\nsaved_at: 2026-01-03T00:00:00Z\n---\nSaved by the clipper.").unwrap();
        let layout = root.join(".mine/layout.json");
        let identity = root.join(".mine/vault-id");
        for evicted in [&arrived, &layout, &identity] {
            test_seam::mark_offloaded(evicted);
        }
        let space = root.to_string_lossy().into_owned();

        let out = run(
            &env,
            &args(&["element", "delete", "Elements/Gone", "--delete-unused-media", "--space", &space]),
        );

        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Elements/Gone.md").exists());
        assert!(!root.join("Media/Gone (image 1).jpg").exists());
        assert_eq!(test_seam::reads_of(&layout), 0, "the layout was brought down");
        assert_eq!(test_seam::reads_of(&identity), 0, "the identity was brought down");
        assert_eq!(test_seam::reads_of(&arrived), 0, "another note was brought down");
    }

    /// Х12 and SPEC_VAULT_LIFECYCLE.md, П2: with no copy of an evicted
    /// layout on this Mac yet, what writes no new file goes on, and a new
    /// file waits for the layout with a reason, never landing in the root
    /// silently. Nothing waits for the download.
    #[test]
    fn without_a_copy_of_an_evicted_layout_only_new_files_wait_for_it() {
        use crate::storage::cloud_files::test_seam;
        let (_dir, env, root) = cloud_fixture();
        let derived = env.app_data_dir.join("vaults").join(CLOUD_SPACE_ID);
        for entry in std::fs::read_dir(&derived).unwrap().flatten() {
            if entry.file_name().to_string_lossy().contains("layout") {
                std::fs::remove_file(entry.path()).unwrap();
            }
        }
        let layout = root.join(".mine/layout.json");
        test_seam::mark_offloaded(&layout);

        let out = run(&env, &args(&["collections"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let out = run(&env, &args(&["element", "rename", "Elements/Other", "Renamed"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(root.join("Elements/Renamed.md").exists());

        let out = run(&env, &args(&["element", "create", "--title", "New"]));
        assert_ne!(out.code, EXIT_OK, "{}", out.stdout);
        assert!(out.stderr.contains("iCloud"), "{}", out.stderr);
        assert!(!root.join("New.md").exists() && !root.join("Elements/New.md").exists());
        assert_eq!(test_seam::reads_of(&layout), 0, "the layout was brought down");
        test_seam::mark_downloaded(&layout);
    }

    #[test]
    fn delete_keeps_media_an_unindexed_note_links_percent_encoded() {
        let (dir, env, root) = fixture();
        let source = dir.path().join("source.jpg");
        std::fs::write(&source, b"\xff\xd8\xff\xdbphoto").unwrap();
        let out = run(
            &env,
            &args(&[
                "element",
                "create",
                "--title",
                "Фото",
                "--file",
                source.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(root.join("Фото.jpg").is_file());
        // Written by another editor a moment ago: on disk, not in the index.
        std::fs::write(
            root.join("Elements/Note.md"),
            "Look: ![](../%D0%A4%D0%BE%D1%82%D0%BE.jpg)\n",
        )
        .unwrap();

        let out = run(
            &env,
            &args(&["element", "delete", "Фото", "--delete-unused-media"]),
        );

        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Фото.md").exists());
        assert_eq!(
            std::fs::read(root.join("Фото.jpg")).unwrap(),
            b"\xff\xd8\xff\xdbphoto"
        );
    }

    #[test]
    fn creates_a_media_element_from_a_file() {
        let (dir, env, root) = fixture();
        let source = dir.path().join("shot.jpg");
        std::fs::write(&source, b"\xff\xd8\xff\xdbfake-jpeg-bytes").unwrap();
        let out = run(
            &env,
            &args(&[
                "element",
                "create",
                "--title",
                "Shot",
                "--file",
                source.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        // Flat fixture layout: element and media land in the vault root.
        // The note names its file in its text, as an embed, and in no
        // property (SPEC_NOTE_BODY_CONTENT.md, МТ10.3, МТ-Т12).
        let content = element_content(&root, "Shot");
        assert!(!content.contains("file:"), "no `file` property: {content}");
        assert!(
            content.ends_with("---\n![[Shot.jpg]]\n"),
            "the embed is the whole text, named after the element: {content}"
        );
        let media = root.join("Shot.jpg");
        assert!(media.is_file(), "media file copied into the vault");
        assert_eq!(
            std::fs::read(&media).unwrap(),
            std::fs::read(&source).unwrap()
        );
        let out = run(&env, &args(&["element", "Shot"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
    }

    /// МТ10.3: the read side shows a new media element as one: its kind, its
    /// file once in `media`, and the embed as its text.
    #[test]
    fn a_media_element_created_from_a_file_reads_as_media_with_its_embed_as_text() {
        let (dir, env, _root) = fixture();
        let source = dir.path().join("shot.jpg");
        std::fs::write(&source, b"\xff\xd8\xff\xdbfake-jpeg-bytes").unwrap();
        let out = run(&env, &args(&["element", "create", "--title", "Shot", "--file", source.to_str().unwrap()]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);

        let out = run(&env, &args(&["element", "Shot", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let shown: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(shown["element_kind"]["value"], "media", "{shown}");
        let media = shown["media"].as_array().unwrap();
        assert_eq!(media.len(), 1, "the file is listed once: {shown}");
        assert!(media[0].as_str().unwrap().ends_with("Shot.jpg"), "{shown}");

        let out = run(&env, &args(&["element", "body", "Shot"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert_eq!(out.stdout, "![[Shot.jpg]]\n");
    }

    /// МТ10.3: the text of a media element is its embed, so a new text
    /// without the embed takes the media out of the element. That is refused
    /// until it is asked for deliberately; the file then stays in the space.
    #[test]
    fn set_body_without_the_embed_takes_the_media_out_only_when_asked() {
        let (dir, env, root) = fixture();
        let source = dir.path().join("shot.jpg");
        std::fs::write(&source, b"\xff\xd8\xff\xdbfake-jpeg-bytes").unwrap();
        let out = run(&env, &args(&["element", "create", "--title", "Shot", "--file", source.to_str().unwrap()]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let text = dir.path().join("words.md");
        std::fs::write(&text, "Only words now.\n").unwrap();
        let text = text.to_str().unwrap();

        let out = run(&env, &args(&["element", "set-body", "Shot", "--from", text]));
        assert_eq!(out.code, EXIT_USAGE, "{}", out.stderr);
        assert!(out.stderr.contains("Shot.jpg"), "{}", out.stderr);
        assert!(element_content(&root, "Shot").ends_with("![[Shot.jpg]]\n"));

        let out = run(&env, &args(&["element", "set-body", "Shot", "--from", text, "--allow-media-changes"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let content = element_content(&root, "Shot");
        assert!(content.ends_with("---\nOnly words now.\n"), "{content}");
        assert!(!content.contains("file:"), "{content}");
        assert!(root.join("Shot.jpg").is_file(), "the file stays in the space");
        let out = run(&env, &args(&["element", "Shot", "--json"]));
        let shown: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(shown["element_kind"]["value"], "article", "{shown}");
        assert_eq!(shown["media"], json!([]), "{shown}");
    }

    /// МТ11.8: an element created from the address of a YouTube video has the
    /// line of that video in its text; the tool downloads no cover.
    #[test]
    fn an_element_created_from_a_youtube_address_has_the_line_of_its_video() {
        let (_dir, env, root) = fixture();
        let out = run(
            &env,
            &args(&["element", "create", "--title", "Film", "--url", "https://youtu.be/E_Mqf-Guuik?t=10"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let content = element_content(&root, "Film");
        assert!(content.contains("url: https://youtu.be/E_Mqf-Guuik?t=10\n"), "{content}");
        assert!(
            content.ends_with("---\n# Film\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n"),
            "{content}"
        );
        assert!(!content.contains("thumbnail:"), "{content}");
        assert!(!content.contains("Mine Video Covers"), "{content}");
    }

    #[test]
    fn mutations_survive_a_concurrently_open_writable_index() {
        let (_dir, env, root) = fixture();
        let vault = resolve_space(&env, None).map_err(|e| e.message).unwrap();

        // Another process (the app) keeps a writable connection open the whole
        // time — the everyday scenario for a CLI run.
        let held = db::open_or_create(&vault.index_db_path()).unwrap();

        let out = run(
            &env,
            &args(&["element", "set", "Elements/plain", "title", "Kept open"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let out = run(
            &env,
            &args(&["element", "rename", "Elements/plain", "Busy Rename"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(root.join("Elements/Busy Rename.md").exists());

        // Now the other side holds an actual write transaction; the CLI must
        // wait it out (busy_timeout) instead of failing. The lock is released
        // from a background thread mid-wait.
        held.execute_batch("BEGIN IMMEDIATE; INSERT INTO channels (tag, title, position, created_at) VALUES ('held', 'held', 999, '2026-01-01T00:00:00Z');").unwrap();
        let held = std::sync::Mutex::new(held);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(std::time::Duration::from_millis(300));
                held.lock().unwrap().execute_batch("COMMIT;").unwrap();
            });
            let out = run(
                &env,
                &args(&["element", "rename", "Elements/Busy Rename", "After Lock"]),
            );
            assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        });
        assert!(root.join("Elements/After Lock.md").exists());
    }

    #[test]
    fn restore_resurrects_a_deleted_element() {
        let (_dir, env, root) = fixture();
        let before = element_content(&root, "Elements/plain");
        let out = run(&env, &args(&["element", "delete", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Elements/plain.md").exists());

        let out = run(&env, &args(&["restore", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert_eq!(element_content(&root, "Elements/plain"), before);
        // Back in the index too: the read side sees the element again.
        let out = run(&env, &args(&["element", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
    }

    /// The fixture laid out by an earlier Mine: its elements in the old
    /// folder, the layout pointing there.
    fn earlier_fixture() -> (tempfile::TempDir, CliEnv, PathBuf, VaultLayout) {
        use mine_core::legacy_names::{LEGACY_ELEMENTS_DIR, LEGACY_LAYOUT_ELEMENTS_KEY};
        let (dir, env, root) = fixture();
        std::fs::rename(root.join("Elements"), root.join(LEGACY_ELEMENTS_DIR)).unwrap();
        std::fs::write(
            root.join(".mine/layout.json"),
            format!(r#"{{"{LEGACY_LAYOUT_ELEMENTS_KEY}":"{LEGACY_ELEMENTS_DIR}","media":"Media","collections":"Collections"}}"#),
        )
        .unwrap();
        let vault = VaultLayout::with_derived_root(root.clone(), env.app_data_dir.join("vaults/testspace"));
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        crate::storage::reconcile::reconcile_vault(&conn, &vault).unwrap();
        (dir, env, root, vault)
    }

    fn move_folder(vault: &VaultLayout) {
        use crate::storage::element_folder::{hold_exclusive, move_locked, MoveChecks, MoveOutcome};
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let hold = hold_exclusive(vault).unwrap();
        let outcome = move_locked(&hold, vault, &conn, &MoveChecks { unsaved_edits: &|| false }).unwrap();
        assert!(matches!(outcome, MoveOutcome::Moved(_)), "{outcome:?}");
    }

    /// ЭН5.4, ЭН-Т22: a slug kept from before the folder of elements moved
    /// names the element in its new place, and `mine restore` of a backup
    /// made under it puts the text back into the moved element.
    #[test]
    fn a_slug_and_a_backup_of_the_old_folder_follow_the_move() {
        use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;
        let (_dir, env, root, vault) = earlier_fixture();
        let old = format!("{LEGACY_ELEMENTS_DIR}/plain");
        let before = element_content(&root, &old);
        let out = run(&env, &args(&["element", "set", &old, "title", "Changed"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);

        move_folder(&vault);

        let out = run(&env, &args(&["element", &old, "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let shown: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(shown["slug"], "Elements/plain");
        let out = run(&env, &args(&["restore", &old]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert_eq!(element_content(&root, "Elements/plain"), before);
        assert!(!root.join(LEGACY_ELEMENTS_DIR).exists());
    }

    /// ЭН7.5, ЭН-Т20: a write of the CLI that starts while the folder moves
    /// waits for the move and lands in the new folder; it never writes into
    /// the old one.
    #[test]
    fn a_cli_write_during_the_move_waits_and_lands_in_the_new_folder() {
        use crate::storage::element_folder::{hold_exclusive, move_locked, MoveChecks};
        use mine_core::legacy_names::LEGACY_ELEMENTS_DIR;
        let (_dir, env, root, vault) = earlier_fixture();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let hold = hold_exclusive(&vault).unwrap();
        let (sender, written) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let out = run(&env, &args(&["element", "create", "--title", "During the move"]));
            sender.send(()).unwrap();
            out
        });
        assert!(written.recv_timeout(std::time::Duration::from_millis(400)).is_err(), "the write waits for the move");
        move_locked(&hold, &vault, &conn, &MoveChecks { unsaved_edits: &|| false }).unwrap();
        drop(hold);
        let out = writer.join().unwrap();
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(root.join("Elements/During the move.md").is_file(), "{}", out.stdout);
        assert!(!root.join(LEGACY_ELEMENTS_DIR).exists());
    }

    #[test]
    fn structural_commands_emit_parseable_json() {
        let (_dir, env, _root) = fixture();
        let parse = |out: &CliOutput| -> serde_json::Value {
            assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
            serde_json::from_str(out.stdout.trim()).expect("valid JSON")
        };

        let v = parse(&run(
            &env,
            &args(&["element", "create", "--title", "Json Element", "--json"]),
        ));
        assert_eq!(v["contract"], 2);
        let created = v["created"].as_str().unwrap().to_string();

        let v = parse(&run(
            &env,
            &args(&["element", "rename", &created, "Json Element 2", "--json"]),
        ));
        let renamed_to = v["to"].as_str().unwrap().to_string();

        let v = parse(&run(
            &env,
            &args(&["element", "delete", &renamed_to, "--dry-run", "--json"]),
        ));
        assert_eq!(v["applied"], false);
        let v = parse(&run(
            &env,
            &args(&["element", "delete", &renamed_to, "--json"]),
        ));
        assert_eq!(v["deleted"], true);

        let v = parse(&run(
            &env,
            &args(&["collection", "create", "Json Shelf", "--json"]),
        ));
        assert_eq!(v["created"], "Json Shelf");
        let v = parse(&run(
            &env,
            &args(&[
                "collection",
                "rename",
                "Json Shelf",
                "Json Shelf 2",
                "--json",
            ]),
        ));
        assert_eq!(v["to"], "Json Shelf 2");
        let v = parse(&run(
            &env,
            &args(&["collection", "delete", "Json Shelf 2", "--json"]),
        ));
        assert_eq!(v["deleted"], true);
    }

    #[test]
    fn structural_error_paths_fail_without_side_effects() {
        let (_dir, env, root) = fixture();
        let sunset_before = element_content(&root, "Elements/sunset");

        // Rename onto an occupied name.
        let out = run(&env, &args(&["element", "rename", "Elements/plain", "sunset"]));
        assert_ne!(out.code, EXIT_OK, "occupied rename must fail");
        assert!(root.join("Elements/plain.md").exists());

        // Structural commands aimed at a missing element.
        let out = run(&env, &args(&["element", "delete", "Elements/ghost"]));
        assert_ne!(out.code, EXIT_OK);
        let out = run(&env, &args(&["element", "rename", "Elements/ghost", "anything"]));
        assert_ne!(out.code, EXIT_OK);
        let out = run(&env, &args(&["merge", "Elements/sunset", "Elements/ghost"]));
        assert_ne!(out.code, EXIT_OK);
        assert_eq!(
            element_content(&root, "Elements/sunset"),
            sunset_before,
            "failed merge left sources alone"
        );

        // Duplicate collection.
        let out = run(&env, &args(&["collection", "create", "Dup"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let out = run(&env, &args(&["collection", "create", "Dup"]));
        assert_ne!(out.code, EXIT_OK, "duplicate collection must fail");
    }

    #[test]
    fn space_flag_routes_mutations_to_the_chosen_space() {
        let (dir, env, root) = fixture();
        // A second known space with its own element and index.
        let second_root = dir.path().join("Second");
        std::fs::create_dir_all(second_root.join(".mine")).unwrap();
        std::fs::write(second_root.join(".mine/vault-id"), "secondspace").unwrap();
        std::fs::write(
            second_root.join("note.md"),
            "---\nsaved_at: 2026-02-01T00:00:00Z\n---\nSecond space note.",
        )
        .unwrap();
        let derived = env.app_data_dir.join("vaults/secondspace");
        std::fs::create_dir_all(&derived).unwrap();
        let vault = VaultLayout::with_derived_root(second_root.clone(), derived);
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        let content = std::fs::read_to_string(second_root.join("note.md")).unwrap();
        let parsed = crate::domain::element::parse_markdown_document(
            "note",
            &content,
            DateTime::new("2026-02-01T00:00:00Z").unwrap(),
        )
        .unwrap();
        crate::storage::index::upsert_element(&conn, &parsed.element, None).unwrap();
        drop(conn);
        std::fs::write(
            env.app_data_dir.join("config.json"),
            serde_json::to_string(&json!({
                "vault_path": root,
                "known_vaults": [root.clone(), second_root.clone()],
            }))
            .unwrap(),
        )
        .unwrap();

        let out = run(
            &env,
            &args(&[
                "element",
                "set",
                "note",
                "title",
                "Routed",
                "--space",
                second_root.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(std::fs::read_to_string(second_root.join("note.md"))
            .unwrap()
            .contains("title: Routed"));
        // The active space is untouched.
        assert!(!element_content(&root, "Elements/plain").contains("Routed"));
    }

    #[test]
    fn collection_lifecycle_create_rename_delete() {
        let (_dir, env, root) = fixture();
        let out = run(&env, &args(&["collection", "create", "Reading"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let page = std::fs::read_to_string(root.join("Reading.md")).unwrap();
        assert!(
            page.contains("type: channel"),
            "collection page keeps its type"
        );

        let out = run(
            &env,
            &args(&["collection", "rename", "Reading", "Reading List"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Reading.md").exists());
        assert!(root.join("Reading List.md").exists());

        // Membership follows the rename inside element front matter.
        let out = run(&env, &args(&["connect", "Elements/plain", "Reading List"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let out = run(
            &env,
            &args(&["collection", "rename", "Reading List", "Shelf"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(element_content(&root, "Elements/plain").contains("[[Shelf]]"));

        let out = run(&env, &args(&["collection", "delete", "Shelf"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(!root.join("Shelf.md").exists());
    }

    #[test]
    fn merges_two_elements_into_the_first() {
        let (_dir, env, root) = fixture();
        let out = run(
            &env,
            &args(&["merge", "Elements/sunset", "Elements/plain", "--json"]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let parsed: serde_json::Value = serde_json::from_str(out.stdout.trim()).unwrap();
        let merged_slug = parsed["merged"].as_str().unwrap();
        // The merged element takes the name of the first element, in the
        // folder of new elements; both sources go (SPEC_ELEMENT_MERGE.md,
        // «Filename / Slug»).
        assert_eq!(merged_slug, "sunset");
        assert!(!root.join("Elements/sunset.md").exists());
        assert!(!root.join("Elements/plain.md").exists());
        let merged = element_content(&root, merged_slug);
        assert!(merged.contains("A sunset over the bay."));
        assert!(merged.contains("Notes about typography."));
    }

    #[test]
    fn refuses_unknown_and_managed_fields() {
        let (_dir, env, _root) = fixture();
        for field in ["type", "saved_at", "file", "Mine Collections", "custom"] {
            let out = run(&env, &args(&["element", "set", "Elements/sunset", field, "x"]));
            assert_eq!(out.code, EXIT_USAGE, "{field} must be refused");
        }
    }

    #[test]
    fn set_body_keeps_front_matter_and_guards_embeds() {
        let (_dir, env, root) = fixture();
        std::fs::write(
            root.join("Elements/gallery.md"),
            "---\nsaved_at: 2026-01-03T00:00:00Z\n---\nA line.\n\n![[a.jpg]]\n",
        )
        .unwrap();

        // Losing the embed is refused…
        let out = run(
            &env,
            &args(&["element", "set-body", "Elements/gallery", "--from", "/dev/null"]),
        );
        assert_eq!(out.code, EXIT_USAGE);
        assert!(out.stderr.contains("a.jpg"));

        // …a rewrite that keeps it goes through, front matter untouched.
        let body = root.join("new-body.md");
        std::fs::write(&body, "Перевод строки.\n\n![[a.jpg]]\n").unwrap();
        let out = run(
            &env,
            &args(&[
                "element",
                "set-body",
                "Elements/gallery",
                "--from",
                body.to_str().unwrap(),
            ]),
        );
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let after = element_content(&root, "Elements/gallery");
        assert!(after.starts_with("---\nsaved_at: 2026-01-03T00:00:00Z\n---\n"));
        assert!(after.contains("Перевод строки."));
        assert!(after.contains("![[a.jpg]]"));
    }

    #[test]
    fn dry_run_changes_nothing() {
        let (_dir, env, root) = fixture();
        let before = element_content(&root, "Elements/sunset");
        let out = run(
            &env,
            &args(&["element", "set", "Elements/sunset", "title", "X", "--dry-run"]),
        );
        assert_eq!(out.code, EXIT_OK);
        assert!(out.stdout.contains("would apply"));
        assert_eq!(element_content(&root, "Elements/sunset"), before);
    }

    /// Every file of the space with its bytes, `.mine` aside.
    fn space_snapshot(root: &std::path::Path) -> Vec<(String, Vec<u8>)> {
        let vault = VaultLayout::new(root.to_path_buf());
        let mut paths = crate::storage::files::scan_vault_file_paths(&vault).unwrap();
        paths.sort();
        paths
            .into_iter()
            .map(|path| {
                let bytes = std::fs::read(root.join(&path)).unwrap();
                (path, bytes)
            })
            .collect()
    }

    /// К1, К2, К7, К8, К9 (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md) through the
    /// CLI: a name an element links without a page is no collection. Reads do not
    /// show it, `connect`, `element create --collection` and
    /// `elements --collection` refuse it with code 4 and write nothing, and
    /// `disconnect` takes the link off.
    /// SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1 (10.10.2026): with the app
    /// closed nothing drops the index row of a page sent to the Trash. The
    /// row is no page: a connect to it refuses before any write, and
    /// `collection create` takes the name again.
    #[test]
    fn a_collection_whose_page_left_with_the_app_closed_is_no_collection_for_writes() {
        let (_dir, env, root) = fixture();
        let out = run(&env, &args(&["collection", "create", "Reading"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        std::fs::remove_file(root.join("Reading.md")).unwrap();
        let before = space_snapshot(&root);

        let out = run(&env, &args(&["connect", "Elements/plain", "Reading"]));
        assert_eq!(out.code, EXIT_NOT_FOUND, "{}", out.stderr);
        let out = run(
            &env,
            &args(&["element", "create", "--title", "Into the Trash", "--collection", "Reading"]),
        );
        assert_eq!(out.code, EXIT_NOT_FOUND, "{}", out.stderr);
        assert_eq!(space_snapshot(&root), before);

        let out = run(&env, &args(&["collection", "create", "Reading"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(out.stdout.contains("created collection Reading\n"), "{}", out.stdout);
        let page = std::fs::read_to_string(root.join("Reading.md")).unwrap();
        assert!(page.contains("type: channel"), "{page}");
        let out = run(&env, &args(&["collection", "create", "Reading"]));
        assert_ne!(out.code, EXIT_OK, "a page that is there keeps its name");
    }

    #[test]
    fn a_name_without_a_page_is_no_collection_for_the_cli() {
        let (_dir, env, root) = fixture();
        let loose = "---\nsaved_at: 2026-01-03T00:00:00Z\nMine Collections:\n  - \"[[Pageless]]\"\n  - \"[[Nature]]\"\n---\nA loose note.";
        std::fs::write(root.join("Elements/loose.md"), loose).unwrap();
        {
            let vault = resolve_space(&env, None).map_err(|error| error.message).unwrap();
            let conn = db::open_or_create(&vault.index_db_path()).unwrap();
            let parsed = crate::domain::element::parse_markdown_document(
                "Elements/loose",
                loose,
                DateTime::new("2026-01-03T00:00:00Z").unwrap(),
            )
            .unwrap();
            crate::storage::index::upsert_element(&conn, &parsed.element, None).unwrap();
        }
        let refusal = "no collection \"Pageless\": its page does not exist; create it with mine collection create";
        let before = space_snapshot(&root);

        let out = run(&env, &args(&["connect", "Elements/plain", "Pageless"]));
        assert_eq!(out.code, EXIT_NOT_FOUND, "{}", out.stderr);
        assert!(out.stderr.contains(refusal), "{}", out.stderr);

        let out = run(&env, &args(&["elements", "--collection", "Pageless"]));
        assert_eq!(out.code, EXIT_NOT_FOUND, "{}", out.stdout);
        assert!(out.stderr.contains(refusal), "{}", out.stderr);

        let out = run(
            &env,
            &args(&["element", "create", "--title", "Into nowhere", "--collection", "Pageless"]),
        );
        assert_eq!(out.code, EXIT_NOT_FOUND, "{}", out.stderr);
        assert!(out.stderr.contains(refusal), "{}", out.stderr);
        assert_eq!(space_snapshot(&root), before, "a refused command wrote a file");

        let out = run(&env, &args(&["collections", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["collections"], json!([{ "name": "Nature", "count": 2 }]));

        let out = run(&env, &args(&["element", "Elements/loose", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["collections"], json!(["Nature"]));
        let out = run(&env, &args(&["element", "Elements/loose"]));
        assert!(!out.stdout.contains("Pageless"), "{}", out.stdout);

        let out = run(&env, &args(&["disconnect", "Elements/loose", "Pageless"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let after = element_content(&root, "Elements/loose");
        assert!(!after.contains("Pageless"), "{after}");
        assert!(after.contains("[[Nature]]"), "{after}");
    }

    /// К1: an empty collection page is a collection with a count of 0.
    #[test]
    fn an_empty_collection_page_is_listed_with_zero() {
        let (_dir, env, _root) = fixture();
        let out = run(&env, &args(&["collection", "create", "Empty shelf"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);

        let out = run(&env, &args(&["collections", "--json"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(
            value["collections"],
            json!([{ "name": "Nature", "count": 1 }, { "name": "Empty shelf", "count": 0 }])
        );
        let out = run(&env, &args(&["elements", "--collection", "Empty shelf"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        assert!(out.stdout.contains("no elements in this collection"));
    }

    #[test]
    fn connect_disconnect_and_restore_round_trip() {
        let (_dir, env, root) = fixture();
        let before = element_content(&root, "Elements/plain");

        let out = run(&env, &args(&["connect", "Elements/plain", "Nature"]));
        assert_eq!(out.code, EXIT_OK, "{}", out.stderr);
        let connected = element_content(&root, "Elements/plain");
        assert!(connected.contains("Mine Collections"));
        assert!(connected.contains("[[Nature]]"));

        let out = run(&env, &args(&["restore", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK);
        assert_eq!(element_content(&root, "Elements/plain"), before);

        // The swap keeps one level in the other direction too.
        let out = run(&env, &args(&["restore", "Elements/plain"]));
        assert_eq!(out.code, EXIT_OK);
        assert_eq!(element_content(&root, "Elements/plain"), connected);
    }

    #[test]
    fn refuses_field_edits_on_a_foreign_note() {
        // A note without front matter keeps its shape: the CLI does not
        // invent metadata elements inside other people's files.
        let (_dir, env, root) = fixture();
        std::fs::write(root.join("Elements/foreign.md"), "Just an Obsidian note.\n").unwrap();
        let out = run(&env, &args(&["element", "set", "Elements/foreign", "title", "X"]));
        assert_eq!(out.code, EXIT_USAGE);
        assert!(out.stderr.contains("no front matter"));
    }
}

/// SPEC_DEEP_AUDIT.md, Е1 (Н1, Н2): the CLI and the MCP change notes the way
/// the app reads them, on real files in a disposable space.
#[cfg(test)]
pub(crate) mod source_fidelity_tests {
    use super::tests::*;
    use super::*;

    pub(crate) fn read(root: &std::path::Path, slug: &str) -> String {
        std::fs::read_to_string(root.join(format!("{slug}.md"))).unwrap()
    }

    pub(crate) fn write(root: &std::path::Path, slug: &str, text: &str) {
        let path = root.join(format!("{slug}.md"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// The note as the app reads it.
    pub(crate) fn parsed(root: &std::path::Path, slug: &str) -> crate::domain::element::ParsedElementFile {
        crate::domain::element::parse_markdown_document(
            slug,
            &read(root, slug),
            DateTime::new("1999-01-01T00:00:00Z").unwrap(),
        )
        .unwrap()
    }

    fn body_file(dir: &tempfile::TempDir, text: &str) -> String {
        let path = dir.path().join(format!("body-{}.md", text.len()));
        std::fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn ok(out: &CliOutput) {
        assert_eq!(out.code, EXIT_OK, "stdout: {} stderr: {}", out.stdout, out.stderr);
    }

    /// The index of the fixture space, opened for a look.
    fn index(env: &CliEnv) -> rusqlite::Connection {
        let vault = resolve_space(env, None).map_err(|error| error.message).unwrap();
        db::open_or_create(&vault.index_db_path()).unwrap()
    }

    // ── Е1.1: one frontmatter boundary ──────────────────────────────────────

    #[test]
    fn set_body_keeps_a_crlf_front_matter() {
        let (dir, env, root) = fixture();
        write(&root, "Elements/crlf", "---\r\nsaved_at: 2026-01-03T00:00:00Z\r\nauthor: Ann\r\n---\r\nOld body\r\n");

        let out = run(&env, &args(&["element", "set-body", "Elements/crlf", "--from", &body_file(&dir, "New body\n")]));

        ok(&out);
        assert_eq!(
            read(&root, "Elements/crlf"),
            "---\r\nsaved_at: 2026-01-03T00:00:00Z\r\nauthor: Ann\r\n---\r\nNew body\n"
        );
        let note = parsed(&root, "Elements/crlf");
        assert_eq!(note.element.frontmatter.author.as_deref(), Some("Ann"));
        assert_eq!(note.element.body, "New body\n");
    }

    #[test]
    fn set_body_starts_on_its_own_line_after_a_closing_fence_without_a_line_break() {
        let (dir, env, root) = fixture();
        write(&root, "Elements/bare", "---\nsaved_at: 2026-01-03T00:00:00Z\n---");

        let out = run(&env, &args(&["element", "set-body", "Elements/bare", "--from", &body_file(&dir, "Body\n")]));

        ok(&out);
        assert_eq!(read(&root, "Elements/bare"), "---\nsaved_at: 2026-01-03T00:00:00Z\n---\nBody\n");
        assert_eq!(parsed(&root, "Elements/bare").element.body, "Body\n");
    }

    #[test]
    fn an_empty_front_matter_is_found_and_a_rule_in_the_body_stays_body() {
        let (dir, env, root) = fixture();
        let note = "---\n---\nIntro\n---\nMore\n";
        write(&root, "Elements/empty", note);

        let out = run(&env, &args(&["element", "set", "Elements/empty", "author", "Ann"]));
        ok(&out);
        assert_eq!(read(&root, "Elements/empty"), "---\nauthor: Ann\n---\nIntro\n---\nMore\n");

        write(&root, "Elements/empty", note);
        let out = run(&env, &args(&["element", "set-body", "Elements/empty", "--from", &body_file(&dir, "New\n")]));
        ok(&out);
        assert_eq!(read(&root, "Elements/empty"), "---\n---\nNew\n");

        write(&root, "Elements/empty", note);
        let out = run(&env, &args(&["element", "body", "Elements/empty"]));
        ok(&out);
        assert_eq!(out.stdout, "Intro\n---\nMore\n");
    }

    // ── Е1.2: a key with its continuation lines ─────────────────────────────

    pub(crate) const MULTILINE: &str = "---\nsaved_at: 2026-01-03T00:00:00Z\ndescription: |\n  First line\n  Second line\nauthor: Ann\n---\nBody\n";

    #[test]
    fn set_replaces_a_block_scalar_whole() {
        let (_dir, env, root) = fixture();
        write(&root, "Elements/multi", MULTILINE);

        let out = run(&env, &args(&["element", "set", "Elements/multi", "description", "Short"]));

        ok(&out);
        let note = parsed(&root, "Elements/multi");
        assert_eq!(note.element.frontmatter.description.as_deref(), Some("Short"));
        assert_eq!(note.element.frontmatter.author.as_deref(), Some("Ann"));
        assert_eq!(note.element.frontmatter.saved_at.as_str(), "2026-01-03T00:00:00Z");
        assert_eq!(note.element.body, "Body\n");
        assert!(!read(&root, "Elements/multi").contains("First line"));
    }

    #[test]
    fn unset_takes_a_folded_value_with_its_lines() {
        let (_dir, env, root) = fixture();
        write(
            &root,
            "Elements/folded",
            "---\nsaved_at: 2026-01-03T00:00:00Z\ndescription: >\n  folded\n  text\nauthor: Ann\n---\nBody\n",
        );

        let out = run(&env, &args(&["element", "unset", "Elements/folded", "description"]));

        ok(&out);
        assert_eq!(
            read(&root, "Elements/folded"),
            "---\nsaved_at: 2026-01-03T00:00:00Z\nauthor: Ann\n---\nBody\n"
        );
    }

    #[test]
    fn a_value_with_line_breaks_reads_back_as_written() {
        let (_dir, env, root) = fixture();
        write(&root, "Elements/multi", MULTILINE);

        let value = "Line one\nLine two: \"quoted\"\n";
        let out = run(&env, &args(&["element", "set", "Elements/multi", "description", value]));

        ok(&out);
        let note = parsed(&root, "Elements/multi");
        assert_eq!(note.origin, "partial_frontmatter");
        assert_eq!(note.element.frontmatter.description.as_deref(), Some(value));
        assert_eq!(note.element.frontmatter.author.as_deref(), Some("Ann"));
    }

    // ── Е1.6: a collection page stays a collection ──────────────────────────

    #[test]
    fn element_set_on_a_collection_page_keeps_it_a_collection() {
        let (_dir, env, _root) = fixture();

        let out = run(&env, &args(&["element", "set", "Collections/Nature", "description", "Wild things"]));

        ok(&out);
        let conn = index(&env);
        let as_element: i64 = conn
            .query_row("SELECT COUNT(*) FROM elements WHERE slug = 'Collections/Nature'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(as_element, 0, "the page was indexed as an element");
        let description: Option<String> = conn
            .query_row("SELECT description FROM channels WHERE tag = 'Nature'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(description.as_deref(), Some("Wild things"));
    }

    // ── Е1.9: writes and restore check the file they read ───────────────────

    #[test]
    fn restore_refuses_an_element_edited_after_the_cli_wrote_it() {
        let (_dir, env, root) = fixture();
        ok(&run(&env, &args(&["element", "set", "Elements/plain", "author", "Ann"])));
        let edited = "---\nsaved_at: 2026-01-02T00:00:00Z\nauthor: Ann\n---\nEdited in Obsidian.\n";
        write(&root, "Elements/plain", edited);

        let out = run(&env, &args(&["restore", "Elements/plain"]));

        assert_ne!(out.code, EXIT_OK, "{}", out.stdout);
        assert_eq!(read(&root, "Elements/plain"), edited);
    }

    #[test]
    fn restore_never_puts_a_backup_over_another_element_that_took_the_name() {
        let (_dir, env, root) = fixture();
        ok(&run(&env, &args(&["element", "set", "Elements/plain", "author", "Ann"])));
        ok(&run(&env, &args(&["element", "rename", "Elements/plain", "Typography"])));
        let other = "---\nsaved_at: 2026-02-01T00:00:00Z\n---\nAnother element under the old name.\n";
        write(&root, "Elements/plain", other);

        let out = run(&env, &args(&["restore", "Elements/plain"]));

        assert_ne!(out.code, EXIT_OK, "{}", out.stdout);
        assert_eq!(read(&root, "Elements/plain"), other);
    }

    // ── Е1.3: deleting a collection takes its links off ─────────────────────

    #[test]
    fn deleting_a_collection_takes_its_links_off_and_a_new_page_starts_empty() {
        let (_dir, env, root) = fixture();

        let out = run(&env, &args(&["collection", "delete", "Nature"]));

        ok(&out);
        assert!(!root.join("Collections/Nature.md").exists());
        let sunset = read(&root, "Elements/sunset");
        assert!(!sunset.contains("Nature"), "{sunset}");
        assert_eq!(parsed(&root, "Elements/sunset").element.body, "A sunset over the bay.");

        ok(&run(&env, &args(&["collection", "create", "Nature"])));
        let out = run(&env, &args(&["elements", "--collection", "Nature"]));
        ok(&out);
        assert!(!out.stdout.contains("Elements/sunset"), "{}", out.stdout);
    }

    // ── Е1.4: renaming a collection finds every member and every link ───────

    #[test]
    fn renaming_a_collection_finds_members_the_index_missed_and_rewrites_links() {
        let (_dir, env, root) = fixture();
        // Written with the app closed: on disk, not in the index.
        write(
            &root,
            "Elements/fresh",
            "---\nsaved_at: 2026-01-05T00:00:00Z\nMine Collections:\n  - \"[[Nature]]\"\n---\nFresh.\n",
        );
        write(
            &root,
            "Elements/notes",
            "---\nsaved_at: 2026-01-05T00:00:00Z\nMine Related Notes:\n  - \"[[Nature]]\"\n---\nSee [[Nature]] and [[Nature|the shelf]].\n",
        );

        let out = run(&env, &args(&["collection", "rename", "Nature", "Wild"]));

        ok(&out);
        assert!(root.join("Collections/Wild.md").exists());
        assert_eq!(parsed(&root, "Elements/fresh").element.frontmatter.tags, vec!["Wild"]);
        assert_eq!(parsed(&root, "Elements/sunset").element.frontmatter.tags, vec!["Wild"]);
        let notes = parsed(&root, "Elements/notes");
        assert_eq!(notes.element.frontmatter.related_notes, vec!["Wild"]);
        assert_eq!(notes.element.body, "See [[Wild]] and [[Wild|the shelf]].\n");
        let out = run(&env, &args(&["collections", "--json"]));
        ok(&out);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["collections"], json!([{ "name": "Wild", "count": 2 }]));
    }

    /// К4: `mine disconnect` (and MCP `disconnect`, which runs it) takes off a
    /// link that names the collection with its page's folder; `connect` adds
    /// no second link to such an element.
    #[test]
    fn disconnect_takes_off_a_link_with_the_page_folder() {
        let (_dir, env, root) = fixture();
        std::fs::write(
            root.join("Elements/folder.md"),
            "---\nsaved_at: 2026-01-03T00:00:00Z\nMine Collections:\n  - \"[[Collections/Nature]]\"\n---\nBody",
        )
        .unwrap();

        ok(&run(&env, &args(&["connect", "Elements/folder", "Nature"])));
        assert_eq!(parsed(&root, "Elements/folder").element.frontmatter.tags, vec!["Collections/Nature"]);
        ok(&run(&env, &args(&["disconnect", "Elements/folder", "Nature"])));
        assert!(parsed(&root, "Elements/folder").element.frontmatter.tags.is_empty());
    }

    // ── Е1.5: renaming a collection page renames the collection ─────────────

    #[test]
    fn element_rename_of_a_collection_page_renames_the_collection() {
        let (_dir, env, root) = fixture();

        let out = run(&env, &args(&["element", "rename", "Collections/Nature", "Wild"]));

        ok(&out);
        assert!(!root.join("Collections/Nature.md").exists());
        assert!(root.join("Collections/Wild.md").exists());
        assert_eq!(parsed(&root, "Elements/sunset").element.frontmatter.tags, vec!["Wild"]);
        let out = run(&env, &args(&["collections", "--json"]));
        ok(&out);
        let value: serde_json::Value = serde_json::from_str(&out.stdout).unwrap();
        assert_eq!(value["collections"], json!([{ "name": "Wild", "count": 1 }]));
    }
}
