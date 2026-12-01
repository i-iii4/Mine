use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::{Duration, Instant};

#[cfg(not(test))]
use anyhow::Context;
use anyhow::Result;
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

#[cfg(not(test))]
use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

#[cfg(not(test))]
use fastembed::{EmbeddingModel, InitOptions, TextEmbedding};

use crate::storage::element_queries::{
    collection_membership_join_sql, grid_row_columns_sql, grid_rows_by_slug, FeedOrder,
};
use crate::storage::index::{
    light_element_from_row, LightElement, SearchMatch, SearchMatchField, SearchMatchKind,
    SearchTextRange, LIGHT_ELEMENT_BODY_PREVIEW_CHARS,
};

const SEARCH_EMBEDDING_MODEL_ID: &str = "intfloat/multilingual-e5-small";
#[cfg(not(test))]
const SEARCH_EMBEDDING_DIM: usize = 384;
const SEARCH_EMBEDDING_BATCH: usize = 32;
const SEMANTIC_CANDIDATE_LIMIT: usize = 200;
const SEARCH_MIN_QUERY_CHARS: usize = 2;
const SEMANTIC_MIN_QUERY_CHARS: usize = 3;
const SEMANTIC_MIN_SCORE: f32 = 0.58;
const TITLE_MATCH_WEIGHT: f64 = 8.0;
const DESCRIPTION_MATCH_WEIGHT: f64 = 3.0;
const AUTHOR_MATCH_WEIGHT: f64 = 3.0;
const BODY_MATCH_WEIGHT: f64 = 1.0;
const URL_MATCH_WEIGHT: f64 = 1.0;
const DEFAULT_EXCERPT_BEFORE_CHARS: usize = 90;
const DEFAULT_EXCERPT_AFTER_CHARS: usize = 150;
const DESCRIPTION_EXCERPT_BEFORE_CHARS: usize = 80;
const DESCRIPTION_EXCERPT_AFTER_CHARS: usize = 140;
const BODY_CHUNK_TARGET_CHARS: usize = 900;
const BODY_CHUNK_OVERLAP_CHARS: usize = 120;
/// The shortest word, of a query or of a text, the typo-tolerant search
/// looks at: the dictionary holds the words from this length on.
const FUZZY_MIN_WORD_CHARS: usize = 4;
/// The longest word the dictionary holds, in bytes: the longest token an
/// FTS5 index keeps whole.
const INDEXED_WORD_MAX_BYTES: usize = 32_768;
/// How many documents one transaction of a sync outside a caller's
/// transaction writes, so a rebuild never holds the index's write lock for
/// its whole length.
const SYNC_BATCH_DOCUMENTS: usize = 200;
/// How many threads build the matches of the elements the lexical search kept
/// ([`build_search_matches`]): four cut the 70 ms the matches of 400 long
/// articles take on one thread to under 20.
const MATCH_WORKERS: usize = 4;
/// The least text, in bytes, whose matches are built on threads: below it
/// one thread is done within a millisecond or two, and starting the threads
/// would cost as much as they save.
const MATCH_PARALLEL_MIN_BYTES: usize = 256 * 1024;
/// How many dictionary words one FTS query of the typo-tolerant search asks
/// for.
const FUZZY_WORDS_PER_QUERY: usize = 200;
/// How many elements the typo-tolerant search reads between two looks at
/// whether it is still wanted.
const FUZZY_ELEMENTS_PER_CHECK: usize = 256;
/// The word that marks, in `search_metadata_terms`, a chunk whose text
/// changes byte lengths when lowercased: `first_match_range` takes offsets
/// from the lowercased text and tests the word boundary in the original, so
/// its answer there does not follow from the chunk's words, and every query
/// asks for such chunks. No word is this one: `§` is no letter or digit.
const UNALIGNED_CASE_TERM: &str = "§";
/// The stamp of an element, in SQL over its `elements` row aliased `b`: the fields
/// its search document is built from, the body by its hash.
const ELEMENT_STAMP_SQL: &str = "b.slug || char(31) || ifnull(b.description, '') || char(31)      || ifnull(b.author, '') || char(31) || ifnull(b.url, '') || char(31)      || ifnull(b.body_hash, '')";

/// The join that narrows a search to the members of the route's collection
/// (`page.tag = ?`): a link whose name has no collection page is no membership
/// (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К9).
fn collection_route_join_sql() -> String {
    format!(
        " INNER JOIN element_tags bt ON bt.element_id = b.id {}",
        collection_membership_join_sql("bt", "page")
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchNeedle {
    term: String,
    kind: SearchMatchKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchTermGroup {
    needles: Vec<SearchNeedle>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchPlan {
    literal_query: String,
    literal_terms: Vec<String>,
    groups: Vec<SearchTermGroup>,
}

#[derive(Debug, Clone)]
struct SearchDocumentRow {
    element_id: i64,
    slug: String,
    description: Option<String>,
    author: Option<String>,
    url: Option<String>,
    body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchDocument {
    element_id: i64,
    slug: String,
    document_hash: String,
    chunks: Vec<SearchChunk>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchChunk {
    element_id: i64,
    slug: String,
    field: SearchMatchField,
    chunk_index: usize,
    text: String,
    start_char: usize,
    end_char: usize,
    text_hash: String,
}

#[derive(Debug, Clone)]
struct SemanticCandidate {
    slug: String,
    chunk_id: i64,
    text: String,
    similarity: f32,
}

/// An element found through a chunk: by its author or address, or by a typo.
#[derive(Debug, Clone)]
struct FuzzyCandidate {
    slug: String,
    search_match: SearchMatch,
    /// `saved_at` of the element when the chunk's element is in the index under
    /// the chunk's `slug`: its row is then read only if the element is on the
    /// page returned. `None` when the chunk's document lags behind a rename;
    /// the element is then looked up by `slug` before ranking, as before.
    saved_at: Option<String>,
}

/// An element of the answer before the page is cut: what orders it, and its row
/// or the match its row gets once read.
#[derive(Debug, Clone)]
struct RankedElement {
    slug: String,
    saved_at: String,
    rank_score: f64,
    lexical: bool,
    row: RankedRow,
}

#[derive(Debug, Clone)]
enum RankedRow {
    /// The element's row, read.
    Read(Box<LightElement>),
    /// An element known to be in the index: only the elements of the page returned
    /// have their rows read (SPEC_SEARCH.md, Performance Contract).
    Unread(SearchMatch),
}

impl RankedElement {
    fn read(element: LightElement, rank_score: f64, lexical: bool) -> Self {
        Self {
            slug: element.slug.clone(),
            saved_at: element.saved_at.clone(),
            rank_score,
            lexical,
            row: RankedRow::Read(Box::new(element)),
        }
    }

    /// The element's row with its match; `None` if the element left the index
    /// since it was found, which only a search outside a snapshot can meet.
    fn into_element(self, conn: &Connection) -> Result<Option<LightElement>> {
        match self.row {
            RankedRow::Read(element) => Ok(Some(*element)),
            RankedRow::Unread(search_match) => {
                Ok(load_light_element_by_slug(conn, &self.slug)?.map(|mut element| {
                    element.search_match = Some(search_match);
                    element
                }))
            }
        }
    }
}

/// How many prepared statements a search connection keeps. A search and a
/// sync of the documents run about twenty different statements between them;
/// the default of 16 would prepare some of them again on every search.
const SEARCH_STATEMENT_CACHE: usize = 64;

/// Open the connection a space searches by (SPEC_SEARCH.md, «Соединение
/// поиска»): a read-write connection, its schema checked here once, that
/// keeps the statements of a search prepared.
///
/// # Errors
/// The index cannot be opened or its schema is not the current one.
pub fn open_search_connection(index: &std::path::Path) -> Result<Connection> {
    let conn = crate::storage::db::open_or_create(index)?;
    conn.set_prepared_statement_cache_capacity(SEARCH_STATEMENT_CACHE);
    Ok(conn)
}

/// A step of one search, for its timing line (SPEC_SEARCH.md, «Замер
/// шагов»).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchStep {
    /// Before the search: the index brought up to the files, and the wait
    /// for a thread to search on.
    Fresh,
    /// The wait for the space's search connection.
    Wait,
    /// The connection opened, with its schema check.
    Open,
    /// The search documents brought up to the elements.
    Sync,
    /// A query of one character: the file names.
    Names,
    /// The words in `elements_fts` and the matches of the elements found.
    Lexical,
    /// The authors and the addresses.
    Metadata,
    /// The typo-tolerant search.
    Fuzzy,
    /// The search by meaning.
    Semantic,
    /// The candidates fused, ordered, and the page's rows.
    Fuse,
}

impl SearchStep {
    /// The step's name in the timing line.
    pub fn name(self) -> &'static str {
        match self {
            Self::Fresh => "fresh",
            Self::Wait => "wait",
            Self::Open => "open",
            Self::Sync => "sync",
            Self::Names => "names",
            Self::Lexical => "lexical",
            Self::Metadata => "metadata",
            Self::Fuzzy => "fuzzy",
            Self::Semantic => "semantic",
            Self::Fuse => "fuse",
        }
    }
}

/// The search was stopped: a newer search of the same tab took its place
/// (SPEC_SEARCH.md, «Отмена устаревшего запроса»).
#[derive(Debug, thiserror::Error)]
#[error("the search was superseded by a newer one")]
pub struct SearchSuperseded;

/// What its caller follows one search with: whether the search is still
/// wanted, and how long each of its steps took.
pub struct SearchRun<'a> {
    superseded: Option<&'a dyn Fn() -> bool>,
    steps: Vec<(SearchStep, Duration)>,
    terms: usize,
}

impl<'a> SearchRun<'a> {
    /// A search that stops between its steps once `superseded` says so.
    pub fn new(superseded: &'a dyn Fn() -> bool) -> Self {
        Self {
            superseded: Some(superseded),
            steps: Vec::new(),
            terms: 0,
        }
    }

    /// A search nobody stops.
    pub fn unobserved() -> SearchRun<'static> {
        SearchRun {
            superseded: None,
            steps: Vec::new(),
            terms: 0,
        }
    }

    /// Stop here if a newer search took this one's place.
    ///
    /// # Errors
    /// [`SearchSuperseded`] once the search is no longer wanted.
    pub fn check(&self) -> Result<()> {
        if self.superseded.is_some_and(|superseded| superseded()) {
            return Err(SearchSuperseded.into());
        }
        Ok(())
    }

    /// Run `work` as `step` unless the search is no longer wanted, and add
    /// its time. `work` gets the run to look again inside a long step.
    ///
    /// # Errors
    /// [`SearchSuperseded`], or the error of `work`.
    pub fn step<T>(&mut self, step: SearchStep, work: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.check()?;
        let started = Instant::now();
        let outcome = work(self);
        self.add(step, started.elapsed());
        outcome
    }

    /// Add `took` to `step`; a step run twice adds up.
    pub fn add(&mut self, step: SearchStep, took: Duration) {
        match self.steps.iter_mut().find(|(known, _)| *known == step) {
            Some((_, total)) => *total += took,
            None => self.steps.push((step, took)),
        }
    }

    /// The steps run so far, in the order they first ran.
    pub fn steps(&self) -> &[(SearchStep, Duration)] {
        &self.steps
    }

    /// How many meaningful words the query has; zero until it is planned.
    pub fn terms(&self) -> usize {
        self.terms
    }
}

pub trait SemanticEmbeddingProvider {
    fn model_id(&self) -> &str;
    fn dimension(&self) -> usize;
    fn embed_passages(&self, texts: &[String]) -> Result<Vec<Vec<f32>>>;
    fn embed_query(&self, query: &str) -> Result<Vec<f32>>;
}

pub fn search_grid_elements(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    query: &str,
) -> Result<(Vec<LightElement>, bool)> {
    search_grid_elements_with_provider(
        conn,
        tag,
        offset,
        limit,
        query,
        production_semantic_provider(),
    )
}

pub fn search_grid_elements_with_provider(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    query: &str,
    semantic_provider: Option<&dyn SemanticEmbeddingProvider>,
) -> Result<(Vec<LightElement>, bool)> {
    sync_search_documents(conn)?;
    search_grid_elements_prepared_with_provider(
        conn,
        tag,
        offset,
        limit,
        query,
        semantic_provider,
        &mut SearchRun::unobserved(),
    )
}

/// Search without touching the index: no document sync, no writes. The read
/// may lag whatever the app has not yet synced — the honest-freshness contract
/// of SPEC_AI_ACCESS. Semantic reranking applies only when the model is warm
/// in this process; a cold process degrades to the lexical half.
pub fn search_grid_elements_read_only(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    query: &str,
) -> Result<(Vec<LightElement>, bool)> {
    search_grid_elements_prepared_with_provider(
        conn,
        tag,
        offset,
        limit,
        query,
        production_semantic_provider(),
        &mut SearchRun::unobserved(),
    )
}

/// Search the documents as they are, following the search with `run`: its
/// caller has synced them.
pub(crate) fn search_grid_elements_prepared(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    query: &str,
    run: &mut SearchRun<'_>,
) -> Result<(Vec<LightElement>, bool)> {
    search_grid_elements_prepared_with_provider(
        conn,
        tag,
        offset,
        limit,
        query,
        production_semantic_provider(),
        run,
    )
}

fn search_grid_elements_prepared_with_provider(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    query: &str,
    semantic_provider: Option<&dyn SemanticEmbeddingProvider>,
    run: &mut SearchRun<'_>,
) -> Result<(Vec<LightElement>, bool)> {
    if let Some(initial) = title_initial(query) {
        return run.step(SearchStep::Names, |_| {
            title_initial_search(conn, tag, offset, limit, &initial)
        });
    }
    let Some(plan) = SearchPlan::from_query(query) else {
        return Ok((Vec::new(), false));
    };
    run.terms = plan.literal_terms.len();

    let semantic_provider = semantic_provider.filter(|_| plan.allows_semantic_only());

    let candidate_limit = (offset + limit + SEMANTIC_CANDIDATE_LIMIT).max(limit + 1);
    let lexical_elements = run.step(SearchStep::Lexical, |_| {
        lexical_grid_search(conn, tag, 0, candidate_limit, &plan)
    })?;
    let mut chunk_candidates =
        run.step(SearchStep::Metadata, |_| metadata_candidates(conn, tag, &plan))?;
    chunk_candidates.extend(run.step(SearchStep::Fuzzy, |run| {
        fuzzy_candidates(conn, tag, &plan, run)
    })?);
    let semantic_candidates = match semantic_provider {
        Some(provider) => run.step(SearchStep::Semantic, |_| {
            Ok(
                match semantic_candidates(conn, tag, provider, &plan.literal_query) {
                    Ok(candidates) => candidates,
                    Err(err) => {
                        log::warn!("semantic search unavailable for {:?}: {err:#}", query);
                        Vec::new()
                    }
                },
            )
        })?,
        None => Vec::new(),
    };

    run.step(SearchStep::Fuse, |_| {
        let mut ranked =
            fuse_candidates(conn, lexical_elements, chunk_candidates, semantic_candidates)?;
        ranked.sort_by(compare_ranked_elements);

        let has_more = ranked.len() > offset + limit;
        let mut elements = Vec::with_capacity(limit.min(ranked.len()));
        for ranked in ranked.into_iter().skip(offset).take(limit) {
            if let Some(element) = ranked.into_element(conn)? {
                elements.push(element);
            }
        }

        Ok((elements, has_more))
    })
}

/// The one letter or digit a query of one character is, lowercased: such a
/// query finds the elements with a word of their file name starting with it
/// (user's decision of 15.11.2026, SPEC_SEARCH.md, «Запрос из одного
/// символа»). Any other query, and one character that is neither a letter
/// nor a digit, goes the full way, which plans nothing under two characters.
fn title_initial(query: &str) -> Option<String> {
    let mut chars = query.trim().chars();
    let initial = chars.next()?;
    (chars.next().is_none() && initial.is_alphanumeric()).then(|| initial.to_lowercase().collect())
}

/// A query of one character searches names only: one character over the
/// text, the authors, the addresses or by meaning is noise, and it is no
/// word, so no stop word and no transliteration applies to it. The file name
/// is the name a result shows (SPEC_SEARCH.md, Match Metadata); the elements
/// come newest first, in the order of the recent elements of the empty query
/// (`FeedOrder::Newest`).
///
/// The FTS `title` column holds every name of an element, the file name among
/// them, so its prefix match is the index's superset of the answer; only
/// the slugs of those candidates are read and sorted, and the file name
/// decides. The page's rows are then read as the feed reads them.
fn title_initial_search(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    limit: usize,
    initial: &str,
) -> Result<(Vec<LightElement>, bool)> {
    let mut sql = String::from(
        "SELECT b.slug FROM elements b JOIN elements_fts ON elements_fts.rowid = b.id",
    );
    let mut params = vec![Value::Text(format!("title : {}", fts5_prefix_term(initial)))];
    if tag.is_some() {
        sql.push_str(&collection_route_join_sql());
    }
    sql.push_str(" WHERE b.element_kind != 'channel' AND elements_fts MATCH ?1");
    if let Some(tag) = tag {
        params.push(Value::Text(tag.to_string()));
        sql.push_str(" AND page.tag = ?2");
    }
    sql.push_str(&format!(" ORDER BY {}", FeedOrder::Newest.order_by("b.")));

    let wanted = offset.saturating_add(limit).saturating_add(1);
    let mut slugs = Vec::new();
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    while let Some(row) = rows.next()? {
        let slug: String = row.get(0)?;
        if title_initial_match(&slug, initial).is_some() {
            slugs.push(slug);
            if slugs.len() == wanted {
                break;
            }
        }
    }

    let has_more = slugs.len() > offset.saturating_add(limit);
    let page: Vec<String> = slugs.into_iter().skip(offset).take(limit).collect();
    let mut elements = grid_rows_by_slug(conn, &page)?;
    for element in &mut elements {
        element.search_match = title_initial_match(&element.slug, initial);
    }
    Ok((elements, has_more))
}

/// The match of a one-character query in the file name: the first word that
/// starts with it, case aside, as any typed prefix is highlighted.
fn title_initial_match(slug: &str, initial: &str) -> Option<SearchMatch> {
    let file_name = search_file_name(slug)?;
    let (start, end) =
        first_prefix_token_match_range(&file_name, &file_name.to_lowercase(), initial)?;
    let needle = SearchNeedle {
        term: initial.to_string(),
        kind: SearchMatchKind::Prefix,
    };
    Some(SearchMatch {
        field: SearchMatchField::Title,
        kind: match_kind_for_text(&file_name, &needle, start, end),
        ranges: vec![full_text_search_range(&file_name, start, end)],
        excerpt: file_name,
        score: TITLE_MATCH_WEIGHT,
        explanation: None,
    })
}

pub fn warm_search_index(
    conn: &Connection,
    semantic_provider: Option<&dyn SemanticEmbeddingProvider>,
) -> Result<usize> {
    let changed_chunks = sync_search_documents(conn)?;
    let embedded = match semantic_provider {
        Some(provider) => ensure_semantic_embeddings(conn, provider, None)?,
        None => 0,
    };
    Ok(changed_chunks + embedded)
}

#[cfg(not(test))]
pub fn warm_search_index_with_default_provider(conn: &Connection) -> Result<usize> {
    warm_search_index(conn, Some(&FASTEMBED_WARM_PROVIDER))
}

#[cfg(test)]
pub fn warm_search_index_with_default_provider(conn: &Connection) -> Result<usize> {
    warm_search_index(conn, None)
}

/// The elements the words of the query are found in by `elements_fts`, best
/// first, each with its match.
///
/// The elements are found and ordered by their ids alone, and only the rows of
/// the `fetch_limit` elements kept are read: ordering every found element with its
/// whole row read the text of each (AUDIT_PERFORMANCE.md, П5). The order is
/// the one a single statement over whole rows gives.
fn lexical_grid_search(
    conn: &Connection,
    tag: Option<&str>,
    offset: usize,
    fetch_limit: usize,
    plan: &SearchPlan,
) -> Result<Vec<LightElement>> {
    let (sql, params) = lexical_ids_sql(tag, offset, fetch_limit, plan);
    let ids = conn
        .prepare_cached(&sql)?
        .query_map(params_from_iter(params.iter()), |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut read_row = conn.prepare_cached(&lexical_row_sql())?;
    let mut rows = Vec::with_capacity(ids.len());
    for id in ids {
        let row = read_row
            .query_row(params![LIGHT_ELEMENT_BODY_PREVIEW_CHARS, id], lexical_row)
            .optional()?;
        // An element can leave between the two statements only outside a
        // snapshot (`search_grid_elements_read_only`).
        rows.extend(row);
    }

    let matches = build_search_matches(&rows, plan);
    Ok(rows
        .into_iter()
        .zip(matches)
        .map(|(row, search_match)| {
            let mut element = row.element;
            element.search_match = search_match;
            element
        })
        .collect())
}

/// An element the lexical search kept, with what its match is built from.
struct LexicalRow {
    element: LightElement,
    description: Option<String>,
    body: String,
}

/// Names of the columns [`lexical_row_sql`] adds after the feed's row: they
/// are read by name, so the feed's row can change without moving them.
const SEARCH_DESCRIPTION_COLUMN: &str = "search_description";
const SEARCH_BODY_COLUMN: &str = "search_body";

fn lexical_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LexicalRow> {
    let columns = row.as_ref();
    Ok(LexicalRow {
        element: light_element_from_row(row)?,
        description: row.get(columns.column_index(SEARCH_DESCRIPTION_COLUMN)?)?,
        body: row.get(columns.column_index(SEARCH_BODY_COLUMN)?)?,
    })
}

/// The match of each of `rows`, in their order.
///
/// An element found by its text has the whole text flattened and lowercased for
/// its match, about 0.2 ms for an article of 20 KB, and the search keeps up
/// to 400 elements: the matches are built on [`MATCH_WORKERS`] threads once the
/// texts are long enough for the threads to pay off. Every match is built by
/// [`build_search_match`] from its own row alone, so the threads change
/// nothing in the answer.
fn build_search_matches(rows: &[LexicalRow], plan: &SearchPlan) -> Vec<Option<SearchMatch>> {
    let build = |row: &LexicalRow| {
        build_search_match(&row.element, row.description.as_deref(), &row.body, plan)
    };
    let text_bytes: usize = rows.iter().map(|row| row.body.len()).sum();
    if text_bytes < MATCH_PARALLEL_MIN_BYTES || rows.len() < MATCH_WORKERS {
        return rows.iter().map(build).collect();
    }
    let share = rows.len().div_ceil(MATCH_WORKERS);
    std::thread::scope(|scope| {
        let workers: Vec<_> = rows
            .chunks(share)
            .map(|rows| scope.spawn(move || rows.iter().map(build).collect::<Vec<_>>()))
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| {
                worker
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
            })
            .collect()
    })
}

/// The ids of the elements the lexical search finds, best first.
fn lexical_ids_sql(
    tag: Option<&str>,
    offset: usize,
    fetch_limit: usize,
    plan: &SearchPlan,
) -> (String, Vec<Value>) {
    let (candidates, required_groups) = plan.lexical_fts5_queries();
    let mut sql = String::from(
        "SELECT b.id
         FROM elements b
         JOIN elements_fts ON elements_fts.rowid = b.id",
    );
    let mut params = vec![Value::Text(candidates)];
    if tag.is_some() {
        sql.push_str(&collection_route_join_sql());
    }

    sql.push_str(" WHERE b.element_kind != 'channel' AND elements_fts MATCH ?1");

    if let Some(tag) = tag {
        params.push(Value::Text(tag.to_string()));
        sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
    }

    for group_query in required_groups {
        params.push(Value::Text(group_query));
        sql.push_str(&format!(
            " AND b.id IN (SELECT rowid FROM elements_fts WHERE elements_fts MATCH ?{})",
            params.len()
        ));
    }

    params.push(Value::Integer(fetch_limit as i64));
    let limit_index = params.len();
    params.push(Value::Integer(offset as i64));
    let offset_index = params.len();
    // The FTS `title` column holds every name of an element (display title, legacy
    // title, file name) and only orders the candidate window, so an element whose
    // H1 matches stays inside it. Which field matched, and the rank, come from
    // `build_search_match`: there `title` is the file name alone.
    sql.push_str(&format!(
        " ORDER BY bm25(elements_fts, 8.0, 3.0, 1.0) ASC, b.saved_at DESC LIMIT ?{} OFFSET ?{}",
        limit_index, offset_index
    ));

    (sql, params)
}

/// The row of one element the lexical search found: the feed's row of it
/// (`grid_row_columns_sql`), then the description and the body its match is
/// built from. `?1` is the body preview length, `?2` the element's id.
fn lexical_row_sql() -> String {
    let columns = grid_row_columns_sql("b");
    format!(
        "SELECT {columns},
                b.description AS {SEARCH_DESCRIPTION_COLUMN}, b.body AS {SEARCH_BODY_COLUMN}
         FROM elements b
         WHERE b.id = ?2"
    )
}

/// The elements whose search document is not built from their fields as they
/// are now: no document, a document without a stamp, or a stamp that differs
/// from the element's (SPEC_SEARCH.md, «Отметка документа»). The comparison runs
/// in SQL and reads no body.
fn stale_search_documents(conn: &Connection) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT b.id
         FROM elements b
         LEFT JOIN search_document_state s ON s.element_id = b.id
         WHERE b.element_kind != 'channel'
           AND s.source_stamp IS NOT ({ELEMENT_STAMP_SQL})
         ORDER BY b.id"
    ))?;
    let stale = stmt
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    Ok(stale)
}

/// Bring the search documents up to the elements and return how many chunks
/// changed.
///
/// While no element changed a field a document depends on since the last sync
/// (`search_state.source_revision` equals `synced_source_revision`), this
/// reads one row and nothing else. Otherwise the stale documents are found
/// by their stamps and only their bodies are read. The sync leaves nothing
/// in the memory of the process: a new connection, or a new process, finds
/// the documents as synced as the index says.
///
/// Inside a caller's transaction the writes belong to it and go with it if
/// it is rolled back, the synced revision among them. Outside one, the
/// documents are written in transactions of [`SYNC_BATCH_DOCUMENTS`], and
/// the synced revision is recorded after the last: an interrupted rebuild
/// goes on from where it stopped.
pub(crate) fn sync_search_documents(conn: &Connection) -> Result<usize> {
    sync_search_documents_observed(conn, &SearchRun::unobserved())
}

/// [`sync_search_documents`] that stops between documents once `run` is no
/// longer wanted.
pub(crate) fn sync_search_documents_observed(conn: &Connection, run: &SearchRun<'_>) -> Result<usize> {
    let (source_revision, synced_revision): (i64, Option<i64>) = conn.query_row(
        "SELECT source_revision, synced_source_revision FROM search_state WHERE singleton = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if synced_revision == Some(source_revision) {
        return Ok(0);
    }

    let stale = stale_search_documents(conn)?;
    let mut changed = 0;
    // The dictionary words this sync has already written.
    let mut written_words = HashSet::new();
    for batch in stale.chunks(SYNC_BATCH_DOCUMENTS) {
        run.check()?;
        changed += in_sync_savepoint(conn, || {
            let mut changed = 0;
            for element_id in batch {
                if let Some(document) = load_search_document(conn, *element_id)? {
                    changed += write_search_document(conn, &document, &mut written_words)?;
                }
            }
            Ok(changed)
        })?;
    }
    // The revision read before the comparison: an element changed since then
    // moved `source_revision` past it, and the next sync compares again.
    conn.execute(
        "UPDATE search_state SET synced_source_revision = ?1 WHERE singleton = 1",
        [source_revision],
    )?;
    Ok(changed)
}

/// Run `work` as one write that nests: a write transaction of its own outside
/// a caller's transaction, a savepoint of the caller's inside one. It reads
/// each document before writing it, so on its own it takes the write lock
/// before that read (SPEC_STORAGE.md, «Прагмы»); until 29.11.2026 a
/// savepoint began it by `BEGIN`, refused at its first write.
fn in_sync_savepoint<T>(conn: &Connection, work: impl FnOnce() -> Result<T>) -> Result<T> {
    crate::storage::db::in_write_scope(conn, "search_document_sync", work)
}

/// Write one document and return how many chunks changed.
///
/// A document whose hash is the stored one keeps its chunks and their
/// vectors: only its stamp moves. If it was written before the word indexes
/// existed (no stamp), the words of its stored chunks are indexed. Any other
/// document is written anew, chunks and words.
fn write_search_document(
    conn: &Connection,
    document: &SearchDocument,
    written_words: &mut HashSet<String>,
) -> Result<usize> {
    let stored = conn
        .prepare_cached(
            "SELECT document_hash, source_stamp IS NOT NULL
             FROM search_document_state WHERE element_id = ?1",
        )?
        .query_row([document.element_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
        })
        .optional()?;

    let mut changed = 0;
    match stored {
        Some((hash, stamped)) if hash == document.document_hash => {
            if !stamped {
                index_stored_chunk_terms(conn, document.element_id, written_words)?;
            }
        }
        _ => {
            // The trigger `search_chunk_terms_ad` takes the words of the
            // deleted chunks out of both word indexes.
            conn.prepare_cached("DELETE FROM search_chunks WHERE element_id = ?1")?
                .execute([document.element_id])?;
            let mut insert = conn.prepare_cached(
                "INSERT INTO search_chunks(
                    element_id, slug, field, chunk_index, text, start_char, end_char, text_hash
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for chunk in &document.chunks {
                insert.execute(params![
                    chunk.element_id,
                    chunk.slug,
                    search_field_to_db(chunk.field),
                    chunk.chunk_index as i64,
                    chunk.text,
                    chunk.start_char as i64,
                    chunk.end_char as i64,
                    chunk.text_hash,
                ])?;
                index_chunk_terms(
                    conn,
                    conn.last_insert_rowid(),
                    chunk.field,
                    &chunk.text,
                    written_words,
                )?;
            }
            changed = document.chunks.len();
        }
    }

    // The stamp is taken from the row the document was read from, in the
    // same transaction.
    conn.prepare_cached(&format!(
        "INSERT INTO search_document_state(element_id, slug, document_hash, source_stamp, updated_at)
         SELECT b.id, ?2, ?3, {ELEMENT_STAMP_SQL}, datetime('now')
         FROM elements b
         WHERE b.id = ?1
         ON CONFLICT(element_id) DO UPDATE SET
            slug = excluded.slug,
            document_hash = excluded.document_hash,
            source_stamp = excluded.source_stamp,
            updated_at = excluded.updated_at"
    ))?
    .execute(params![document.element_id, document.slug, document.document_hash])?;

    Ok(changed)
}

/// Index the words of the chunks a document already has: the chunks written
/// before the word indexes existed.
fn index_stored_chunk_terms(
    conn: &Connection,
    element_id: i64,
    written_words: &mut HashSet<String>,
) -> Result<()> {
    let chunks = conn
        .prepare_cached("SELECT id, field, text FROM search_chunks WHERE element_id = ?1 ORDER BY id")?
        .query_map([element_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                search_field_from_db_lossy(&row.get::<_, String>(1)?),
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (chunk_id, field, text) in chunks {
        // A chunk has one row in each word index: none is left from before.
        conn.prepare_cached("DELETE FROM search_word_chunks WHERE rowid = ?1")?
            .execute([chunk_id])?;
        conn.prepare_cached("DELETE FROM search_metadata_terms WHERE rowid = ?1")?
            .execute([chunk_id])?;
        index_chunk_terms(conn, chunk_id, field, &text, written_words)?;
    }
    Ok(())
}

/// Write the words of one chunk (SPEC_SEARCH.md, «Словарь слов», «Авторы и
/// адреса»): its words of [`FUZZY_MIN_WORD_CHARS`] or more into the
/// dictionary and into `search_word_chunks`, and every word of an author or
/// address chunk into `search_metadata_terms`.
///
/// A word is what the typo-tolerant search has always cut a text into: a run
/// of letters and digits of the lowercased text ([`token_ranges`]). Such a
/// word passes the `ascii` tokenizer of both indexes unchanged.
fn index_chunk_terms(
    conn: &Connection,
    chunk_id: i64,
    field: SearchMatchField,
    text: &str,
    written_words: &mut HashSet<String>,
) -> Result<()> {
    let lower = text.to_lowercase();
    let metadata = is_hidden_metadata_field(field);
    let mut fuzzy_words = BTreeSet::new();
    let mut metadata_terms = BTreeSet::new();
    for (_, word) in token_ranges(&lower) {
        if word.len() > INDEXED_WORD_MAX_BYTES {
            continue;
        }
        if metadata {
            metadata_terms.insert(word);
        }
        if word.chars().count() >= FUZZY_MIN_WORD_CHARS {
            fuzzy_words.insert(word);
        }
    }

    if !fuzzy_words.is_empty() {
        let mut insert_word =
            conn.prepare_cached("INSERT OR IGNORE INTO search_words(chars, word) VALUES (?1, ?2)")?;
        for word in &fuzzy_words {
            if !written_words.contains(*word) {
                insert_word.execute(params![word.chars().count() as i64, word])?;
                written_words.insert((*word).to_string());
            }
        }
        conn.prepare_cached("INSERT INTO search_word_chunks(rowid, words) VALUES (?1, ?2)")?
            .execute(params![chunk_id, joined_terms(&fuzzy_words)])?;
    }

    if metadata {
        if lowercase_moves_bytes(text) {
            metadata_terms.insert(UNALIGNED_CASE_TERM);
        }
        if !metadata_terms.is_empty() {
            conn.prepare_cached("INSERT INTO search_metadata_terms(rowid, terms) VALUES (?1, ?2)")?
                .execute(params![chunk_id, joined_terms(&metadata_terms)])?;
        }
    }
    Ok(())
}

fn joined_terms(terms: &BTreeSet<&str>) -> String {
    terms.iter().copied().collect::<Vec<_>>().join(" ")
}

/// Whether lowercasing changes the byte length of a character of `text`, so
/// byte offsets into the lowercased text do not point at the same characters
/// of the original.
fn lowercase_moves_bytes(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.to_lowercase().map(char::len_utf8).sum::<usize>() != ch.len_utf8())
}

/// The document of the element `element_id`, built from its fields as they are
/// now; `None` for a collection page or an element that is gone.
fn load_search_document(conn: &Connection, element_id: i64) -> Result<Option<SearchDocument>> {
    let row = conn
        .prepare_cached(
            "SELECT id, slug, description, author, url, body
             FROM elements
             WHERE id = ?1 AND element_kind != 'channel'",
        )?
        .query_row([element_id], |row| {
            Ok(SearchDocumentRow {
                element_id: row.get(0)?,
                slug: row.get(1)?,
                description: row.get(2)?,
                author: row.get(3)?,
                url: row.get(4)?,
                body: row.get(5)?,
            })
        })
        .optional()?;
    Ok(row.map(build_search_document))
}

/// The search document of an element: its chunks and their hash.
///
/// What a document is built from is its element's stamp ([`ELEMENT_STAMP_SQL`]),
/// and a document whose stamp is the element's is never built again. A change
/// of this rule (another field, another chunk size) therefore comes with a
/// migration that clears `search_document_state.source_stamp` and
/// `search_state.synced_source_revision`, so every document is compared once.
fn build_search_document(row: SearchDocumentRow) -> SearchDocument {
    let mut chunks = Vec::new();

    // The `title` chunk is the element's file name; the note's H1 is searched
    // where it lives, in the body chunks.
    if let Some(file_name) = search_file_name(&row.slug) {
        chunks.push(search_chunk(
            row.element_id,
            &row.slug,
            SearchMatchField::Title,
            0,
            file_name,
            0,
        ));
    }

    if let Some(description) = row.description.as_deref().and_then(non_empty_trimmed) {
        chunks.push(search_chunk(
            row.element_id,
            &row.slug,
            SearchMatchField::Description,
            0,
            normalize_excerpt_text(description),
            0,
        ));
    }

    if let Some(author) = row.author.as_deref().and_then(non_empty_trimmed) {
        chunks.push(search_chunk(
            row.element_id,
            &row.slug,
            SearchMatchField::Author,
            0,
            normalize_excerpt_text(author),
            0,
        ));
    }

    if let Some(url) = row.url.as_deref().and_then(non_empty_trimmed) {
        chunks.push(search_chunk(
            row.element_id,
            &row.slug,
            SearchMatchField::Url,
            0,
            normalize_excerpt_text(url),
            0,
        ));
    }

    chunks.extend(body_search_chunks(row.element_id, &row.slug, &row.body));

    let mut hash_input = String::new();
    hash_input.push_str(&row.slug);
    for chunk in &chunks {
        hash_input.push('\n');
        hash_input.push_str(search_field_to_db(chunk.field));
        hash_input.push(':');
        hash_input.push_str(&chunk.text_hash);
    }

    SearchDocument {
        element_id: row.element_id,
        slug: row.slug,
        document_hash: hash_text(&hash_input),
        chunks,
    }
}

/// The search `title` field: the element's file name, its slug without the
/// folder (a slug never carries `.md`), kept verbatim so the ranges a title
/// match returns index the very text the result list shows. Search names a
/// result by its file name (user's decision of 05.10.2026, SPEC_SEARCH.md).
fn search_file_name(slug: &str) -> Option<String> {
    let file_name = crate::domain::element::fallback_title_from_slug(slug);
    (!file_name.trim().is_empty()).then_some(file_name)
}

fn body_search_chunks(element_id: i64, slug: &str, body: &str) -> Vec<SearchChunk> {
    let normalized = normalize_excerpt_text(body);
    if normalized.is_empty() {
        return Vec::new();
    }

    let total_chars = normalized.chars().count();
    if total_chars <= BODY_CHUNK_TARGET_CHARS {
        return vec![search_chunk(
            element_id,
            slug,
            SearchMatchField::Body,
            0,
            normalized,
            0,
        )];
    }

    let mut chunks = Vec::new();
    let mut start_char = 0;
    let mut chunk_index = 0;
    while start_char < total_chars {
        let mut end_char = (start_char + BODY_CHUNK_TARGET_CHARS).min(total_chars);
        if end_char < total_chars {
            end_char = previous_word_boundary_char(&normalized, end_char).max(start_char + 1);
        }
        let start = byte_index_for_char(&normalized, start_char);
        let end = byte_index_for_char(&normalized, end_char);
        chunks.push(search_chunk(
            element_id,
            slug,
            SearchMatchField::Body,
            chunk_index,
            normalized[start..end].to_string(),
            start_char,
        ));
        if end_char == total_chars {
            break;
        }
        start_char = end_char.saturating_sub(BODY_CHUNK_OVERLAP_CHARS);
        chunk_index += 1;
    }

    chunks
}

fn previous_word_boundary_char(text: &str, target_char: usize) -> usize {
    let mut last_boundary = target_char;
    for (char_index, ch) in text.chars().enumerate() {
        if char_index > target_char {
            break;
        }
        if ch.is_whitespace() {
            last_boundary = char_index;
        }
    }
    last_boundary
}

fn search_chunk(
    element_id: i64,
    slug: &str,
    field: SearchMatchField,
    chunk_index: usize,
    text: String,
    start_char: usize,
) -> SearchChunk {
    let end_char = start_char + text.chars().count();
    SearchChunk {
        element_id,
        slug: slug.to_string(),
        field,
        chunk_index,
        text_hash: hash_text(&text),
        text,
        start_char,
        end_char,
    }
}

fn ensure_semantic_embeddings(
    conn: &Connection,
    provider: &dyn SemanticEmbeddingProvider,
    limit: Option<usize>,
) -> Result<usize> {
    let stale = stale_embedding_chunks(conn, provider.model_id(), limit)?;
    if stale.is_empty() {
        return Ok(0);
    }

    let mut embedded = 0;
    for batch in stale.chunks(SEARCH_EMBEDDING_BATCH) {
        let texts = batch
            .iter()
            .map(|chunk| chunk.text.clone())
            .collect::<Vec<_>>();
        let embeddings = provider.embed_passages(&texts)?;
        for (chunk, embedding) in batch.iter().zip(embeddings.iter()) {
            if embedding.len() != provider.dimension() {
                continue;
            }
            conn.execute(
                "INSERT INTO search_embeddings(chunk_id, model_id, dim, vector, text_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, datetime('now'))
                 ON CONFLICT(chunk_id, model_id) DO UPDATE SET
                    dim = excluded.dim,
                    vector = excluded.vector,
                    text_hash = excluded.text_hash,
                    updated_at = excluded.updated_at",
                params![
                    chunk.chunk_id,
                    provider.model_id(),
                    provider.dimension() as i64,
                    vector_to_blob(embedding),
                    chunk.text_hash,
                ],
            )?;
            embedded += 1;
        }
    }

    Ok(embedded)
}

#[derive(Debug, Clone)]
struct StoredChunk {
    chunk_id: i64,
    text: String,
    text_hash: String,
}

fn stale_embedding_chunks(
    conn: &Connection,
    model_id: &str,
    limit: Option<usize>,
) -> Result<Vec<StoredChunk>> {
    let sql = match limit {
        Some(_) => {
            "SELECT c.id, c.text, c.text_hash
             FROM search_chunks c
             LEFT JOIN search_embeddings e
                ON e.chunk_id = c.id AND e.model_id = ?1
             WHERE e.chunk_id IS NULL OR e.text_hash != c.text_hash
             ORDER BY c.id ASC
             LIMIT ?2"
        }
        None => {
            "SELECT c.id, c.text, c.text_hash
             FROM search_chunks c
             LEFT JOIN search_embeddings e
                ON e.chunk_id = c.id AND e.model_id = ?1
             WHERE e.chunk_id IS NULL OR e.text_hash != c.text_hash
             ORDER BY c.id ASC"
        }
    };
    let mut stmt = conn.prepare(sql)?;
    let mapper = |row: &rusqlite::Row<'_>| {
        Ok(StoredChunk {
            chunk_id: row.get(0)?,
            text: row.get(1)?,
            text_hash: row.get(2)?,
        })
    };
    let chunks = if let Some(limit) = limit {
        stmt.query_map(params![model_id, limit as i64], mapper)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([model_id], mapper)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(chunks)
}

fn semantic_candidates(
    conn: &Connection,
    tag: Option<&str>,
    provider: &dyn SemanticEmbeddingProvider,
    query: &str,
) -> Result<Vec<SemanticCandidate>> {
    let query_embedding = provider.embed_query(query)?;
    if query_embedding.len() != provider.dimension() {
        return Ok(Vec::new());
    }

    let mut sql = String::from(
        "SELECT c.id, c.slug, c.text, e.vector
         FROM search_chunks c
         INNER JOIN search_embeddings e ON e.chunk_id = c.id
         INNER JOIN elements b ON b.id = c.element_id",
    );
    if tag.is_some() {
        sql.push_str(&collection_route_join_sql());
    }
    sql.push_str(
        " WHERE b.element_kind != 'channel'
          AND e.model_id = ?1
          AND e.dim = ?2
          AND c.field NOT IN ('author', 'url')",
    );
    let mut params = vec![
        Value::Text(provider.model_id().to_string()),
        Value::Integer(provider.dimension() as i64),
    ];
    if let Some(tag) = tag {
        params.push(Value::Text(tag.to_string()));
        sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
    }

    let mut stmt = conn.prepare(&sql)?;
    let mut candidates = stmt
        .query_map(params_from_iter(params.iter()), |row| {
            let blob = row.get::<_, Vec<u8>>(3)?;
            let embedding = blob_to_vector(&blob).unwrap_or_default();
            let similarity = cosine_similarity(&query_embedding, &embedding);
            Ok(SemanticCandidate {
                chunk_id: row.get(0)?,
                slug: row.get(1)?,
                text: row.get(2)?,
                similarity,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    candidates.retain(|candidate| candidate.similarity >= SEMANTIC_MIN_SCORE);
    candidates.sort_by(|a, b| {
        b.similarity
            .partial_cmp(&a.similarity)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.slug.cmp(&b.slug))
            .then_with(|| a.chunk_id.cmp(&b.chunk_id))
    });

    let mut seen = BTreeSet::new();
    let mut deduped = Vec::new();
    for candidate in candidates {
        if seen.insert(candidate.slug.clone()) {
            deduped.push(candidate);
        }
        if deduped.len() >= SEMANTIC_CANDIDATE_LIMIT {
            break;
        }
    }
    Ok(deduped)
}

/// The words of the query the typo-tolerant search looks for: those of
/// [`FUZZY_MIN_WORD_CHARS`] or more made of letters and digits only.
fn fuzzy_terms(plan: &SearchPlan) -> Vec<&String> {
    plan.literal_terms
        .iter()
        .filter(|term| {
            term.chars().count() >= FUZZY_MIN_WORD_CHARS
                && term.chars().all(|ch| ch.is_alphanumeric())
        })
        .collect()
}

/// The elements with a word that is a typo of a word of the query, each with
/// its match (SPEC_SEARCH.md, «Словарь слов»).
///
/// The query's words are compared with the dictionary, not with the texts:
/// the dictionary words that are typos of them name their chunks through
/// `search_word_chunks`, and only the text of the chunk an element is matched by
/// is read. An element's match is the one a pass over all its chunks in the
/// order of their ids gives: the first chunk of the weightiest field that
/// holds a typo, as [`first_typo`] finds it in the chunk's text.
fn fuzzy_candidates(
    conn: &Connection,
    tag: Option<&str>,
    plan: &SearchPlan,
    run: &SearchRun<'_>,
) -> Result<Vec<FuzzyCandidate>> {
    let terms = fuzzy_terms(plan);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let words = fuzzy_dictionary_words(conn, &terms)?;
    if words.is_empty() {
        return Ok(Vec::new());
    }

    // The chunks that hold one of the words, by id.
    let mut chunks = BTreeMap::<i64, (i64, String, SearchMatchField)>::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT c.id, c.element_id, c.slug, c.field
             FROM search_chunks c
             WHERE c.id IN (
                 SELECT rowid FROM search_word_chunks WHERE search_word_chunks MATCH ?1
             )",
        )?;
        for batch in words.chunks(FUZZY_WORDS_PER_QUERY) {
            run.check()?;
            let mut rows = stmt.query([fts5_any_of(batch.iter().map(String::as_str))])?;
            while let Some(row) = rows.next()? {
                let field = search_field_from_db_lossy(row.get_ref(3)?.as_str()?);
                chunks.insert(row.get(0)?, (row.get(1)?, row.get(2)?, field));
            }
        }
    }

    // The chunks of the elements of the route, by the slug their document was
    // written under, with what the index says of each element.
    let mut elements = SearchedElements::new(conn, tag)?;
    let mut chunks_by_slug = BTreeMap::<String, Vec<(i64, i64, SearchMatchField)>>::new();
    for (chunk_id, (element_id, slug, field)) in chunks {
        if elements.element(element_id)?.is_some() {
            chunks_by_slug
                .entry(slug)
                .or_default()
                .push((chunk_id, element_id, field));
        }
    }

    let typos: HashSet<&str> = words.iter().map(String::as_str).collect();
    let mut read_text = conn.prepare_cached("SELECT text FROM search_chunks WHERE id = ?1")?;
    let mut candidates = Vec::with_capacity(chunks_by_slug.len());
    for (index, (slug, mut chunks)) in chunks_by_slug.into_iter().enumerate() {
        if index % FUZZY_ELEMENTS_PER_CHECK == 0 {
            run.check()?;
        }
        // The weightiest field first, then the smaller id: the chunk a pass
        // in the order of ids keeps, since it replaces a match only with one
        // of a weightier field.
        chunks.sort_by(|(left_id, _, left), (right_id, _, right)| {
            fuzzy_field_score(*right)
                .partial_cmp(&fuzzy_field_score(*left))
                .unwrap_or(Ordering::Equal)
                .then_with(|| left_id.cmp(right_id))
        });
        for (chunk_id, element_id, field) in chunks {
            let text: String = read_text.query_row([chunk_id], |row| row.get(0))?;
            if let Some(search_match) = fuzzy_search_match(field, &text, &terms, &typos) {
                let saved_at = elements.saved_at_under(element_id, &slug)?;
                candidates.push(FuzzyCandidate {
                    slug,
                    search_match,
                    saved_at,
                });
                break;
            }
        }
    }
    Ok(candidates)
}

/// What the index says of the elements chunks belong to: whether an element is a
/// element of the searched route, and its name and `saved_at`. Each element is
/// asked about once.
struct SearchedElements<'conn> {
    read: rusqlite::CachedStatement<'conn>,
    tag: Option<String>,
    known: std::collections::HashMap<i64, Option<(String, String)>>,
}

impl<'conn> SearchedElements<'conn> {
    fn new(conn: &'conn Connection, tag: Option<&str>) -> Result<Self> {
        let mut sql = String::from("SELECT b.slug, b.saved_at FROM elements b");
        if tag.is_some() {
            sql.push_str(&collection_route_join_sql());
        }
        sql.push_str(" WHERE b.id = ?1 AND b.element_kind != 'channel'");
        if tag.is_some() {
            sql.push_str(" AND page.tag = ?2");
        }
        Ok(Self {
            read: conn.prepare_cached(&sql)?,
            tag: tag.map(ToOwned::to_owned),
            known: std::collections::HashMap::new(),
        })
    }

    /// The name and `saved_at` of the element `element_id`; `None` for a
    /// collection page and for an element outside the route.
    fn element(&mut self, element_id: i64) -> Result<Option<&(String, String)>> {
        if !self.known.contains_key(&element_id) {
            let read = |row: &rusqlite::Row<'_>| Ok((row.get(0)?, row.get(1)?));
            let element = match &self.tag {
                Some(tag) => self.read.query_row(params![element_id, tag], read),
                None => self.read.query_row([element_id], read),
            }
            .optional()?;
            self.known.insert(element_id, element);
        }
        Ok(self.known.get(&element_id).and_then(Option::as_ref))
    }

    /// `saved_at` of the element `element_id` if `slug`, the name its chunk was
    /// written under, is still the element's name.
    fn saved_at_under(&mut self, element_id: i64, slug: &str) -> Result<Option<String>> {
        Ok(self
            .element(element_id)?
            .filter(|(name, _)| name == slug)
            .map(|(_, saved_at)| saved_at.clone()))
    }
}

/// The dictionary words that are typos of one of `terms`, in the order of
/// the words. Only the words whose length allows the distance are read.
fn fuzzy_dictionary_words(conn: &Connection, terms: &[&String]) -> Result<Vec<String>> {
    let mut words = BTreeSet::new();
    let mut stmt =
        conn.prepare_cached("SELECT word FROM search_words WHERE chars BETWEEN ?1 AND ?2")?;
    for term in terms {
        let chars = term.chars().count();
        let threshold = fuzzy_distance_threshold(chars);
        let shortest = chars.saturating_sub(threshold).max(FUZZY_MIN_WORD_CHARS);
        let mut rows = stmt.query(params![shortest as i64, (chars + threshold) as i64])?;
        while let Some(row) = rows.next()? {
            let word = row.get_ref(0)?.as_str()?;
            if is_typo_of(word, term) {
                words.insert(word.to_string());
            }
        }
    }
    Ok(words.into_iter().collect())
}

/// Whether `word`, a word of a text, is a typo of `term`, a word of the
/// query: neither starts with the other (that is a prefix match, or none),
/// and their distance is at least one and at most what the term's length
/// allows.
fn is_typo_of(word: &str, term: &str) -> bool {
    if word.starts_with(term) || term.starts_with(word) {
        return false;
    }
    let distance = levenshtein(word, term);
    distance != 0 && distance <= fuzzy_distance_threshold(term.chars().count())
}

/// The match of a chunk's text with a typo of one of `terms`, if it has one.
fn fuzzy_search_match(
    field: SearchMatchField,
    text: &str,
    terms: &[&String],
    typos: &HashSet<&str>,
) -> Option<SearchMatch> {
    let (term, start, end) = first_typo(text, terms, typos)?;
    Some(if is_hidden_metadata_field(field) {
        hidden_metadata_search_match(
            field,
            text,
            SearchMatchKind::Fuzzy,
            fuzzy_field_score(field),
            Some(format!("fuzzy: {}", term)),
        )
    } else {
        let (excerpt, range) = excerpt_for_field(field, text, start, end);
        SearchMatch {
            field,
            kind: SearchMatchKind::Fuzzy,
            excerpt,
            ranges: vec![range],
            score: fuzzy_field_score(field),
            explanation: Some(format!("fuzzy: {}", term)),
        }
    })
}

/// The elements whose author or address holds a string of the query from the
/// start of a word, each with its match (SPEC_SEARCH.md, «Авторы и адреса»).
///
/// `search_metadata_terms` picks the chunks and [`first_match_range`] decides
/// over their text, as it did over every author and address chunk before.
fn metadata_candidates(
    conn: &Connection,
    tag: Option<&str>,
    plan: &SearchPlan,
) -> Result<Vec<FuzzyCandidate>> {
    let mut sql = String::from(
        "SELECT c.slug, c.field, c.text, b.slug, b.saved_at
         FROM search_chunks c
         INNER JOIN elements b ON b.id = c.element_id",
    );
    if tag.is_some() {
        sql.push_str(&collection_route_join_sql());
    }
    sql.push_str(
        " WHERE c.id IN (
              SELECT rowid FROM search_metadata_terms WHERE search_metadata_terms MATCH ?1
          )
          AND b.element_kind != 'channel' AND c.field IN ('author', 'url')",
    );
    let mut params = vec![Value::Text(metadata_match_expression(plan))];
    if let Some(tag) = tag {
        params.push(Value::Text(tag.to_string()));
        sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
    }
    // An element's chunks in the order of their ids: the author before the
    // address, which the fold below relies on as the full pass did.
    sql.push_str(" ORDER BY c.id");

    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                search_field_from_db_lossy(&row.get::<_, String>(1)?),
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut by_slug = BTreeMap::<String, FuzzyCandidate>::new();
    for (slug, field, text, element_slug, saved_at) in rows {
        let Some((needle, start, end)) = first_match_range(&text, plan) else {
            continue;
        };
        let candidate = FuzzyCandidate {
            saved_at: (element_slug == slug).then_some(saved_at),
            slug: slug.clone(),
            search_match: hidden_metadata_search_match(
                field,
                &text,
                match_kind_for_text(&text, needle, start, end),
                metadata_field_score(field),
                match_explanation(needle),
            ),
        };
        by_slug
            .entry(slug)
            .and_modify(|existing| {
                if metadata_field_score(candidate.search_match.field)
                    > metadata_field_score(existing.search_match.field)
                {
                    *existing = candidate.clone();
                }
            })
            .or_insert(candidate);
    }

    Ok(by_slug.into_values().collect())
}

/// The FTS5 expression that picks the author and address chunks a string of
/// the query can stand in from the start of a word.
///
/// A string of the query is cut into words by the rule the chunks are cut
/// by. Where it stands in a text from the start of a word, every word of it
/// but the last is a whole word of the text and the last begins one; a chunk
/// with those words is picked, whatever their order. A chunk whose case does
/// not keep byte lengths is always picked ([`UNALIGNED_CASE_TERM`]).
fn metadata_match_expression(plan: &SearchPlan) -> String {
    let mut alternatives = vec![fts5_term(UNALIGNED_CASE_TERM)];
    for needle in plan.needles() {
        let words: Vec<(usize, &str)> = token_ranges(&needle.term).collect();
        let Some(((_, last), whole)) = words.split_last() else {
            continue;
        };
        let mut required: Vec<String> = whole.iter().map(|(_, word)| fts5_term(word)).collect();
        required.push(fts5_prefix_term(last));
        alternatives.push(format!("({})", required.join(" AND ")));
    }
    alternatives.join(" OR ")
}

/// One whole word as an FTS5 string.
fn fts5_term(term: &str) -> String {
    let escaped = term.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

/// Any of `terms`, as whole words, as an FTS5 expression.
fn fts5_any_of<'a>(terms: impl Iterator<Item = &'a str>) -> String {
    terms.map(fts5_term).collect::<Vec<_>>().join(" OR ")
}

/// The first word of `text` that is a typo of one of `terms`: the term and
/// the word's byte range.
///
/// `typos` holds the dictionary words that are typos of the terms, so a word
/// of the text is one of them or is no typo. The range is taken in the
/// lowercased text and used in `text`; a word whose range does not fall on
/// character boundaries of `text` is passed over.
fn first_typo(text: &str, terms: &[&String], typos: &HashSet<&str>) -> Option<(String, usize, usize)> {
    let lower = text.to_lowercase();
    for (start, word) in token_ranges(&lower) {
        if !typos.contains(word) {
            continue;
        }
        let Some(term) = terms.iter().find(|term| is_typo_of(word, term)) else {
            continue;
        };
        let end = start + word.len();
        if text.is_char_boundary(start) && text.is_char_boundary(end) {
            return Some(((*term).to_string(), start, end));
        }
    }
    None
}

/// The words of `text` with their byte offsets: its runs of letters and
/// digits. Called over a lowercased text, this is the rule the dictionary is
/// built by and the typo-tolerant search has always read a text by.
fn token_ranges(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut chars = text.char_indices().peekable();
    std::iter::from_fn(move || {
        let start = loop {
            let (index, ch) = chars.next()?;
            if ch.is_alphanumeric() {
                break index;
            }
        };
        let mut end = text.len();
        while let Some(&(index, ch)) = chars.peek() {
            if !ch.is_alphanumeric() {
                end = index;
                break;
            }
            chars.next();
        }
        Some((start, &text[start..end]))
    })
}

fn fuzzy_distance_threshold(chars: usize) -> usize {
    if chars >= 6 {
        2
    } else {
        1
    }
}

fn levenshtein(a: &str, b: &str) -> usize {
    let b_chars = b.chars().collect::<Vec<_>>();
    let mut costs = (0..=b_chars.len()).collect::<Vec<_>>();
    for (i, a_ch) in a.chars().enumerate() {
        let mut previous = costs[0];
        costs[0] = i + 1;
        for (j, b_ch) in b_chars.iter().enumerate() {
            let temp = costs[j + 1];
            let substitution = previous + usize::from(a_ch != *b_ch);
            costs[j + 1] = (costs[j + 1] + 1).min(costs[j] + 1).min(substitution);
            previous = temp;
        }
    }
    costs[b_chars.len()]
}

fn excerpt_for_field(
    field: SearchMatchField,
    text: &str,
    start: usize,
    end: usize,
) -> (String, SearchTextRange) {
    match field {
        SearchMatchField::Title => (text.to_string(), full_text_search_range(text, start, end)),
        SearchMatchField::Description => excerpt_around_match(
            text,
            start,
            end,
            DESCRIPTION_EXCERPT_BEFORE_CHARS,
            DESCRIPTION_EXCERPT_AFTER_CHARS,
        ),
        SearchMatchField::Author | SearchMatchField::Url => {
            (text.to_string(), full_text_search_range(text, start, end))
        }
        SearchMatchField::Body | SearchMatchField::Semantic => excerpt_around_match(
            text,
            start,
            end,
            DEFAULT_EXCERPT_BEFORE_CHARS,
            DEFAULT_EXCERPT_AFTER_CHARS,
        ),
    }
}

fn fuzzy_field_score(field: SearchMatchField) -> f64 {
    match field {
        SearchMatchField::Title => TITLE_MATCH_WEIGHT,
        SearchMatchField::Description => DESCRIPTION_MATCH_WEIGHT,
        SearchMatchField::Author => AUTHOR_MATCH_WEIGHT,
        SearchMatchField::Body | SearchMatchField::Semantic => BODY_MATCH_WEIGHT,
        SearchMatchField::Url => URL_MATCH_WEIGHT,
    }
}

fn metadata_field_score(field: SearchMatchField) -> f64 {
    match field {
        SearchMatchField::Author => AUTHOR_MATCH_WEIGHT,
        SearchMatchField::Url => URL_MATCH_WEIGHT,
        _ => 0.0,
    }
}

fn is_hidden_metadata_field(field: SearchMatchField) -> bool {
    matches!(field, SearchMatchField::Author | SearchMatchField::Url)
}

fn hidden_metadata_search_match(
    field: SearchMatchField,
    text: &str,
    kind: SearchMatchKind,
    score: f64,
    explanation: Option<String>,
) -> SearchMatch {
    SearchMatch {
        field,
        kind,
        excerpt: text.to_string(),
        ranges: Vec::new(),
        score,
        explanation,
    }
}

fn fuse_candidates(
    conn: &Connection,
    lexical_elements: Vec<LightElement>,
    fuzzy_candidates: Vec<FuzzyCandidate>,
    semantic_candidates: Vec<SemanticCandidate>,
) -> Result<Vec<RankedElement>> {
    let mut by_slug = BTreeMap::<String, RankedElement>::new();

    for (index, element) in lexical_elements.into_iter().enumerate() {
        let score = lexical_rank_score(element.search_match.as_ref(), index);
        by_slug.insert(element.slug.clone(), RankedElement::read(element, score, true));
    }

    for candidate in fuzzy_candidates {
        if by_slug.contains_key(&candidate.slug) {
            continue;
        }
        let rank_score = lexical_rank_score(Some(&candidate.search_match), 0);
        match candidate.saved_at {
            Some(saved_at) => {
                by_slug.insert(
                    candidate.slug.clone(),
                    RankedElement {
                        slug: candidate.slug,
                        saved_at,
                        rank_score,
                        lexical: true,
                        row: RankedRow::Unread(candidate.search_match),
                    },
                );
            }
            None => {
                if let Some(mut element) = load_light_element_by_slug(conn, &candidate.slug)? {
                    element.search_match = Some(candidate.search_match);
                    by_slug.insert(candidate.slug, RankedElement::read(element, rank_score, true));
                }
            }
        }
    }

    for candidate in semantic_candidates {
        let semantic_score = semantic_rank_score(candidate.similarity);
        if let Some(existing) = by_slug.get_mut(&candidate.slug) {
            existing.rank_score += semantic_score * 0.35;
            // An element found through a chunk always has its match.
            if let RankedRow::Read(element) = &mut existing.row {
                if element.search_match.is_none() {
                    element.search_match = Some(semantic_search_match(&candidate));
                }
            }
            continue;
        }

        if let Some(mut element) = load_light_element_by_slug(conn, &candidate.slug)? {
            element.search_match = Some(semantic_search_match(&candidate));
            by_slug.insert(
                candidate.slug.clone(),
                RankedElement::read(element, semantic_score, false),
            );
        }
    }

    Ok(by_slug.into_values().collect())
}

fn lexical_rank_score(search_match: Option<&SearchMatch>, lexical_index: usize) -> f64 {
    let Some(search_match) = search_match else {
        return 10.0 - lexical_index as f64 * 0.001;
    };
    let field_score = match search_match.field {
        SearchMatchField::Title => 120.0,
        SearchMatchField::Description => 88.0,
        SearchMatchField::Author => 84.0,
        SearchMatchField::Body => 72.0,
        SearchMatchField::Url => 56.0,
        SearchMatchField::Semantic => 0.0,
    };
    let kind_score = match search_match.kind {
        SearchMatchKind::Exact => 30.0,
        SearchMatchKind::Prefix => 22.0,
        SearchMatchKind::Alias => 18.0,
        SearchMatchKind::Fuzzy => 14.0,
        SearchMatchKind::Semantic => 0.0,
    };
    field_score + kind_score - lexical_index as f64 * 0.001
}

fn semantic_rank_score(similarity: f32) -> f64 {
    (similarity as f64) * 100.0
}

fn compare_ranked_elements(a: &RankedElement, b: &RankedElement) -> Ordering {
    b.rank_score
        .partial_cmp(&a.rank_score)
        .unwrap_or(Ordering::Equal)
        .then_with(|| b.lexical.cmp(&a.lexical))
        .then_with(|| b.saved_at.cmp(&a.saved_at))
        .then_with(|| a.slug.cmp(&b.slug))
}

/// The feed's row of the element `slug` (`grid_row_columns_sql`): an element
/// found by meaning, by a typo or by its author is drawn as the feed draws it.
fn load_light_element_by_slug(conn: &Connection, slug: &str) -> Result<Option<LightElement>> {
    let columns = grid_row_columns_sql("b");
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {columns}
         FROM elements b
         WHERE b.slug = ?2 AND b.element_kind != 'channel'"
    ))?;
    let element = stmt
        .query_row(
            params![LIGHT_ELEMENT_BODY_PREVIEW_CHARS, slug],
            light_element_from_row,
        )
        .optional()?;
    Ok(element)
}

fn semantic_search_match(candidate: &SemanticCandidate) -> SearchMatch {
    SearchMatch {
        field: SearchMatchField::Semantic,
        kind: SearchMatchKind::Semantic,
        excerpt: candidate.text.clone(),
        ranges: Vec::new(),
        score: candidate.similarity as f64,
        explanation: Some(format!(
            "semantic: {} ({:.3})",
            SEARCH_EMBEDDING_MODEL_ID, candidate.similarity
        )),
    }
}

impl SearchPlan {
    fn from_query(query: &str) -> Option<Self> {
        let literal_query = query.trim().to_string();
        let mut literal_terms = Vec::new();
        let mut groups = Vec::new();
        for raw in query.split_whitespace() {
            if let Some(term) = normalize_query_term(raw) {
                if !is_stop_word(&term) {
                    literal_terms.push(term);
                }
            }
            if let Some(group) = search_term_group(raw) {
                groups.push(group);
            }
        }

        let plan = Self {
            literal_query,
            literal_terms,
            groups,
        };

        (!plan.groups.is_empty() && plan.meaningful_char_count() >= SEARCH_MIN_QUERY_CHARS)
            .then_some(plan)
    }

    fn candidate_fts5_query(&self) -> String {
        let mut terms = Vec::<String>::new();
        for needle in self.needles() {
            if !terms.iter().any(|term| term == &needle.term) {
                terms.push(needle.term.clone());
            }
        }
        fts5_or_query(terms.iter().map(String::as_str))
    }

    fn required_group_queries(&self) -> Vec<String> {
        self.groups
            .iter()
            .map(SearchTermGroup::fts5_query)
            .collect()
    }

    /// The FTS5 expression the lexical search finds its elements by, and the
    /// group expressions each of them must match besides.
    ///
    /// An element must match every group of the query. With one group, or with
    /// groups that share no term, that is one expression: the groups joined
    /// by `AND`. It finds the elements the expression of every term joined by
    /// `OR` finds once they are narrowed to each group, and `bm25` gives them
    /// the same scores: a score sums over the phrases of the expression, and
    /// the phrases are the same terms in the same order.
    ///
    /// Groups that share a term keep the `OR` expression, where the shared
    /// term stands once, and the narrowing by group: joined by `AND` the term
    /// would stand twice and count twice in the score.
    fn lexical_fts5_queries(&self) -> (String, Vec<String>) {
        let groups = self.required_group_queries();
        let mut seen = BTreeSet::new();
        let shares_a_term = !self.needles().all(|needle| seen.insert(needle.term.as_str()));
        if shares_a_term {
            return (self.candidate_fts5_query(), groups);
        }
        let expression = if groups.len() == 1 {
            groups.into_iter().next().unwrap_or_default()
        } else {
            groups
                .iter()
                .map(|group| format!("({group})"))
                .collect::<Vec<_>>()
                .join(" AND ")
        };
        (expression, Vec::new())
    }

    fn needles(&self) -> impl Iterator<Item = &SearchNeedle> {
        self.groups.iter().flat_map(|group| group.needles.iter())
    }

    fn allows_semantic_only(&self) -> bool {
        self.meaningful_char_count() >= SEMANTIC_MIN_QUERY_CHARS
            && (self.literal_terms.len() > 1
                || self
                    .literal_terms
                    .iter()
                    .any(|term| term.chars().any(is_cyrillic)))
    }

    fn meaningful_char_count(&self) -> usize {
        self.literal_terms
            .iter()
            .map(|term| term.chars().filter(|ch| ch.is_alphanumeric()).count())
            .sum()
    }
}

impl SearchTermGroup {
    fn fts5_query(&self) -> String {
        fts5_or_query(self.needles.iter().map(|needle| needle.term.as_str()))
    }
}

fn fts5_or_query<'a>(terms: impl Iterator<Item = &'a str>) -> String {
    terms.map(fts5_prefix_term).collect::<Vec<_>>().join(" OR ")
}

fn search_term_group(raw: &str) -> Option<SearchTermGroup> {
    let term = normalize_query_term(raw)?;
    if is_stop_word(&term) {
        return None;
    }

    let mut needles = Vec::<SearchNeedle>::new();
    push_unique_needle(&mut needles, term.clone(), SearchMatchKind::Prefix);

    if let Some(transliterated) = transliterate_cyrillic_to_latin(&term) {
        push_unique_needle(&mut needles, transliterated, SearchMatchKind::Alias);
    }

    for alias in aliases_for_term(&term) {
        push_unique_needle(&mut needles, alias.to_string(), SearchMatchKind::Alias);
    }

    Some(SearchTermGroup { needles })
}

fn normalize_query_term(raw: &str) -> Option<String> {
    let normalized = raw
        .trim_matches(|ch: char| !ch.is_alphanumeric())
        .to_lowercase();
    (!normalized.is_empty()).then_some(normalized)
}

fn push_unique_needle(needles: &mut Vec<SearchNeedle>, term: String, kind: SearchMatchKind) {
    if term.is_empty() || needles.iter().any(|needle| needle.term == term) {
        return;
    }
    needles.push(SearchNeedle { term, kind });
}

fn fts5_prefix_term(term: &str) -> String {
    let escaped = term.replace('"', "\"\"");
    format!("\"{escaped}\"*")
}

fn is_stop_word(term: &str) -> bool {
    matches!(
        term,
        "a" | "an"
            | "and"
            | "are"
            | "as"
            | "at"
            | "by"
            | "for"
            | "from"
            | "in"
            | "is"
            | "of"
            | "on"
            | "or"
            | "the"
            | "to"
            | "with"
            | "а"
            | "без"
            | "в"
            | "во"
            | "для"
            | "и"
            | "из"
            | "к"
            | "как"
            | "на"
            | "о"
            | "об"
            | "от"
            | "по"
            | "с"
            | "со"
            | "у"
            | "что"
            | "это"
    )
}

fn aliases_for_term(term: &str) -> &'static [&'static str] {
    match term {
        "mine" => &["майн"],
        "майн" | "маин" | "майне" | "майна" => &["mine"],
        "память" | "памяти" | "памятью" | "воспоминание" | "воспоминания" => {
            &["memory", "memories", "remember"]
        }
        "memory" | "memories" => &["память", "воспоминания"],
        "стая" | "стаи" | "стаю" | "стаей" => &["flock"],
        "flock" => &["стая"],
        "птица" | "птицы" | "птиц" | "птицей" => &["bird", "birds"],
        "bird" | "birds" => &["птица", "птицы"],
        "нейрон" | "нейроны" | "нейронов" => &["neuron", "neurons"],
        "neuron" | "neurons" => &["нейрон", "нейроны"],
        "сеть" | "сети" => &["network"],
        "network" => &["сеть"],
        "поиск" | "искать" | "найти" => &["search", "find"],
        "search" | "find" => &["поиск", "найти"],
        "коллекция" | "коллекции" | "канал" | "каналы" => {
            &["collection", "channel"]
        }
        "collection" | "channel" => &["коллекция", "канал"],
        "визуальный" | "визуальная" | "визуальное" => &["visual"],
        "visual" => &["визуальный", "визуальная"],
        "навигация" | "навигации" => &["navigation"],
        "navigation" => &["навигация"],
        _ => &[],
    }
}

fn transliterate_cyrillic_to_latin(term: &str) -> Option<String> {
    if !term.chars().any(is_cyrillic) {
        return None;
    }
    let mut out = String::new();
    for ch in term.chars() {
        let mapped = match ch {
            'а' => "a",
            'б' => "b",
            'в' => "v",
            'г' => "g",
            'д' => "d",
            'е' | 'э' => "e",
            'ё' => "yo",
            'ж' => "zh",
            'з' => "z",
            'и' | 'й' => "i",
            'к' => "k",
            'л' => "l",
            'м' => "m",
            'н' => "n",
            'о' => "o",
            'п' => "p",
            'р' => "r",
            'с' => "s",
            'т' => "t",
            'у' => "u",
            'ф' => "f",
            'х' => "h",
            'ц' => "ts",
            'ч' => "ch",
            'ш' => "sh",
            'щ' => "sch",
            'ы' => "y",
            'ю' => "yu",
            'я' => "ya",
            'ь' | 'ъ' => "",
            _ => return None,
        };
        out.push_str(mapped);
    }
    (!out.is_empty() && out != term).then_some(out)
}

fn is_cyrillic(ch: char) -> bool {
    ('\u{0400}'..='\u{04FF}').contains(&ch)
}

fn build_search_match(
    element: &LightElement,
    description: Option<&str>,
    body: &str,
    plan: &SearchPlan,
) -> Option<SearchMatch> {
    // Every result row shows its file name, social elements included, so a match
    // in the name is always a visible one. The H1 is found in the body below.
    if let Some(file_name) = search_file_name(&element.slug) {
        if let Some((needle, start, end)) = first_match_range(&file_name, plan) {
            return Some(SearchMatch {
                field: SearchMatchField::Title,
                kind: match_kind_for_text(&file_name, needle, start, end),
                ranges: vec![full_text_search_range(&file_name, start, end)],
                excerpt: file_name,
                score: TITLE_MATCH_WEIGHT,
                explanation: match_explanation(needle),
            });
        }
    }

    if let Some(description) = description.and_then(non_empty_trimmed) {
        let normalized = normalize_excerpt_text(description);
        if let Some((needle, start, end)) = first_match_range(&normalized, plan) {
            let (excerpt, range) = excerpt_around_match(
                &normalized,
                start,
                end,
                DESCRIPTION_EXCERPT_BEFORE_CHARS,
                DESCRIPTION_EXCERPT_AFTER_CHARS,
            );
            return Some(SearchMatch {
                field: SearchMatchField::Description,
                kind: match_kind_for_text(&normalized, needle, start, end),
                excerpt,
                ranges: vec![range],
                score: DESCRIPTION_MATCH_WEIGHT,
                explanation: match_explanation(needle),
            });
        }
    }

    let normalized_body = normalize_excerpt_text(body);
    if let Some((needle, start, end)) = first_match_range(&normalized_body, plan) {
        let (excerpt, range) = excerpt_around_match(
            &normalized_body,
            start,
            end,
            DEFAULT_EXCERPT_BEFORE_CHARS,
            DEFAULT_EXCERPT_AFTER_CHARS,
        );
        return Some(SearchMatch {
            field: SearchMatchField::Body,
            kind: match_kind_for_text(&normalized_body, needle, start, end),
            excerpt,
            ranges: vec![range],
            score: BODY_MATCH_WEIGHT,
            explanation: match_explanation(needle),
        });
    }

    None
}

fn match_kind_for_text(
    text: &str,
    needle: &SearchNeedle,
    start: usize,
    end: usize,
) -> SearchMatchKind {
    if needle.kind == SearchMatchKind::Alias {
        return SearchMatchKind::Alias;
    }
    let token = &text[start..end];
    if token.eq_ignore_ascii_case(&needle.term) && is_token_end(text, end) {
        SearchMatchKind::Exact
    } else {
        SearchMatchKind::Prefix
    }
}

fn match_explanation(needle: &SearchNeedle) -> Option<String> {
    (needle.kind == SearchMatchKind::Alias).then(|| format!("alias: {}", needle.term))
}

fn full_text_search_range(text: &str, start: usize, end: usize) -> SearchTextRange {
    SearchTextRange {
        start: byte_to_char_index(text, start),
        end: byte_to_char_index(text, end),
    }
}

fn non_empty_trimmed(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn normalize_excerpt_text(input: &str) -> String {
    // Share the preview-text plain-text flattening so search excerpts never
    // surface raw markdown: `#` headings and Obsidian `![[name]]` embeds (which
    // article clips place at the top of the body) must not leak into the
    // result preview. Matching still runs over this flattened text, so excerpt
    // and highlight stay computed on one representation.
    crate::domain::element::markdown_to_plain_text(input)
}

fn first_match_range<'a>(
    text: &str,
    plan: &'a SearchPlan,
) -> Option<(&'a SearchNeedle, usize, usize)> {
    let haystack = text.to_lowercase();
    plan.needles()
        .filter_map(|needle| {
            first_prefix_token_match_range(text, &haystack, &needle.term)
                .map(|(start, end)| (needle, start, end))
        })
        .min_by_key(|(_, start, end)| (*start, usize::MAX - (*end - *start)))
}

fn first_prefix_token_match_range(
    text: &str,
    haystack: &str,
    term: &str,
) -> Option<(usize, usize)> {
    let mut search_start = 0;
    while search_start < haystack.len() {
        let relative_start = haystack[search_start..].find(term)?;
        let start = search_start + relative_start;
        let end = start + term.len();
        if text.is_char_boundary(start) && text.is_char_boundary(end) && is_token_start(text, start)
        {
            return Some((start, end));
        }
        search_start = next_char_boundary(haystack, start + 1);
    }
    None
}

fn is_token_start(text: &str, start: usize) -> bool {
    start == 0
        || text[..start]
            .chars()
            .next_back()
            .is_none_or(|ch| !ch.is_alphanumeric())
}

fn is_token_end(text: &str, end: usize) -> bool {
    end >= text.len()
        || text[end..]
            .chars()
            .next()
            .is_none_or(|ch| !ch.is_alphanumeric())
}

fn next_char_boundary(text: &str, start: usize) -> usize {
    let mut next = start.min(text.len());
    while next < text.len() && !text.is_char_boundary(next) {
        next += 1;
    }
    next
}

fn excerpt_around_match(
    text: &str,
    start: usize,
    end: usize,
    before_chars: usize,
    after_chars: usize,
) -> (String, SearchTextRange) {
    let start_char = byte_to_char_index(text, start);
    let end_char = byte_to_char_index(text, end);
    let total_chars = text.chars().count();
    let window_start_char = start_char.saturating_sub(before_chars);
    let window_end_char = (end_char + after_chars).min(total_chars);
    let window_start = byte_index_for_char(text, window_start_char);
    let window_end = byte_index_for_char(text, window_end_char);
    let prefix = if window_start > 0 { "..." } else { "" };
    let suffix = if window_end < text.len() { "..." } else { "" };
    let mut excerpt = String::new();
    excerpt.push_str(prefix);
    excerpt.push_str(&text[window_start..window_end]);
    excerpt.push_str(suffix);
    let prefix_chars = prefix.chars().count();
    let adjusted_start = prefix_chars + start_char.saturating_sub(window_start_char);
    let adjusted_end = prefix_chars + end_char.saturating_sub(window_start_char);
    (
        excerpt,
        SearchTextRange {
            start: adjusted_start,
            end: adjusted_end,
        },
    )
}

fn byte_to_char_index(text: &str, byte_index: usize) -> usize {
    text[..byte_index].chars().count()
}

fn byte_index_for_char(text: &str, char_index: usize) -> usize {
    text.char_indices()
        .nth(char_index)
        .map(|(index, _)| index)
        .unwrap_or(text.len())
}

fn search_field_to_db(field: SearchMatchField) -> &'static str {
    match field {
        SearchMatchField::Title => "title",
        SearchMatchField::Description => "description",
        SearchMatchField::Author => "author",
        SearchMatchField::Body => "body",
        SearchMatchField::Url => "url",
        SearchMatchField::Semantic => "semantic",
    }
}

fn search_field_from_db_lossy(value: &str) -> SearchMatchField {
    match value {
        "title" => SearchMatchField::Title,
        "description" => SearchMatchField::Description,
        "author" => SearchMatchField::Author,
        "body" => SearchMatchField::Body,
        "url" => SearchMatchField::Url,
        _ => SearchMatchField::Semantic,
    }
}

fn hash_text(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn vector_to_blob(vector: &[f32]) -> Vec<u8> {
    let mut blob = Vec::with_capacity(vector.len() * 4);
    for value in vector {
        blob.extend_from_slice(&value.to_le_bytes());
    }
    blob
}

fn blob_to_vector(blob: &[u8]) -> Option<Vec<f32>> {
    if !blob.len().is_multiple_of(4) {
        return None;
    }
    Some(
        blob.chunks_exact(4)
            .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
            .collect(),
    )
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut norm_a = 0.0;
    let mut norm_b = 0.0;
    for (left, right) in a.iter().zip(b.iter()) {
        dot += left * right;
        norm_a += left * left;
        norm_b += right * right;
    }
    if norm_a == 0.0 || norm_b == 0.0 {
        return 0.0;
    }
    dot / (norm_a.sqrt() * norm_b.sqrt())
}

#[cfg(not(test))]
fn production_semantic_provider() -> Option<&'static dyn SemanticEmbeddingProvider> {
    Some(&FASTEMBED_QUERY_PROVIDER)
}

#[cfg(test)]
fn production_semantic_provider() -> Option<&'static dyn SemanticEmbeddingProvider> {
    None
}

#[cfg(not(test))]
struct FastEmbedSemanticProvider {
    allow_initialize: bool,
}

#[cfg(not(test))]
static FASTEMBED_QUERY_PROVIDER: FastEmbedSemanticProvider = FastEmbedSemanticProvider {
    allow_initialize: false,
};

#[cfg(not(test))]
static FASTEMBED_WARM_PROVIDER: FastEmbedSemanticProvider = FastEmbedSemanticProvider {
    allow_initialize: true,
};

#[cfg(not(test))]
static FASTEMBED_MODEL: OnceLock<Mutex<Option<TextEmbedding>>> = OnceLock::new();

/// The turns at the one model every open space shares.
#[cfg(not(test))]
static FASTEMBED_GATE: OnceLock<EmbeddingGate> = OnceLock::new();

#[cfg(not(test))]
impl FastEmbedSemanticProvider {
    fn embed_with_prefix(&self, prefix: &str, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let usage = if prefix == "query" {
            EmbeddingUse::Query
        } else {
            EmbeddingUse::Passages
        };
        let _turn = FASTEMBED_GATE.get_or_init(EmbeddingGate::default).acquire(usage)?;
        let model = FASTEMBED_MODEL.get_or_init(|| Mutex::new(None));
        let mut model = model
            .lock()
            .map_err(|_| anyhow::anyhow!("semantic model mutex poisoned"))?;
        if model.is_none() {
            if !self.allow_initialize {
                anyhow::bail!("semantic model is not ready");
            }
            let cache_dir = fastembed_cache_dir();
            std::fs::create_dir_all(&cache_dir).with_context(|| {
                format!(
                    "failed to create fastembed cache directory {}",
                    cache_dir.display()
                )
            })?;
            *model = Some(TextEmbedding::try_new(
                InitOptions::new(EmbeddingModel::MultilingualE5Small)
                    .with_cache_dir(cache_dir)
                    .with_show_download_progress(false),
            )?);
        }
        let prefixed = texts
            .iter()
            .map(|text| format!("{prefix}: {text}"))
            .collect::<Vec<_>>();
        model
            .as_mut()
            .expect("fastembed model is initialized")
            .embed(prefixed, Some(SEARCH_EMBEDDING_BATCH))
    }
}

/// Longest a search waits for the embedding model while another space warms
/// or indexes with it (SPEC_TABS.md, В13). Past it the search answers
/// without the semantic layer.
pub const EMBEDDING_MODEL_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Who asks for the embedding model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmbeddingUse {
    /// A search a person waits on: served first, waits a bounded time.
    Query,
    /// Background warming and indexing: waits as long as it takes and lets
    /// every waiting query go first.
    Passages,
}

/// The model was busy past [`EMBEDDING_MODEL_WAIT`].
#[derive(Debug, thiserror::Error)]
#[error("the semantic model is busy with another space")]
pub struct EmbeddingBusy;

#[derive(Debug, Default)]
struct GateState {
    busy: bool,
    queries_waiting: usize,
}

/// One embedding model shared by every open space, used in turn instead of
/// failing whoever comes second (В13).
#[derive(Debug, Default)]
pub struct EmbeddingGate {
    state: std::sync::Mutex<GateState>,
    released: std::sync::Condvar,
}

/// A turn at the model; the next one starts when it drops.
#[derive(Debug)]
pub struct EmbeddingTurn<'a> {
    gate: &'a EmbeddingGate,
}

impl Drop for EmbeddingTurn<'_> {
    fn drop(&mut self) {
        self.gate
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .busy = false;
        self.gate.released.notify_all();
    }
}

impl EmbeddingGate {
    /// Wait for a turn at the model.
    ///
    /// # Errors
    /// A query still waiting after [`EMBEDDING_MODEL_WAIT`].
    pub fn acquire(&self, usage: EmbeddingUse) -> std::result::Result<EmbeddingTurn<'_>, EmbeddingBusy> {
        self.acquire_within(usage, EMBEDDING_MODEL_WAIT)
    }

    fn acquire_within(
        &self,
        usage: EmbeddingUse,
        wait: std::time::Duration,
    ) -> std::result::Result<EmbeddingTurn<'_>, EmbeddingBusy> {
        let deadline = std::time::Instant::now() + wait;
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if usage == EmbeddingUse::Query {
            state.queries_waiting += 1;
        }
        loop {
            let blocked = state.busy
                || (usage == EmbeddingUse::Passages && state.queries_waiting > 0);
            if !blocked {
                if usage == EmbeddingUse::Query {
                    state.queries_waiting -= 1;
                }
                state.busy = true;
                return Ok(EmbeddingTurn { gate: self });
            }
            if usage == EmbeddingUse::Passages {
                state = self
                    .released
                    .wait(state)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                continue;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                state.queries_waiting -= 1;
                drop(state);
                // A passage batch held back for this query may go now.
                self.released.notify_all();
                return Err(EmbeddingBusy);
            }
            state = self
                .released
                .wait_timeout(state, deadline - now)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }
}

#[cfg(not(test))]
fn fastembed_cache_dir() -> PathBuf {
    if let Some(cache_dir) = std::env::var_os("FASTEMBED_CACHE_DIR") {
        return PathBuf::from(cache_dir);
    }

    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.mine.app")
            .join("cache")
            .join("fastembed");
    }

    std::env::temp_dir()
        .join("com.mine.app")
        .join("cache")
        .join("fastembed")
}

#[cfg(not(test))]
impl SemanticEmbeddingProvider for FastEmbedSemanticProvider {
    fn model_id(&self) -> &str {
        SEARCH_EMBEDDING_MODEL_ID
    }

    fn dimension(&self) -> usize {
        SEARCH_EMBEDDING_DIM
    }

    fn embed_passages(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        self.embed_with_prefix("passage", texts)
    }

    fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
        let embeddings = self.embed_with_prefix("query", &[query.to_string()])?;
        embeddings
            .into_iter()
            .next()
            .ok_or_else(|| anyhow::anyhow!("fastembed returned no query embedding"))
    }
}

#[cfg(test)]
mod embedding_gate_tests {
    use super::{EmbeddingGate, EmbeddingUse};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    #[test]
    fn a_waiting_query_goes_before_a_waiting_passage_batch() {
        let gate = Arc::new(EmbeddingGate::default());
        let warming = gate.acquire(EmbeddingUse::Passages).unwrap();
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));

        let passages = {
            let (gate, order) = (Arc::clone(&gate), Arc::clone(&order));
            std::thread::spawn(move || {
                let _turn = gate.acquire(EmbeddingUse::Passages).unwrap();
                order.lock().unwrap().push("passages");
            })
        };
        let query = {
            let (gate, order) = (Arc::clone(&gate), Arc::clone(&order));
            std::thread::spawn(move || {
                let _turn = gate.acquire(EmbeddingUse::Query).unwrap();
                order.lock().unwrap().push("query");
            })
        };
        // The query waits for its turn before the model is free: the order
        // below is decided by the gate, not by which thread runs first.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while gate.state.lock().unwrap().queries_waiting == 0 {
            assert!(std::time::Instant::now() < deadline, "the query never asked for a turn");
            std::thread::yield_now();
        }
        drop(warming);
        query.join().unwrap();
        passages.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["query", "passages"]);
    }

    #[test]
    fn a_query_gives_up_after_the_wait_and_the_model_stays_usable() {
        let gate = EmbeddingGate::default();
        let held = gate.acquire(EmbeddingUse::Passages).unwrap();
        let started = Instant::now();
        assert!(gate
            .acquire_within(EmbeddingUse::Query, Duration::from_millis(40))
            .is_err());
        assert!(started.elapsed() >= Duration::from_millis(40));
        drop(held);
        assert!(gate.acquire(EmbeddingUse::Query).is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::domain::element::{ElementFile, FrontmatterType, DateTime, Frontmatter};
    use crate::storage::db;
    use crate::storage::index::{upsert_element, SearchMatchField, SearchMatchKind};

    struct FakeSemanticProvider;
    struct PanicSemanticProvider;

    impl SemanticEmbeddingProvider for FakeSemanticProvider {
        fn model_id(&self) -> &str {
            "test-semantic"
        }

        fn dimension(&self) -> usize {
            3
        }

        fn embed_passages(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
            Ok(texts.iter().map(|text| fake_embedding(text)).collect())
        }

        fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
            Ok(fake_embedding(query))
        }
    }

    impl SemanticEmbeddingProvider for PanicSemanticProvider {
        fn model_id(&self) -> &str {
            "panic-semantic"
        }

        fn dimension(&self) -> usize {
            3
        }

        fn embed_passages(&self, _texts: &[String]) -> Result<Vec<Vec<f32>>> {
            panic!("single-token Latin search must not warm semantic embeddings")
        }

        fn embed_query(&self, _query: &str) -> Result<Vec<f32>> {
            panic!("single-token Latin search must not run semantic query")
        }
    }

    fn fake_embedding(text: &str) -> Vec<f32> {
        let lower = text.to_lowercase();
        if lower.contains("memory")
            || lower.contains("experience")
            || lower.contains("remember")
            || lower.contains("память")
            || lower.contains("воспомин")
        {
            vec![1.0, 0.0, 0.0]
        } else if lower.contains("coffee") || lower.contains("кофе") {
            vec![0.0, 1.0, 0.0]
        } else {
            vec![0.0, 0.0, 1.0]
        }
    }

    fn test_conn() -> Connection {
        db::open_memory().unwrap()
    }

    fn make_element_full(
        slug: &str,
        frontmatter_type: &str,
        title: Option<&str>,
        saved_at: &str,
        tags: &[&str],
        body: &str,
    ) -> ElementFile {
        ElementFile {
            slug: slug.to_string(),
            frontmatter: Frontmatter {
                frontmatter_type: FrontmatterType::from_str(frontmatter_type).unwrap(),
                title: title.map(ToOwned::to_owned),
                description: None,
                url: None,
                file: None,
                thumbnail: None,
                video_covers: Vec::new(),
                tags: tags.iter().map(|tag| (*tag).to_string()).collect(),
                related_notes: Vec::new(),
                source_media: None,
                saved_at: DateTime::new(saved_at).unwrap(),
                source: None,
                width: None,
                height: None,
                author: None,
                position: None,
                color: None,
                icon: None,
            },
            body: body.to_string(),
        }
    }

    #[test]
    fn plan_expands_russian_memory_phrase_to_english_aliases() {
        let plan = SearchPlan::from_query("память как стая птиц").unwrap();
        assert_eq!(plan.groups.len(), 3);
        let query = plan.candidate_fts5_query();
        assert!(query.contains("\"memory\"*"));
        assert!(query.contains("\"flock\"*"));
        assert!(query.contains("\"birds\"*"));
        assert!(!query.contains("как"));
    }

    #[test]
    fn cyrillic_mine_query_expands_to_product_alias() {
        let plan = SearchPlan::from_query("майн").unwrap();
        let query = plan.candidate_fts5_query();
        assert!(query.contains("\"mine\"*"));
    }

    #[test]
    fn prefix_match_highlights_only_the_typed_prefix() {
        let text = "someone called Zizako Mindo inked over blank postcards";
        let plan = SearchPlan::from_query("mi").unwrap();
        let (_needle, start, end) = first_match_range(text, &plan).unwrap();
        assert_eq!(&text[start..end], "Mi");
    }

    #[test]
    fn sync_search_documents_persists_chunks_and_hashes() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-note",
                "article",
                Some("Memory Note"),
                "2026-01-01T00:00:00Z",
                &["research"],
                "A short note about memory.",
            ),
            None,
        )
        .unwrap();

        let changed = sync_search_documents(&conn).unwrap();
        assert_eq!(changed, 2);

        let chunk_count: i64 = conn
            .query_row("SELECT count(*) FROM search_chunks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(chunk_count, 2);

        let unchanged = sync_search_documents(&conn).unwrap();
        assert_eq!(unchanged, 0);
    }

    /// The revisions the sync compares: the count of the changes a document
    /// depends on, and the count the documents were last compared at.
    fn source_revisions(conn: &Connection) -> (i64, Option<i64>) {
        conn.query_row(
            "SELECT source_revision, synced_source_revision FROM search_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    }

    fn chunk_text(conn: &Connection, slug: &str) -> String {
        conn.query_row(
            "SELECT group_concat(text, ' ') FROM search_chunks WHERE slug = ?1",
            [slug],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn a_search_reads_only_the_texts_that_changed() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open_or_create(&dir.path().join("index.db")).unwrap();
        for (slug, body) in [("one", "First body."), ("two", "Second body.")] {
            upsert_element(
                &conn,
                &make_element_full(slug, "article", Some(slug), "2026-01-01T00:00:00Z", &[], body),
                None,
            )
            .unwrap();
        }
        assert_eq!(stale_search_documents(&conn).unwrap().len(), 2);
        assert!(sync_search_documents(&conn).unwrap() > 0);

        // Nothing changed: no document is stale, and nothing is compared.
        assert!(stale_search_documents(&conn).unwrap().is_empty());
        let (source, synced) = source_revisions(&conn);
        assert_eq!(synced, Some(source));
        assert_eq!(sync_search_documents(&conn).unwrap(), 0);

        // One element changed: only its document is stale and rebuilt.
        upsert_element(
            &conn,
            &make_element_full("two", "article", Some("two"), "2026-01-01T00:00:00Z", &[], "Edited body."),
            None,
        )
        .unwrap();
        let two: i64 = conn
            .query_row("SELECT id FROM elements WHERE slug = 'two'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stale_search_documents(&conn).unwrap(), vec![two]);
        assert!(sync_search_documents(&conn).unwrap() > 0);
        assert!(chunk_text(&conn, "two").contains("Edited"));
        assert!(stale_search_documents(&conn).unwrap().is_empty());
    }

    /// П2: what is synced is written in the index, not kept by the process.
    /// A new connection to an index whose documents are written compares
    /// nothing and reads no body: a body changed behind its hash, which only
    /// a read of the body could notice, leaves the document as it is.
    #[test]
    fn a_new_connection_reads_no_body_of_a_synced_document() {
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("index.db");
        {
            let conn = db::open_or_create(&index).unwrap();
            upsert_element(
                &conn,
                &make_element_full("one", "article", Some("one"), "2026-01-01T00:00:00Z", &[], "First body."),
                None,
            )
            .unwrap();
            assert!(sync_search_documents(&conn).unwrap() > 0);
            conn.execute("UPDATE elements SET body = 'Other text.' WHERE slug = 'one'", [])
                .unwrap();
        }

        let conn = db::open_or_create(&index).unwrap();
        let (source, synced) = source_revisions(&conn);
        assert_eq!(synced, Some(source));
        assert_eq!(sync_search_documents(&conn).unwrap(), 0);
        crate::storage::search_projection::read_search_snapshot(&conn, None, "body", 5, None)
            .unwrap();
        assert!(chunk_text(&conn, "one").contains("First body."));
    }

    /// A write of a field no document depends on (a preview, a collection)
    /// does not make the next search compare the stamps.
    #[test]
    fn a_change_outside_the_stamp_fields_leaves_the_documents_synced() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full("one", "article", Some("one"), "2026-01-01T00:00:00Z", &[], "First body."),
            None,
        )
        .unwrap();
        sync_search_documents(&conn).unwrap();
        let synced = source_revisions(&conn);

        conn.execute("UPDATE elements SET preview_state = 'ready', thumb_mtime = 7 WHERE slug = 'one'", [])
            .unwrap();
        // The same element indexed again with nothing changed.
        upsert_element(
            &conn,
            &make_element_full("one", "article", Some("one"), "2026-01-01T00:00:00Z", &["research"], "First body."),
            None,
        )
        .unwrap();
        assert_eq!(source_revisions(&conn), synced);

        conn.execute("UPDATE elements SET author = 'Someone' WHERE slug = 'one'", [])
            .unwrap();
        let (source, synced_at) = source_revisions(&conn);
        assert_ne!(Some(source), synced_at);
        assert_eq!(sync_search_documents(&conn).unwrap(), 3);
    }

    #[test]
    fn synced_documents_count_only_once_committed() {
        // Б2.5: a sync rolled back with its transaction is not counted as
        // done. The synced revision is written in the same transaction, so
        // it goes back with the documents and the next sync writes them.
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open_or_create(&dir.path().join("index.db")).unwrap();
        upsert_element(
            &conn,
            &make_element_full("one", "article", Some("one"), "2026-01-01T00:00:00Z", &[], "First body."),
            None,
        )
        .unwrap();

        conn.execute_batch("SAVEPOINT pending_sync").unwrap();
        assert!(sync_search_documents(&conn).unwrap() > 0);
        let (source, synced) = source_revisions(&conn);
        assert_eq!(synced, Some(source));
        conn.execute_batch("ROLLBACK TO SAVEPOINT pending_sync; RELEASE SAVEPOINT pending_sync;")
            .unwrap();
        assert_eq!(source_revisions(&conn).1, None);

        crate::storage::search_projection::read_search_snapshot(&conn, None, "first", 5, None)
            .unwrap();
        let (source, synced) = source_revisions(&conn);
        assert_eq!(synced, Some(source));
        assert!(chunk_text(&conn, "one").contains("First body"));
    }

    /// A document written before the word indexes existed has no stamp. The
    /// first sync keeps its chunks, and with them their vectors, and writes
    /// their words; a typo then finds the element.
    #[test]
    fn a_document_without_a_stamp_keeps_its_chunks_and_gets_its_words() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-body",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &[],
                "This paragraph discusses memory machines.",
            ),
            None,
        )
        .unwrap();
        sync_search_documents(&conn).unwrap();
        let chunk_ids = |conn: &Connection| -> Vec<i64> {
            conn.prepare("SELECT id FROM search_chunks ORDER BY id")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
        };
        let chunks = chunk_ids(&conn);
        // The index as version 7 left it: documents and chunks, no stamps,
        // no words, never compared.
        conn.execute_batch(
            "UPDATE search_document_state SET source_stamp = NULL;
             UPDATE search_state SET synced_source_revision = NULL;
             DELETE FROM search_words;
             INSERT INTO search_word_chunks(search_word_chunks) VALUES ('delete-all');
             INSERT INTO search_metadata_terms(search_metadata_terms) VALUES ('delete-all');",
        )
        .unwrap();

        assert_eq!(sync_search_documents(&conn).unwrap(), 0);

        assert_eq!(chunk_ids(&conn), chunks);
        assert!(stale_search_documents(&conn).unwrap().is_empty());
        let (elements, _) = search_grid_elements_with_provider(&conn, None, 0, 20, "memroy", None).unwrap();
        assert_eq!(slugs_of(&elements), vec!["memory-body"]);
    }

    /// A deleted element takes its chunks out of both word indexes, and the
    /// words of a rewritten document replace the old ones.
    #[test]
    fn the_word_indexes_follow_the_chunks() {
        let conn = test_conn();
        let mut element = make_element_full(
            "lighthouse",
            "article",
            None,
            "2026-01-01T00:00:00Z",
            &[],
            "A lighthouse keeper writes letters.",
        );
        element.frontmatter.author = Some("Virginia Woolf".to_string());
        upsert_element(&conn, &element, None).unwrap();
        sync_search_documents(&conn).unwrap();
        let chunks_with = |table: &str, word: &str| -> i64 {
            conn.query_row(
                &format!("SELECT count(*) FROM {table} WHERE {table} MATCH ?1"),
                [fts5_term(word)],
                |row| row.get(0),
            )
            .unwrap()
        };
        // The dictionary holds the words of four characters or more; the
        // author index holds every word of the author.
        let dictionary: Vec<String> = conn
            .prepare("SELECT word FROM search_words ORDER BY word")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            dictionary,
            vec!["keeper", "letters", "lighthouse", "virginia", "woolf", "writes"]
        );
        assert_eq!(chunks_with("search_word_chunks", "lighthouse"), 2);
        assert_eq!(chunks_with("search_metadata_terms", "woolf"), 1);
        assert_eq!(chunks_with("search_metadata_terms", "lighthouse"), 0);

        element.body = "A harbour keeper writes letters.".to_string();
        upsert_element(&conn, &element, None).unwrap();
        sync_search_documents(&conn).unwrap();
        // The file name still holds the word; the body no longer does.
        assert_eq!(chunks_with("search_word_chunks", "lighthouse"), 1);
        assert_eq!(chunks_with("search_word_chunks", "harbour"), 1);

        conn.execute("DELETE FROM elements WHERE slug = 'lighthouse'", []).unwrap();
        assert_eq!(chunks_with("search_word_chunks", "harbour"), 0);
        assert_eq!(chunks_with("search_word_chunks", "lighthouse"), 0);
        assert_eq!(chunks_with("search_metadata_terms", "woolf"), 0);
    }

    #[test]
    fn semantic_only_result_uses_excerpt_without_fake_highlight() {
        let conn = test_conn();
        // The route's collection has a page: its links are memberships
        // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К9).
        crate::storage::index::upsert_channel(
            &conn,
            &crate::domain::channel::Channel::new("research", DateTime::new("2026-01-01T00:00:00Z").unwrap())
                .unwrap(),
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "experience-archive",
                "article",
                Some("Neural archive"),
                "2026-01-01T00:00:00Z",
                &["research"],
                "A neural archive keeps experience available for later recall.",
            ),
            None,
        )
        .unwrap();

        let provider = FakeSemanticProvider;
        warm_search_index(&conn, Some(&provider)).unwrap();
        let (elements, has_more) = search_grid_elements_with_provider(
            &conn,
            Some("research"),
            0,
            20,
            "воспоминания",
            Some(&provider),
        )
        .unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "experience-archive");
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Semantic);
        assert_eq!(search_match.kind, SearchMatchKind::Semantic);
        assert!(search_match.ranges.is_empty());
        assert!(search_match.excerpt.contains("experience"));
    }

    /// Two pictures whose previews wait and one article, each with a
    /// description, as the preview pass leaves them: one picture's file is in
    /// iCloud, the other's preview file cannot be read
    /// (SPEC_SEARCH.md, «Строка результата»).
    fn space_with_marked_previews() -> Connection {
        let conn = test_conn();
        for (slug, kind, description, body, file) in [
            ("cloud-photo", "image", "Harbor lighthouse experience", "", Some("Media/cloud.jpg")),
            ("broken-photo", "image", "Harbor pier experience", "", Some("Media/broken.jpg")),
            ("cloud-article", "article", "Keepers of the light", "The harbor keepers of the lighthouse.", None),
        ] {
            let mut element =
                make_element_full(slug, kind, Some(slug), "2026-01-01T00:00:00Z", &[], body);
            element.frontmatter.description = Some(description.to_string());
            element.frontmatter.file = file.map(ToOwned::to_owned);
            upsert_element(&conn, &element, None).unwrap();
        }
        for (slug, kind) in [
            ("cloud-photo", "content_in_cloud"),
            ("broken-photo", "unreadable_artifact"),
            ("cloud-article", "content_in_cloud"),
        ] {
            conn.execute(
                "UPDATE elements SET preview_state = 'failed', preview_error_kind = ?2 WHERE slug = ?1",
                params![slug, kind],
            )
            .unwrap();
        }
        conn
    }

    /// The element of `found` named `slug`, checked to be the feed's row of
    /// it with a match on top: the marks, the preview and every other field.
    fn found_as_in_feed<'a>(conn: &Connection, found: &'a [LightElement], slug: &str) -> &'a LightElement {
        let element = found
            .iter()
            .find(|element| element.slug == slug)
            .unwrap_or_else(|| panic!("{slug} is not found in {:?}", found.iter().map(|e| &e.slug).collect::<Vec<_>>()));
        let feed = grid_rows_by_slug(conn, &[slug.to_string()]).unwrap();
        let without_match = LightElement { search_match: None, ..element.clone() };
        assert_eq!(feed, vec![without_match], "the search row of {slug} is the feed's");
        element
    }

    fn assert_marks(conn: &Connection, found: &[LightElement]) {
        let cloud = found_as_in_feed(conn, found, "cloud-photo");
        assert!(cloud.content_in_cloud && !cloud.preview_unreadable, "{cloud:?}");
        let broken = found_as_in_feed(conn, found, "broken-photo");
        assert!(broken.preview_unreadable && !broken.content_in_cloud, "{broken:?}");
    }

    #[test]
    fn lexical_search_marks_icloud_and_unreadable_previews_and_keeps_its_text() {
        let conn = space_with_marked_previews();
        let (found, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "harbor", None).unwrap();
        assert_marks(&conn, &found);
        assert!(found.iter().all(|element| {
            element.search_match.as_ref().is_some_and(|m| m.kind != SearchMatchKind::Fuzzy)
        }));

        let cloud = found_as_in_feed(&conn, &found, "cloud-photo");
        let cloud_match = cloud.search_match.as_ref().unwrap();
        assert_eq!(cloud_match.field, SearchMatchField::Description);
        assert_eq!(cloud_match.excerpt, "Harbor lighthouse experience");

        let article = found_as_in_feed(&conn, &found, "cloud-article");
        assert!(article.content_in_cloud);
        assert_eq!(article.body, "The harbor keepers of the lighthouse.");
        let article_match = article.search_match.as_ref().unwrap();
        assert_eq!(article_match.field, SearchMatchField::Body);
        assert!(article_match.excerpt.contains("harbor keepers"), "{article_match:?}");
    }

    #[test]
    fn typo_tolerant_search_marks_icloud_and_unreadable_previews() {
        let conn = space_with_marked_previews();
        // `harbr` is in no element: they are found by the typo alone.
        let (found, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "harbr", None).unwrap();
        assert!(found.iter().all(|element| {
            element.search_match.as_ref().is_some_and(|m| m.kind == SearchMatchKind::Fuzzy)
        }));
        assert_marks(&conn, &found);
    }

    #[test]
    fn semantic_search_marks_icloud_and_unreadable_previews() {
        let conn = space_with_marked_previews();
        let provider = FakeSemanticProvider;
        warm_search_index(&conn, Some(&provider)).unwrap();
        let (found, _) = search_grid_elements_with_provider(
            &conn,
            None,
            0,
            20,
            "воспоминания",
            Some(&provider),
        )
        .unwrap();
        assert!(found.iter().all(|element| {
            element.search_match.as_ref().is_some_and(|m| m.kind == SearchMatchKind::Semantic)
        }));
        assert_marks(&conn, &found);
    }

    #[test]
    fn search_exposes_preview_only_after_ready_state() {
        let conn = test_conn();
        let mut element = make_element_full(
            "preview-ready",
            "image",
            Some("Preview ready"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.file = Some("photo.jpg".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let (stale, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "preview", None).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].preview_manifest, None);

        conn.execute(
            "INSERT INTO source_index_state (slug, source_kind, source_stamp)
             VALUES ('preview-ready', 'element', 'source-v1')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE elements
             SET preview_state = 'ready', preview_source_stamp = 'source-v1'
             WHERE slug = 'preview-ready'",
            [],
        )
        .unwrap();
        let (ready, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "preview", None).unwrap();
        assert!(ready[0].preview_manifest.is_some());
    }

    /// A preview built once and only marked for recomputation stays drawn in
    /// the results, as in the feed (SPEC_STORAGE.md: search carries the feed's
    /// preview publication predicate).
    #[test]
    fn search_draws_a_preview_marked_for_recomputation_as_the_feed_does() {
        let conn = space_with_marked_previews();
        conn.execute(
            "UPDATE elements
             SET preview_state = 'stale', preview_source_stamp = 'built-before',
                 preview_error_kind = NULL, preview_manifest = '{\"kind\":\"image\"}'
             WHERE slug = 'cloud-photo'",
            [],
        )
        .unwrap();
        for query in ["harbor", "harbr"] {
            let (found, _) =
                search_grid_elements_with_provider(&conn, None, 0, 20, query, None).unwrap();
            let photo = found_as_in_feed(&conn, &found, "cloud-photo");
            assert_eq!(photo.preview_manifest.as_deref(), Some("{\"kind\":\"image\"}"), "{query}");
        }
    }

    #[test]
    fn body_excerpt_omits_raw_wikilink_and_heading() {
        // Article clip: H1 + an inline-media wikilink at the top of the body.
        // A body-term match must yield a clean excerpt — no `![[...]]`, no `#`.
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "ai-labor-market",
                "article",
                Some("Как искусственный интеллект повлияет на рынок труда"),
                "2026-01-01T00:00:00Z",
                &["research"],
                "# Как искусственный интеллект повлияет на рынок труда\n\n![[Как искусственный интеллект повлияет на рынок труда (image 1).webp]]\n\nSmith Collection / Gado / Getty Images\n\nАмериканский The Wall Street Journal провёл опрос экономистов.",
            ),
            None,
        )
        .unwrap();

        warm_search_index(&conn, None).unwrap();
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "экономистов", None).unwrap();

        let element = elements
            .iter()
            .find(|element| element.slug == "ai-labor-market")
            .expect("article present in results");
        let search_match = element.search_match.as_ref().expect("body match present");
        assert_eq!(search_match.field, SearchMatchField::Body);
        assert!(
            !search_match.excerpt.contains("![["),
            "excerpt leaked a raw wikilink: {}",
            search_match.excerpt
        );
        assert!(!search_match.excerpt.contains(".webp"));
        assert!(search_match.excerpt.contains("экономистов"));
    }

    fn highlighted_text(search_match: &SearchMatch) -> String {
        let range = search_match.ranges.first().expect("a visible range");
        search_match
            .excerpt
            .chars()
            .skip(range.start)
            .take(range.end - range.start)
            .collect()
    }

    fn title_chunk_text(conn: &Connection, slug: &str) -> String {
        conn.query_row(
            "SELECT text FROM search_chunks WHERE slug = ?1 AND field = 'title'",
            [slug],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn title_field_is_the_file_name_and_the_h1_is_found_through_the_body() {
        // Search names a result by its file name (05.10.2026): the `title`
        // field is the slug's last segment, the note's H1 is body text.
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "Elements/Шуховская башня",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &[],
                "# Radio tower\n\nSteel lattice over Shabolovka.",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "Elements/tower-notes",
                "article",
                None,
                "2026-01-02T00:00:00Z",
                &[],
                "# Шуховская башня\n\nГиперболоидная конструкция на Шаболовке.",
            ),
            None,
        )
        .unwrap();
        warm_search_index(&conn, None).unwrap();

        assert_eq!(title_chunk_text(&conn, "Elements/Шуховская башня"), "Шуховская башня");
        assert_eq!(title_chunk_text(&conn, "Elements/tower-notes"), "tower-notes");
        let body_chunk: String = conn
            .query_row(
                "SELECT text FROM search_chunks WHERE slug = 'Elements/tower-notes' AND field = 'body'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(body_chunk.starts_with("Шуховская башня"), "{body_chunk}");

        // The H1 of an element named otherwise is still found, the snippet shows it.
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "шуховская", None).unwrap();
        let slugs = elements.iter().map(|element| element.slug.as_str()).collect::<Vec<_>>();
        assert_eq!(slugs, vec!["Elements/Шуховская башня", "Elements/tower-notes"]);

        let name_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(name_match.field, SearchMatchField::Title);
        assert_eq!(name_match.excerpt, "Шуховская башня");
        assert_eq!(highlighted_text(name_match), "Шуховская");

        let heading_match = elements[1].search_match.as_ref().unwrap();
        assert_eq!(heading_match.field, SearchMatchField::Body);
        assert!(heading_match.excerpt.starts_with("Шуховская башня"), "{}", heading_match.excerpt);
        assert_eq!(highlighted_text(heading_match), "Шуховская");

        // A word only in the H1 of the element named after the tower: body match.
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "radio", None).unwrap();
        assert_eq!(elements.len(), 1);
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Body);
        assert_eq!(highlighted_text(search_match), "Radio");
    }

    #[test]
    fn a_typo_in_the_file_name_is_a_fuzzy_title_match_over_the_name() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "Elements/Lighthouse keeper",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &[],
                "# Coastal notes\n\nNothing about the name here.",
            ),
            None,
        )
        .unwrap();

        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "lighthuose", None).unwrap();

        assert_eq!(elements.len(), 1);
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Title);
        assert_eq!(search_match.kind, SearchMatchKind::Fuzzy);
        assert_eq!(search_match.excerpt, "Lighthouse keeper");
        assert_eq!(highlighted_text(search_match), "Lighthouse");
    }

    #[test]
    fn an_index_cut_from_the_visible_title_resyncs_chunks_and_embeddings() {
        // An index written before 05.10.2026 holds the H1 as the title chunk.
        // Its document hash no longer matches, so the next sync rewrites the
        // chunks and the embeddings follow. Like every index written before
        // schema 8, it has no stamps and was never compared: the first sync
        // reads each of its documents.
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "Elements/tower-notes",
                "article",
                None,
                "2026-01-01T00:00:00Z",
                &[],
                "# Шуховская башня\n\nA memory of steel lattice.",
            ),
            None,
        )
        .unwrap();
        let provider = FakeSemanticProvider;
        warm_search_index(&conn, Some(&provider)).unwrap();

        let old_title = "Шуховская башня";
        conn.execute(
            "UPDATE search_chunks SET text = ?1, text_hash = ?2 WHERE field = 'title'",
            params![old_title, hash_text(old_title)],
        )
        .unwrap();
        conn.execute_batch(
            "UPDATE search_embeddings SET text_hash = (
                 SELECT text_hash FROM search_chunks WHERE search_chunks.id = chunk_id
             );
             UPDATE search_document_state
                SET document_hash = 'written-before-05.10.2026', source_stamp = NULL;
             UPDATE search_state SET synced_source_revision = NULL;",
        )
        .unwrap();

        assert!(warm_search_index(&conn, Some(&provider)).unwrap() > 0);

        assert_eq!(title_chunk_text(&conn, "Elements/tower-notes"), "tower-notes");
        let (chunks, embedded, current): (i64, i64, i64) = conn
            .query_row(
                "SELECT
                    (SELECT count(*) FROM search_chunks),
                    (SELECT count(*) FROM search_embeddings),
                    (SELECT count(*) FROM search_embeddings e
                     JOIN search_chunks c ON c.id = e.chunk_id AND c.text_hash = e.text_hash)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(chunks, 2);
        assert_eq!(embedded, chunks);
        assert_eq!(current, chunks);
    }

    #[test]
    fn single_latin_token_query_does_not_inject_semantic_only_results() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-title",
                "article",
                Some("Memory"),
                "2026-01-01T00:00:00Z",
                &[],
                "Plain title hit.",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "semantic-body",
                "article",
                Some("Archive"),
                "2026-01-02T00:00:00Z",
                &[],
                "A neural archive keeps experience available for later recall.",
            ),
            None,
        )
        .unwrap();

        let provider = FakeSemanticProvider;
        warm_search_index(&conn, Some(&provider)).unwrap();
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "memory", Some(&provider))
                .unwrap();

        assert_eq!(
            elements
                .iter()
                .map(|element| element.slug.as_str())
                .collect::<Vec<_>>(),
            vec!["memory-title"]
        );
    }

    #[test]
    fn single_latin_token_query_bypasses_semantic_provider() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-title",
                "article",
                Some("Memory"),
                "2026-01-01T00:00:00Z",
                &[],
                "Plain title hit.",
            ),
            None,
        )
        .unwrap();

        let provider = PanicSemanticProvider;
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "memory", Some(&provider))
                .unwrap();

        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "memory-title");
    }

    /// An element for the one-character tests: `slug` names its file, the rest
    /// of it can hold the letter anywhere but in a word of that name.
    fn upsert_initial_element(
        conn: &Connection,
        slug: &str,
        saved_at: &str,
        description: Option<&str>,
        author: Option<&str>,
        url: Option<&str>,
        body: &str,
    ) {
        let mut element = make_element_full(slug, "article", None, saved_at, &[], body);
        element.frontmatter.description = description.map(ToOwned::to_owned);
        element.frontmatter.author = author.map(ToOwned::to_owned);
        element.frontmatter.url = url.map(ToOwned::to_owned);
        upsert_element(conn, &element, None).unwrap();
    }

    /// SPEC_STORAGE.md, «Прагмы»: the sync of search documents reads each
    /// document before it writes it, and it waits for another writer of the
    /// index. Its savepoint outside a transaction began one by `BEGIN`, which
    /// was refused at its first write, `database is locked` or 517.
    #[test]
    fn the_sync_of_search_documents_waits_for_another_writer() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        let conn = db::open_or_create(&path).unwrap();
        upsert_initial_element(&conn, "memory-note", "2026-01-01T00:00:00Z", None, None, None, "A note about memory.");

        let synced = db::busy_index::while_another_connection_writes(
            &conn,
            &path,
            db::busy_index::ANOTHER_WRITE,
            || sync_search_documents(&conn),
        );

        assert!(synced.as_ref().is_ok_and(|changed| *changed > 0), "{synced:?}");
    }

    fn slugs_of(elements: &[LightElement]) -> Vec<&str> {
        elements.iter().map(|element| element.slug.as_str()).collect()
    }

    /// One character searches names only (user's decision of 15.11.2026): a
    /// word of the file name starting with it, case aside, newest first; the
    /// text, the H1, the description, the author, the address and meaning
    /// find nothing, and the semantic provider is never asked.
    #[test]
    fn one_character_finds_file_names_with_a_word_starting_with_it_newest_first() {
        let conn = test_conn();
        upsert_initial_element(&conn, "Elements/Город света", "2026-01-03T00:00:00Z", None, None, None, "Plain body.");
        upsert_initial_element(&conn, "Elements/Старый город", "2026-01-05T00:00:00Z", None, None, None, "Plain body.");
        upsert_initial_element(&conn, "Elements/огород", "2026-01-09T00:00:00Z", None, None, None, "Plain body.");
        upsert_initial_element(
            &conn,
            "Elements/Notes",
            "2026-01-10T00:00:00Z",
            Some("Город в описании"),
            Some("Горький"),
            Some("https://gorod.example/г"),
            "# Город в заголовке\n\nГород в тексте.",
        );

        let provider = PanicSemanticProvider;
        let (elements, has_more) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "г", Some(&provider)).unwrap();
        assert!(!has_more);
        assert_eq!(slugs_of(&elements), ["Elements/Старый город", "Elements/Город света"]);

        let (upper, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, " Г ", Some(&provider)).unwrap();
        assert_eq!(slugs_of(&upper), slugs_of(&elements), "case and the trimmed spaces aside");

        let found = elements[0].search_match.as_ref().unwrap();
        assert_eq!(found.field, SearchMatchField::Title);
        assert_eq!(found.excerpt, "Старый город");
        assert_eq!(found.ranges, vec![SearchTextRange { start: 7, end: 8 }]);
        assert_eq!(elements[1].search_match.as_ref().unwrap().ranges, vec![SearchTextRange { start: 0, end: 1 }]);
    }

    /// The character is the start of a word, not a word: no stop word drops
    /// it, no transliteration widens it, and a digit counts as a letter.
    #[test]
    fn one_character_has_no_stop_words_and_no_transliteration() {
        let conn = test_conn();
        upsert_initial_element(&conn, "Elements/A frame house", "2026-01-01T00:00:00Z", None, None, None, "");
        upsert_initial_element(&conn, "Elements/Gorod", "2026-01-02T00:00:00Z", None, None, None, "");
        upsert_initial_element(&conn, "Elements/2025 plans", "2026-01-03T00:00:00Z", None, None, None, "");
        upsert_initial_element(&conn, "Elements/Year 2025", "2026-01-04T00:00:00Z", None, None, None, "");

        let provider = PanicSemanticProvider;
        let search = |query: &str| {
            search_grid_elements_with_provider(&conn, None, 0, 20, query, Some(&provider)).unwrap().0
        };
        assert_eq!(slugs_of(&search("a")), ["Elements/A frame house"], "the stop word `a` is a letter here");
        assert!(search("г").is_empty(), "`г` is not `g*`");
        assert_eq!(slugs_of(&search("2")), ["Elements/Year 2025", "Elements/2025 plans"]);
    }

    /// A character that is neither a letter nor a digit is still waiting,
    /// as before (SPEC_SEARCH_OVERLAY.md, «Минимальная длина запроса»).
    #[test]
    fn one_character_that_is_no_letter_or_digit_finds_nothing() {
        let conn = test_conn();
        upsert_initial_element(&conn, "Elements/#tag and - dash", "2026-01-01T00:00:00Z", None, None, None, "# - .");
        let provider = PanicSemanticProvider;
        for query in ["#", "-", ".", "\"", "*"] {
            let (elements, has_more) =
                search_grid_elements_with_provider(&conn, None, 0, 20, query, Some(&provider)).unwrap();
            assert!(elements.is_empty() && !has_more, "{query:?}");
        }
    }

    /// Pages of a one-character search follow the overlay's paging: `limit`
    /// rows from `offset`, `has_more` while more names match.
    #[test]
    fn one_character_pages_by_offset_and_limit() {
        let conn = test_conn();
        for day in 1..=5 {
            upsert_initial_element(&conn, &format!("Elements/Note {day}"), &format!("2026-01-0{day}T00:00:00Z"), None, None, None, "");
        }
        let (first, has_more) =
            search_grid_elements_prepared(&conn, None, 0, 2, "n", &mut SearchRun::unobserved()).unwrap();
        assert_eq!(slugs_of(&first), ["Elements/Note 5", "Elements/Note 4"]);
        assert!(has_more);
        let (last, has_more) =
            search_grid_elements_prepared(&conn, None, 4, 2, "n", &mut SearchRun::unobserved()).unwrap();
        assert_eq!(slugs_of(&last), ["Elements/Note 1"]);
        assert!(!has_more);
    }

    /// From two characters on, the full search is unchanged: the text and
    /// the description find elements again, with the ranking as before.
    #[test]
    fn two_characters_keep_the_full_search() {
        let conn = test_conn();
        upsert_initial_element(&conn, "Elements/Город света", "2026-01-03T00:00:00Z", None, None, None, "Plain body.");
        upsert_initial_element(&conn, "Elements/Notes", "2026-01-10T00:00:00Z", Some("Город в описании"), None, None, "Город в тексте.");
        let provider = PanicSemanticProvider;
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "го", Some(&provider)).unwrap();
        assert_eq!(slugs_of(&elements), ["Elements/Город света", "Elements/Notes"]);
        assert_eq!(elements[1].search_match.as_ref().unwrap().field, SearchMatchField::Description);
    }

    /// The speed of a one-character search on a large space: 10 000 elements
    /// whose names start with the same few letters, so the letter matches
    /// thousands of them. The limit is the search's (SPEC_SEARCH.md,
    /// Performance Contract: first results under 100 ms on a warm index), an
    /// optimised build's: a speed test, run by `test:rust-speed` alone
    /// (ARCHITECTURE.md, «Тесты скорости Rust»).
    #[test]
    #[ignore = "asserts a speed limit of an optimised build: bun run test:rust-speed"]
    fn a_one_character_search_of_a_large_space_answers_within_its_limit() {
        const ELEMENTS: usize = 10_000;
        const READS: usize = 12;
        const LIMIT: std::time::Duration = std::time::Duration::from_millis(100);
        let words = ["город", "дом", "сад", "Garden", "house", "street", "мост", "река"];
        let conn = test_conn();
        conn.execute_batch("BEGIN").unwrap();
        for element in 0..ELEMENTS {
            let name = format!("{} {} {element}", words[element % words.len()], words[(element / 8) % words.len()]);
            let saved_at = format!("2026-01-01T{:02}:{:02}:{:02}Z", element / 3600 % 24, element / 60 % 60, element % 60);
            let body = format!("Текст заметки {element}: город, дом и сад вдоль реки.");
            upsert_initial_element(&conn, &format!("Elements/{name}"), &saved_at, None, None, None, &body);
        }
        conn.execute_batch("COMMIT").unwrap();
        sync_search_documents(&conn).unwrap();

        let time = |query: &str| {
            let mut timings = Vec::with_capacity(READS);
            let mut found = (0, false);
            for _ in 0..READS {
                let started = std::time::Instant::now();
                let (elements, has_more) =
                    search_grid_elements_prepared(&conn, None, 0, 200, query, &mut SearchRun::unobserved()).unwrap();
                timings.push(started.elapsed());
                found = (elements.len(), has_more);
            }
            timings.sort();
            (timings[READS / 2], timings[READS - 1], found)
        };
        let (median, slowest, found) = time("г");
        assert_eq!(found, (200, true));
        let (two_median, two_slowest, _) = time("го");
        eprintln!(
            "one-character search, {ELEMENTS} elements: median {median:?}, slowest {slowest:?}; two characters: median {two_median:?}, slowest {two_slowest:?}; limit {LIMIT:?}, asserted",
        );
        assert!(slowest <= LIMIT, "one-character search {slowest:?} over {LIMIT:?} (median {median:?})");
    }

    #[test]
    fn short_cyrillic_query_bypasses_semantic_provider() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "available-title",
                "article",
                Some("Available notes"),
                "2026-01-01T00:00:00Z",
                &[],
                "Plain lexical alias hit.",
            ),
            None,
        )
        .unwrap();

        let provider = PanicSemanticProvider;
        let (elements, has_more) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "ав", Some(&provider)).unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "available-title");
        assert_eq!(
            elements[0].search_match.as_ref().unwrap().kind,
            SearchMatchKind::Alias
        );
    }

    #[test]
    fn alias_title_match_outranks_semantic_body_match() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-title",
                "article",
                Some("Memory"),
                "2026-01-01T00:00:00Z",
                &[],
                "Plain title hit.",
            ),
            None,
        )
        .unwrap();
        upsert_element(
            &conn,
            &make_element_full(
                "semantic-body",
                "article",
                Some("Archive"),
                "2026-01-02T00:00:00Z",
                &[],
                "A neural archive keeps experience available for later recall.",
            ),
            None,
        )
        .unwrap();

        let provider = FakeSemanticProvider;
        warm_search_index(&conn, Some(&provider)).unwrap();
        let (elements, _) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "память", Some(&provider))
                .unwrap();

        assert_eq!(elements[0].slug, "memory-title");
        assert!(elements.iter().any(|element| element.slug == "semantic-body"));
    }

    #[test]
    fn fuzzy_typo_match_returns_real_text_range() {
        let conn = test_conn();
        upsert_element(
            &conn,
            &make_element_full(
                "memory-body",
                "article",
                Some("Archive"),
                "2026-01-01T00:00:00Z",
                &[],
                "This paragraph discusses memory machines.",
            ),
            None,
        )
        .unwrap();

        let (elements, has_more) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "memroy", None).unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.kind, SearchMatchKind::Fuzzy);
        let range = search_match.ranges.first().unwrap();
        let highlighted = search_match
            .excerpt
            .chars()
            .skip(range.start)
            .take(range.end - range.start)
            .collect::<String>();
        assert_eq!(highlighted, "memory");
    }

    #[test]
    fn author_match_returns_element_without_visible_highlight_ranges() {
        let conn = test_conn();
        let mut element = make_element_full(
            "author-only",
            "article",
            Some("Unrelated title"),
            "2026-01-01T00:00:00Z",
            &[],
            "No visible body match.",
        );
        element.frontmatter.author = Some("@poetengineer__".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let (elements, has_more) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "poet", None).unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "author-only");
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Author);
        assert_eq!(search_match.kind, SearchMatchKind::Prefix);
        assert!(search_match.ranges.is_empty());
    }

    #[test]
    fn url_match_returns_element_without_visible_highlight_ranges() {
        let conn = test_conn();
        let mut element = make_element_full(
            "url-only",
            "link",
            Some("Unrelated title"),
            "2026-01-01T00:00:00Z",
            &[],
            "",
        );
        element.frontmatter.url = Some("https://example.com/memory-lab".to_string());
        upsert_element(&conn, &element, None).unwrap();

        let (elements, has_more) =
            search_grid_elements_with_provider(&conn, None, 0, 20, "example", None).unwrap();

        assert!(!has_more);
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0].slug, "url-only");
        let search_match = elements[0].search_match.as_ref().unwrap();
        assert_eq!(search_match.field, SearchMatchField::Url);
        assert_eq!(search_match.kind, SearchMatchKind::Exact);
        assert!(search_match.ranges.is_empty());
    }

    /// A generated space: half its elements are pictures with a short
    /// description or none, a quarter links with an address, 15 % articles,
    /// 10 % posts with an author; every element is in up to three of its
    /// collections. The words come from a vocabulary of Latin and Cyrillic
    /// words drawn by Zipf's law, as the words of a real text are.
    struct TextSpace {
        _dir: tempfile::TempDir,
        index: std::path::PathBuf,
        /// The vocabulary, most frequent word first.
        words: Vec<String>,
    }

    #[derive(Clone, Copy)]
    struct TextSpaceSize {
        elements: usize,
        words: usize,
        collections: usize,
        text_bytes: usize,
    }

    /// The size the search limits are set for (AUDIT_PERFORMANCE.md, plan
    /// row 2 and Пр6): 10 000 elements with 30 MB of text, articles of 2 to
    /// 38 KB.
    const LARGE_TEXT_SPACE: TextSpaceSize = TextSpaceSize {
        elements: 10_000,
        words: 20_000,
        collections: 100,
        text_bytes: 30_000_000,
    };

    /// A fixed sequence of numbers: the same space on every run.
    struct Sequence(u64);

    impl Sequence {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn below(&mut self, bound: usize) -> usize {
            (self.next() % bound as u64) as usize
        }
    }

    fn text_space_vocabulary(sequence: &mut Sequence, size: usize) -> Vec<String> {
        const LATIN: (&[&str], &[&str]) = (
            &["b", "c", "d", "f", "g", "h", "k", "l", "m", "n", "p", "r", "s", "t", "v", "st", "tr", "ch"],
            &["a", "e", "i", "o", "u", "ea", "ou"],
        );
        const CYRILLIC: (&[&str], &[&str]) = (
            &["б", "в", "г", "д", "ж", "з", "к", "л", "м", "н", "п", "р", "с", "т", "ст", "пр"],
            &["а", "е", "и", "о", "у", "ы", "я"],
        );
        let mut seen = std::collections::HashSet::new();
        let mut words = Vec::with_capacity(size);
        while words.len() < size {
            let (consonants, vowels) = if sequence.below(3) == 0 { CYRILLIC } else { LATIN };
            let mut word = String::new();
            for _ in 0..=sequence.below(4) {
                word.push_str(consonants[sequence.below(consonants.len())]);
                word.push_str(vowels[sequence.below(vowels.len())]);
            }
            if sequence.below(2) == 0 {
                word.push_str(consonants[sequence.below(consonants.len())]);
            }
            if !is_stop_word(&word) && seen.insert(word.clone()) {
                words.push(word);
            }
        }
        words
    }

    /// Draws words by Zipf's law: the word of rank `r` comes `1 / r` as often
    /// as the first.
    struct ZipfWords<'a> {
        words: &'a [String],
        cumulative: Vec<f64>,
    }

    impl<'a> ZipfWords<'a> {
        fn new(words: &'a [String]) -> Self {
            let mut total = 0.0;
            let cumulative = (1..=words.len())
                .map(|rank| {
                    total += 1.0 / rank as f64;
                    total
                })
                .collect();
            Self { words, cumulative }
        }

        fn word(&self, sequence: &mut Sequence) -> &'a str {
            let total = self.cumulative[self.cumulative.len() - 1];
            let at = (sequence.next() % 1_000_000_007) as f64 / 1_000_000_007.0 * total;
            let rank = self.cumulative.partition_point(|sum| *sum < at);
            &self.words[rank.min(self.words.len() - 1)]
        }

        fn sentence(&self, sequence: &mut Sequence, words: usize) -> String {
            let mut sentence = String::new();
            for index in 0..words {
                if index > 0 {
                    sentence.push(' ');
                }
                sentence.push_str(self.word(sequence));
            }
            sentence
        }

        fn text(&self, sequence: &mut Sequence, bytes: usize) -> String {
            let mut text = String::with_capacity(bytes + 64);
            while text.len() < bytes {
                if sequence.below(12) == 0 {
                    text.push_str("## ");
                    text.push_str(&self.sentence(sequence, 4));
                    text.push_str("\n\n");
                }
                let words = 30 + sequence.below(60);
                text.push_str(&self.sentence(sequence, words));
                text.push_str(".\n\n");
            }
            text
        }
    }

    /// Build the space and its search documents.
    fn text_space(size: TextSpaceSize) -> TextSpace {
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("index.db");
        let conn = db::open_or_create(&index).unwrap();
        let mut sequence = Sequence(0x9E37_79B9_7F4A_7C15);
        let words = text_space_vocabulary(&mut sequence, size.words);
        let zipf = ZipfWords::new(&words);
        // The articles are 15 % of the elements and hold the text.
        let article_bytes = size.text_bytes / (size.elements * 3 / 20);
        let mut text_bytes = 0;

        conn.execute_batch("BEGIN").unwrap();
        for collection in 0..size.collections {
            crate::storage::index::upsert_channel(
                &conn,
                &crate::domain::channel::Channel::new(
                    &format!("collection-{collection}"),
                    DateTime::new("2026-01-01T00:00:00Z").unwrap(),
                )
                .unwrap(),
            )
            .unwrap();
        }
        for number in 0..size.elements {
            let name = format!("Elements/{} {} {number}", zipf.word(&mut sequence), zipf.word(&mut sequence));
            let saved_at = format!(
                "2026-{:02}-{:02}T{:02}:{:02}:{:02}Z",
                1 + number / 28 / 24 / 60 % 12,
                1 + number / 24 / 60 % 28,
                number / 60 % 24,
                number % 60,
                number % 60,
            );
            let tags: BTreeSet<String> = (0..sequence.below(4))
                .map(|_| format!("collection-{}", sequence.below(size.collections)))
                .collect();
            let tags: Vec<&str> = tags.iter().map(String::as_str).collect();
            let (frontmatter_type, body) = match number % 20 {
                0..=9 => ("image", String::new()),
                10..=14 => ("link", String::new()),
                15..=17 => {
                    // From 2 KB to twice the mean less 2 KB: the mean holds.
                    let bytes = 2_000 + sequence.below(2 * article_bytes - 4_000);
                    ("article", zipf.text(&mut sequence, bytes))
                }
                _ => {
                    let bytes = 200 + sequence.below(400);
                    ("article", zipf.text(&mut sequence, bytes))
                }
            };
            text_bytes += body.len();
            let mut element = make_element_full(&name, frontmatter_type, None, &saved_at, &tags, &body);
            match number % 20 {
                0..=9 if number % 2 == 0 => {
                    element.frontmatter.description = Some(zipf.sentence(&mut sequence, 8));
                }
                10..=14 => {
                    element.frontmatter.description = Some(zipf.sentence(&mut sequence, 18));
                    element.frontmatter.url = Some(format!(
                        "https://{}.example/{}-{}",
                        zipf.word(&mut sequence),
                        zipf.word(&mut sequence),
                        zipf.word(&mut sequence),
                    ));
                }
                15..=17 if number % 2 == 0 => {
                    element.frontmatter.author = Some(zipf.sentence(&mut sequence, 2));
                }
                18..=19 => {
                    element.frontmatter.author =
                        Some(format!("@{}_{}", zipf.word(&mut sequence), zipf.word(&mut sequence)));
                }
                _ => {}
            }
            upsert_element(&conn, &element, None).unwrap();
        }
        sync_search_documents(&conn).unwrap();
        conn.execute_batch("COMMIT").unwrap();
        assert!(
            text_bytes >= size.text_bytes * 9 / 10,
            "the space holds {text_bytes} bytes of text"
        );
        TextSpace { _dir: dir, index, words }
    }

    impl TextSpace {
        /// The first word from `rank` on that every layer of the search
        /// takes, the typo-tolerant one at its wider distance included.
        fn word_from(&self, rank: usize, cyrillic: bool) -> &str {
            self.words[rank..]
                .iter()
                .find(|word| word.chars().count() >= 6 && word.is_ascii() != cyrillic)
                .unwrap()
        }

        /// The queries the limits are set for: what a person types on the
        /// way to a word, words of different frequency, and words the space
        /// does not hold.
        fn queries(&self) -> Vec<(&'static str, String)> {
            let frequent = self.word_from(2, false).to_string();
            let mut typo = self.word_from(40, false).to_string();
            typo.insert(2, 'x');
            vec![
                ("two characters", frequent.chars().take(2).collect()),
                ("three characters", frequent.chars().take(3).collect()),
                ("frequent word", frequent),
                ("word of middle frequency", self.word_from(self.words.len() / 10, false).to_string()),
                ("cyrillic word", self.word_from(100, true).to_string()),
                (
                    "two words",
                    format!("{} {}", self.word_from(5, false), self.word_from(300, false)),
                ),
                ("word with a typo", typo),
                ("absent word", "qwzxqwzxq".to_string()),
            ]
        }
    }

    /// The search as it was until 15.11.2026, kept as the reference the
    /// search is compared with: the lexical search in one statement over
    /// whole rows, the passes over the text of every chunk and over every
    /// author and address chunk, and the fusion that read the row of every
    /// candidate. The functions are the former ones, unchanged, except the
    /// columns of a row: both read the feed's row of an element
    /// (`grid_row_columns_sql`), so the comparison is of the search alone.
    mod as_before {
        use super::super::*;

        #[derive(Debug, Clone)]
        pub(super) struct FuzzyCandidate {
            pub(super) slug: String,
            pub(super) search_match: SearchMatch,
        }

        #[derive(Debug, Clone)]
        struct RankedElement {
            element: LightElement,
            rank_score: f64,
            lexical: bool,
        }

        fn search_light_element_from_row(
            row: &rusqlite::Row<'_>,
            plan: &SearchPlan,
        ) -> rusqlite::Result<LightElement> {
            let LexicalRow { mut element, description, body } = lexical_row(row)?;
            element.search_match = build_search_match(&element, description.as_deref(), &body, plan);
            Ok(element)
        }

        /// The former search without the layer of meaning.
        pub(super) fn search(
            conn: &Connection,
            tag: Option<&str>,
            offset: usize,
            limit: usize,
            query: &str,
        ) -> Result<(Vec<LightElement>, bool)> {
            let Some(plan) = SearchPlan::from_query(query) else {
                return Ok((Vec::new(), false));
            };

            let candidate_limit = (offset + limit + SEMANTIC_CANDIDATE_LIMIT).max(limit + 1);
            let lexical_elements = lexical_grid_search(conn, tag, 0, candidate_limit, &plan)?;
            let mut chunk_candidates = metadata_candidates(conn, tag, &plan)?;
            chunk_candidates.extend(fuzzy_candidates(conn, tag, &plan)?);

            let mut ranked = fuse_candidates(conn, lexical_elements, chunk_candidates, Vec::new())?;
            ranked.sort_by(compare_ranked_elements);

            let has_more = ranked.len() > offset + limit;
            let elements = ranked
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|ranked| ranked.element)
                .collect();

            Ok((elements, has_more))
        }

        pub(super) fn lexical_grid_search(
            conn: &Connection,
            tag: Option<&str>,
            offset: usize,
            fetch_limit: usize,
            plan: &SearchPlan,
        ) -> Result<Vec<LightElement>> {
            let (sql, params) = grid_search_sql(tag, offset, fetch_limit, plan);
            let mut stmt = conn.prepare(&sql)?;
            let elements = stmt
                .query_map(params_from_iter(params.iter()), |row| {
                    search_light_element_from_row(row, plan)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(elements)
        }

        fn grid_search_sql(
            tag: Option<&str>,
            offset: usize,
            fetch_limit: usize,
            plan: &SearchPlan,
        ) -> (String, Vec<Value>) {
            let columns = grid_row_columns_sql("b");
            let mut sql = format!(
                "SELECT {columns},
                        b.description AS {SEARCH_DESCRIPTION_COLUMN}, b.body AS {SEARCH_BODY_COLUMN}
                     FROM elements b
                     JOIN elements_fts ON elements_fts.rowid = b.id"
            );
            let mut params = vec![
                Value::Integer(LIGHT_ELEMENT_BODY_PREVIEW_CHARS),
                Value::Text(plan.candidate_fts5_query()),
            ];
            if tag.is_some() {
                sql.push_str(&collection_route_join_sql());
            }

            sql.push_str(" WHERE b.element_kind != 'channel' AND elements_fts MATCH ?2");

            if let Some(tag) = tag {
                params.push(Value::Text(tag.to_string()));
                sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
            }

            for group_query in plan.required_group_queries() {
                params.push(Value::Text(group_query));
                sql.push_str(&format!(
                    " AND b.id IN (SELECT rowid FROM elements_fts WHERE elements_fts MATCH ?{})",
                    params.len()
                ));
            }

            params.push(Value::Integer(fetch_limit as i64));
            let limit_index = params.len();
            params.push(Value::Integer(offset as i64));
            let offset_index = params.len();
            // The FTS `title` column holds every name of an element (display title, legacy
            // title, file name) and only orders the candidate window, so an element whose
            // H1 matches stays inside it. Which field matched, and the rank, come from
            // `build_search_match`: there `title` is the file name alone.
            sql.push_str(&format!(
                " ORDER BY bm25(elements_fts, 8.0, 3.0, 1.0) ASC, b.saved_at DESC LIMIT ?{} OFFSET ?{}",
                limit_index, offset_index
            ));

            (sql, params)
        }

        pub(super) fn fuzzy_candidates(
            conn: &Connection,
            tag: Option<&str>,
            plan: &SearchPlan,
        ) -> Result<Vec<FuzzyCandidate>> {
            let terms = plan
                .literal_terms
                .iter()
                .filter(|term| term.chars().count() >= 4 && term.chars().all(|ch| ch.is_alphanumeric()))
                .collect::<Vec<_>>();
            if terms.is_empty() {
                return Ok(Vec::new());
            }

            let mut sql = String::from(
                "SELECT c.slug, c.field, c.text
                 FROM search_chunks c
                 INNER JOIN elements b ON b.id = c.element_id",
            );
            if tag.is_some() {
                sql.push_str(&collection_route_join_sql());
            }
            sql.push_str(" WHERE b.element_kind != 'channel'");
            let mut params = Vec::<Value>::new();
            if let Some(tag) = tag {
                params.push(Value::Text(tag.to_string()));
                sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
            }

            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(params.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        search_field_from_db_lossy(&row.get::<_, String>(1)?),
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut by_slug = BTreeMap::<String, FuzzyCandidate>::new();
            for (slug, field, text) in rows {
                let Some((term, start, end)) = first_fuzzy_match_for_terms(&text, &terms) else {
                    continue;
                };
                let search_match = if is_hidden_metadata_field(field) {
                    hidden_metadata_search_match(
                        field,
                        &text,
                        SearchMatchKind::Fuzzy,
                        fuzzy_field_score(field),
                        Some(format!("fuzzy: {}", term)),
                    )
                } else {
                    let (excerpt, range) = excerpt_for_field(field, &text, start, end);
                    SearchMatch {
                        field,
                        kind: SearchMatchKind::Fuzzy,
                        excerpt,
                        ranges: vec![range],
                        score: fuzzy_field_score(field),
                        explanation: Some(format!("fuzzy: {}", term)),
                    }
                };
                let candidate = FuzzyCandidate {
                    slug: slug.clone(),
                    search_match,
                };
                by_slug
                    .entry(slug)
                    .and_modify(|existing| {
                        if fuzzy_field_score(candidate.search_match.field)
                            > fuzzy_field_score(existing.search_match.field)
                        {
                            *existing = candidate.clone();
                        }
                    })
                    .or_insert(candidate);
            }

            Ok(by_slug.into_values().collect())
        }

        pub(super) fn metadata_candidates(
            conn: &Connection,
            tag: Option<&str>,
            plan: &SearchPlan,
        ) -> Result<Vec<FuzzyCandidate>> {
            let mut sql = String::from(
                "SELECT c.slug, c.field, c.text
                 FROM search_chunks c
                 INNER JOIN elements b ON b.id = c.element_id",
            );
            if tag.is_some() {
                sql.push_str(&collection_route_join_sql());
            }
            sql.push_str(" WHERE b.element_kind != 'channel' AND c.field IN ('author', 'url')");
            let mut params = Vec::<Value>::new();
            if let Some(tag) = tag {
                params.push(Value::Text(tag.to_string()));
                sql.push_str(&format!(" AND page.tag = ?{}", params.len()));
            }

            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(params.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        search_field_from_db_lossy(&row.get::<_, String>(1)?),
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut by_slug = BTreeMap::<String, FuzzyCandidate>::new();
            for (slug, field, text) in rows {
                let Some((needle, start, end)) = first_match_range(&text, plan) else {
                    continue;
                };
                let candidate = FuzzyCandidate {
                    slug: slug.clone(),
                    search_match: hidden_metadata_search_match(
                        field,
                        &text,
                        match_kind_for_text(&text, needle, start, end),
                        metadata_field_score(field),
                        match_explanation(needle),
                    ),
                };
                by_slug
                    .entry(slug)
                    .and_modify(|existing| {
                        if metadata_field_score(candidate.search_match.field)
                            > metadata_field_score(existing.search_match.field)
                        {
                            *existing = candidate.clone();
                        }
                    })
                    .or_insert(candidate);
            }

            Ok(by_slug.into_values().collect())
        }

        fn first_fuzzy_match_for_terms(text: &str, terms: &[&String]) -> Option<(String, usize, usize)> {
            let lower = text.to_lowercase();
            let mut best: Option<(String, usize, usize)> = None;
            for (start, token) in token_ranges(&lower) {
                let token_chars = token.chars().count();
                if token_chars < 4 {
                    continue;
                }
                for term in terms {
                    if token.starts_with(term.as_str()) || term.starts_with(token) {
                        continue;
                    }
                    let distance = levenshtein(token, term);
                    let threshold = fuzzy_distance_threshold(term.chars().count());
                    if distance == 0 || distance > threshold {
                        continue;
                    }
                    let end = start + token.len();
                    if text.is_char_boundary(start) && text.is_char_boundary(end) {
                        let next = (term.to_string(), start, end);
                        if best
                            .as_ref()
                            .is_none_or(|(_, current_start, _)| start < *current_start)
                        {
                            best = Some(next);
                        }
                    }
                }
            }
            best
        }

        fn token_ranges(text: &str) -> Vec<(usize, &str)> {
            let mut ranges = Vec::new();
            let mut start: Option<usize> = None;
            for (index, ch) in text.char_indices() {
                if ch.is_alphanumeric() {
                    start.get_or_insert(index);
                } else if let Some(token_start) = start.take() {
                    ranges.push((token_start, &text[token_start..index]));
                }
            }
            if let Some(token_start) = start {
                ranges.push((token_start, &text[token_start..]));
            }
            ranges
        }

        fn fuse_candidates(
            conn: &Connection,
            lexical_elements: Vec<LightElement>,
            fuzzy_candidates: Vec<FuzzyCandidate>,
            semantic_candidates: Vec<SemanticCandidate>,
        ) -> Result<Vec<RankedElement>> {
            let mut by_slug = BTreeMap::<String, RankedElement>::new();

            for (index, element) in lexical_elements.into_iter().enumerate() {
                let score = lexical_rank_score(element.search_match.as_ref(), index);
                by_slug.insert(
                    element.slug.clone(),
                    RankedElement {
                        element,
                        rank_score: score,
                        lexical: true,
                    },
                );
            }

            for candidate in fuzzy_candidates {
                if by_slug.contains_key(&candidate.slug) {
                    continue;
                }
                if let Some(mut element) = load_light_element_by_slug(conn, &candidate.slug)? {
                    let rank_score = lexical_rank_score(Some(&candidate.search_match), 0);
                    element.search_match = Some(candidate.search_match);
                    by_slug.insert(
                        candidate.slug,
                        RankedElement {
                            element,
                            rank_score,
                            lexical: true,
                        },
                    );
                }
            }

            for candidate in semantic_candidates {
                let semantic_score = semantic_rank_score(candidate.similarity);
                if let Some(existing) = by_slug.get_mut(&candidate.slug) {
                    existing.rank_score += semantic_score * 0.35;
                    if existing.element.search_match.is_none() {
                        existing.element.search_match = Some(semantic_search_match(&candidate));
                    }
                    continue;
                }

                if let Some(mut element) = load_light_element_by_slug(conn, &candidate.slug)? {
                    element.search_match = Some(semantic_search_match(&candidate));
                    by_slug.insert(
                        candidate.slug.clone(),
                        RankedElement {
                            element,
                            rank_score: semantic_score,
                            lexical: false,
                        },
                    );
                }
            }

            Ok(by_slug.into_values().collect())
        }

        fn compare_ranked_elements(a: &RankedElement, b: &RankedElement) -> Ordering {
            b.rank_score
                .partial_cmp(&a.rank_score)
                .unwrap_or(Ordering::Equal)
                .then_with(|| b.lexical.cmp(&a.lexical))
                .then_with(|| b.element.saved_at.cmp(&a.element.saved_at))
                .then_with(|| a.element.slug.cmp(&b.element.slug))
        }
    }

    fn matches_by_slug(candidates: Vec<FuzzyCandidate>) -> Vec<(String, SearchMatch)> {
        candidates
            .into_iter()
            .map(|candidate| (candidate.slug, candidate.search_match))
            .collect()
    }

    fn matches_by_slug_as_before(
        candidates: Vec<as_before::FuzzyCandidate>,
    ) -> Vec<(String, SearchMatch)> {
        candidates
            .into_iter()
            .map(|candidate| (candidate.slug, candidate.search_match))
            .collect()
    }

    /// The rules of 15.11.2026 change how much a search reads, never what
    /// it finds. Over a space of generated elements every layer and the whole
    /// answer, page by page, are the ones of the search as it was: on the
    /// whole space and inside a collection, for words, prefixes, typos,
    /// several words, aliases, strings with punctuation, and authors and
    /// addresses whose lowercase form moves their bytes.
    #[test]
    fn the_search_finds_what_it_found_when_it_read_every_text() {
        // A small vocabulary: many words have neighbours a typo away.
        let space = text_space(TextSpaceSize {
            elements: 300,
            words: 1_500,
            collections: 8,
            text_bytes: 150_000,
        });
        let conn = db::open_or_create(&space.index).unwrap();
        // Authors and addresses the words of a query do not predict: `İ`
        // and the Kelvin sign change their byte length in lowercase.
        for (number, author, url) in [
            (0, "\u{212A} .xfoo bar", "https://example.com/\u{130}stanbul/xfoo"),
            (1, "\u{130}smail foo", "https://foo.example/\u{212A}elvin"),
            (2, "Foo-Bar baz", "https://example.com/foo.bar_baz"),
        ] {
            let mut element = make_element_full(
                &format!("Elements/unaligned {number}"),
                "link",
                None,
                "2026-02-01T00:00:00Z",
                &["collection-3"],
                "",
            );
            element.frontmatter.author = Some(author.to_string());
            element.frontmatter.url = Some(url.to_string());
            upsert_element(&conn, &element, None).unwrap();
        }
        // Words with aliases in the other language.
        for (name, body) in [
            ("Elements/Memory palace", "Memory is a flock of birds over the network."),
            ("Elements/Память", "Память как стая птиц, а поиск как сеть."),
            ("Elements/Mine notes", "Mine keeps a visual collection."),
        ] {
            upsert_element(
                &conn,
                &make_element_full(name, "article", None, "2026-02-02T00:00:00Z", &["collection-3"], body),
                None,
            )
            .unwrap();
        }
        sync_search_documents(&conn).unwrap();

        let mut queries: Vec<String> = [
            "foo", "xfoo", "bar", "foo-bar", "foo.bar", "foo.bar_baz", "example.com", "stanbul",
            "elvin", "kelvin", "smail", "ismail", "fooo", "exampel", "https", "ba", "fo",
            "память", "memory память", "память как стая птиц", "стая птиц", "майн", "memroy",
            "flock birds network", "visual colection",
        ]
        .iter()
        .map(|query| (*query).to_string())
        .collect();
        for rank in [0, 2, 13, 89, 610, 1_400] {
            let word = &space.words[rank];
            queries.push(word.clone());
            queries.push(word.chars().take(2).collect());
            queries.push(word.chars().take(3).collect());
            // A typo of each kind: a character added, changed and dropped.
            let chars: Vec<char> = word.chars().collect();
            let middle = chars.len() / 2;
            let mut added = chars.clone();
            added.insert(middle, 'x');
            queries.push(added.into_iter().collect());
            let mut changed = chars.clone();
            changed[middle] = if chars[middle] == 'o' { 'a' } else { 'o' };
            queries.push(changed.into_iter().collect());
            let mut dropped = chars.clone();
            dropped.remove(middle);
            queries.push(dropped.into_iter().collect());
            queries.push(format!("{word} {}", space.words[rank + 7]));
            queries.push(format!("{word} {} {}", space.words[rank + 3], space.words[rank + 11]));
            queries.push(format!("@{word}_{}", space.words[rank + 1]));
        }

        let (mut lexical_found, mut fuzzy_found, mut metadata_found) = (0, 0, 0);
        for query in &queries {
            let Some(plan) = SearchPlan::from_query(query) else {
                continue;
            };
            for tag in [None, Some("collection-3")] {
                let lexical = lexical_grid_search(&conn, tag, 0, 400, &plan).unwrap();
                let lexical_before = as_before::lexical_grid_search(&conn, tag, 0, 400, &plan).unwrap();
                assert_eq!(lexical, lexical_before, "lexical search of {query:?} in {tag:?}");

                let fuzzy = matches_by_slug(
                    fuzzy_candidates(&conn, tag, &plan, &SearchRun::unobserved()).unwrap(),
                );
                let fuzzy_before =
                    matches_by_slug_as_before(as_before::fuzzy_candidates(&conn, tag, &plan).unwrap());
                assert_eq!(fuzzy, fuzzy_before, "typo-tolerant search of {query:?} in {tag:?}");

                let metadata = matches_by_slug(metadata_candidates(&conn, tag, &plan).unwrap());
                let metadata_before =
                    matches_by_slug_as_before(as_before::metadata_candidates(&conn, tag, &plan).unwrap());
                assert_eq!(metadata, metadata_before, "author and address search of {query:?} in {tag:?}");

                for (offset, limit) in [(0, 200), (7, 7)] {
                    let page = search_grid_elements_prepared_with_provider(
                        &conn,
                        tag,
                        offset,
                        limit,
                        query,
                        None,
                        &mut SearchRun::unobserved(),
                    )
                    .unwrap();
                    let page_before = as_before::search(&conn, tag, offset, limit, query).unwrap();
                    assert_eq!(page, page_before, "page {offset}+{limit} of {query:?} in {tag:?}");
                }
                lexical_found += lexical.len();
                fuzzy_found += fuzzy.len();
                metadata_found += metadata.len();
            }
        }
        // The comparison is of answers, not of empty lists.
        assert!(lexical_found > 1_000, "{lexical_found} lexical results compared");
        assert!(fuzzy_found > 500, "{fuzzy_found} typo matches compared");
        assert!(metadata_found > 100, "{metadata_found} author and address matches compared");
    }

    /// The limit of a search on a warm index (SPEC_SEARCH.md, Performance
    /// Contract) over a space of 10 000 elements with 30 MB of text, on the
    /// connection a space searches by. An optimised build's: a speed test,
    /// run by `test:rust-speed` alone (ARCHITECTURE.md, «Тесты скорости
    /// Rust»).
    #[test]
    #[ignore = "asserts a speed limit of an optimised build: bun run test:rust-speed"]
    fn a_search_of_a_large_space_with_text_answers_within_its_limit() {
        const READS: usize = 12;
        const LIMIT: Duration = Duration::from_millis(100);
        let built = Instant::now();
        let space = text_space(LARGE_TEXT_SPACE);
        eprintln!("space of {} elements built in {:?}", LARGE_TEXT_SPACE.elements, built.elapsed());
        let conn = open_search_connection(&space.index).unwrap();

        let mut worst = (Duration::ZERO, "");
        for (name, query) in space.queries() {
            let mut timings = Vec::with_capacity(READS);
            let mut found = (0, false);
            let mut steps = String::new();
            for _ in 0..READS {
                let mut run = SearchRun::unobserved();
                let started = Instant::now();
                let snapshot = crate::storage::search_projection::read_search_snapshot_observed(
                    &conn, None, &query, 200, None, &mut run,
                )
                .unwrap();
                timings.push(started.elapsed());
                found = (snapshot.elements.len(), snapshot.has_more);
                steps = run
                    .steps()
                    .iter()
                    .map(|(step, took)| format!("{}={:.1}", step.name(), took.as_secs_f64() * 1000.0))
                    .collect::<Vec<_>>()
                    .join(" ");
            }
            timings.sort();
            let (median, slowest) = (timings[READS / 2], timings[READS - 1]);
            eprintln!(
                "{name} ({} characters): median {median:?}, slowest {slowest:?}, found {found:?}; last read: {steps}",
                query.chars().count(),
            );
            if slowest > worst.0 {
                worst = (slowest, name);
            }
        }
        eprintln!("worst search: {} at {:?}; limit {LIMIT:?}, asserted", worst.1, worst.0);
        assert!(worst.0 <= LIMIT, "the search of a {} took {:?}, over {LIMIT:?}", worst.1, worst.0);
    }

    /// П2: the first search of a process costs what any search costs plus
    /// the opening of the connection, because what is synced is written in
    /// the index. Every start below is a new connection to the written
    /// index, as a new process has; nothing of the search lives in the
    /// process between them.
    #[test]
    #[ignore = "asserts a speed limit of an optimised build: bun run test:rust-speed"]
    fn the_first_search_of_a_process_in_a_large_space_answers_within_its_limit() {
        const STARTS: usize = 5;
        const LIMIT: Duration = Duration::from_millis(150);
        let space = text_space(LARGE_TEXT_SPACE);
        let query = space.word_from(2, false).to_string();

        let mut timings = Vec::with_capacity(STARTS);
        for _ in 0..STARTS {
            let started = Instant::now();
            let conn = open_search_connection(&space.index).unwrap();
            let snapshot =
                crate::storage::search_projection::read_search_snapshot(&conn, None, &query, 200, None)
                    .unwrap();
            timings.push(started.elapsed());
            assert_eq!(snapshot.elements.len(), 200);
        }
        timings.sort();
        let (median, slowest) = (timings[STARTS / 2], timings[STARTS - 1]);
        eprintln!(
            "first search of a process, {} elements: median {median:?}, slowest {slowest:?}; limit {LIMIT:?}, asserted",
            LARGE_TEXT_SPACE.elements,
        );
        assert!(slowest <= LIMIT, "the first search took {slowest:?}, over {LIMIT:?} (median {median:?})");
    }

    #[test]
    fn warm_search_index_is_safe_without_provider() {
        let conn = db::open_memory().unwrap();
        let updated = warm_search_index(&conn, None).unwrap();
        assert_eq!(updated, 0);
    }
}
