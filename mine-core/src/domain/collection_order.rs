//! The manual order of a space's collections, kept in
//! `.mine/collection-order.json` (SPEC_COLLECTION_ORDER.md).
//!
//! Every executor shows the collections by one rule, [`arrange`]: the app,
//! the clipper's helper, the CLI, the browser folder (through WebAssembly)
//! and iOS (through `core-ffi`). The rest of the module says what a write of
//! the file holds ([`to_write`]), how a move changes it ([`moved`]), how a
//! rename keeps a collection's place ([`renamed`]) and how versions of the
//! file made on two devices come together ([`merge`]).
//!
//! Everything here is pure: no files, no clocks. The time of a move is an
//! argument, and reading, locking and writing the file belong to the
//! executors.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

use thiserror::Error;
use unicode_normalization::UnicodeNormalization;

use super::block::DateTime;
use super::collection::validate_collection_ref;

/// Where the order lives inside the space's `.mine/` folder (КП1).
pub const ORDER_FILE_NAME: &str = "collection-order.json";

/// The stem of the order file: iCloud names a copy it made of a file both
/// devices created `collection-order 2.json` (КП13).
pub const ORDER_FILE_STEM: &str = "collection-order";

/// The version of the format this Mine reads and writes (КП2).
pub const ORDER_FILE_VERSION: u64 = 1;

// ─── Types ──────────────────────────────────────────────────────────────────

/// What an executor knows of one collection page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CollectionFacts {
    /// The page's `CollectionRef`: the target `Mine Collections` links name.
    pub name: String,
    /// `saved_at` as the page's properties hold it; `None` without the field.
    /// Never a substitute such as the file's time: the rule must give the
    /// same order on every device.
    pub saved_at: Option<DateTime>,
    /// `position` as the page holds it. Read only while the space has no
    /// order file (КП4, step 5; КП12).
    pub legacy_position: Option<i64>,
}

/// One collection in the order file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderEntry {
    pub name: String,
    /// The page's `saved_at` when the file was written: it recognises a
    /// rename made where Mine did not see it (КП8).
    pub saved_at: Option<DateTime>,
    /// When the collection last took its place by a move in Mine (КП9);
    /// `None` when nobody moved it. Merging versions compares it (КП13).
    pub placed_at: Option<DateTime>,
}

/// The order file: the collections top to bottom, as the sidebar shows them.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OrderFile {
    pub collections: Vec<OrderEntry>,
}

impl OrderFile {
    /// The names in the file, top to bottom.
    #[must_use]
    pub fn names(&self) -> Vec<String> {
        self.collections.iter().map(|entry| entry.name.clone()).collect()
    }

    fn position_of(&self, name: &str) -> Option<usize> {
        let key = name_key(name);
        self.collections.iter().position(|entry| name_key(&entry.name) == key)
    }
}

/// Why bytes are no order file (КП2, КП14).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum OrderFileError {
    /// Nothing but whitespace: a file iCloud or a crash left without its
    /// contents.
    #[error("the collection order file is empty")]
    Empty,
    /// Not JSON, or JSON without an integer `version` or a `collections`
    /// list.
    #[error("the collection order file is damaged: {reason}")]
    Malformed { reason: String },
    /// Written by a Mine that knows a later format. It is read as damaged
    /// and never overwritten.
    #[error("a newer Mine wrote the collection order (format {version})")]
    FromNewerMine { version: u64 },
}

/// Why a move cannot be made (КП9).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum MoveError {
    /// The collection moved, or the one it goes under, is not in the shown
    /// list: it has no page.
    #[error("collection \"{collection}\" is not in the list")]
    CollectionNotFound { collection: String },
}

// ─── Reading and writing the file ───────────────────────────────────────────

/// Read the order file (КП2). Unknown fields are ignored, the first entry of
/// a repeated name stands, an entry with an empty or invalid name is skipped,
/// and a time that is no time reads as `None`.
///
/// # Errors
///
/// [`OrderFileError::Empty`] for no contents, [`OrderFileError::Malformed`]
/// for bytes that are not the format, [`OrderFileError::FromNewerMine`] for a
/// later `version`.
pub fn parse(bytes: &[u8]) -> Result<OrderFile, OrderFileError> {
    let bytes = bytes.strip_prefix(UTF8_BOM).unwrap_or(bytes);
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Err(OrderFileError::Empty);
    }
    let malformed = |reason: &str| OrderFileError::Malformed {
        reason: reason.to_string(),
    };
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|error| malformed(&error.to_string()))?;
    let object = value.as_object().ok_or_else(|| malformed("not a JSON object"))?;
    let version = object
        .get("version")
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| malformed("no integer version"))?;
    if version > ORDER_FILE_VERSION {
        return Err(OrderFileError::FromNewerMine { version });
    }
    if version < ORDER_FILE_VERSION {
        return Err(malformed("version below 1"));
    }
    let listed = object
        .get("collections")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| malformed("no collections list"))?;

    let mut seen = HashSet::new();
    let mut collections = Vec::with_capacity(listed.len());
    for item in listed {
        let Some(raw_name) = item.get("name").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Ok(name) = validate_collection_ref(raw_name) else {
            continue;
        };
        let name: String = name.nfc().collect();
        if !seen.insert(name.clone()) {
            continue;
        }
        collections.push(OrderEntry {
            name,
            saved_at: time_field(item, "saved_at"),
            placed_at: time_field(item, "placed_at"),
        });
    }
    Ok(OrderFile { collections })
}

/// The bytes of the order file (КП2): UTF-8 without a byte order mark, names
/// in NFC, two-space indentation, LF line ends and one at the end, every
/// entry with its three fields in their order.
#[must_use]
pub fn serialize(order: &OrderFile) -> Vec<u8> {
    let file = WrittenFile {
        version: ORDER_FILE_VERSION,
        collections: order
            .collections
            .iter()
            .map(|entry| WrittenEntry {
                name: entry.name.nfc().collect(),
                saved_at: entry.saved_at.as_ref().map(DateTime::as_str),
                placed_at: entry.placed_at.as_ref().map(DateTime::as_str),
            })
            .collect(),
    };
    // Serializing structs of strings, numbers and nulls into memory cannot
    // fail: serde_json refuses only non-string map keys and failing writers.
    let mut bytes = serde_json::to_vec_pretty(&file).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

/// The file as written: field order is the declaration order (КП2).
#[derive(serde::Serialize)]
struct WrittenFile<'a> {
    version: u64,
    collections: Vec<WrittenEntry<'a>>,
}

#[derive(serde::Serialize)]
struct WrittenEntry<'a> {
    name: String,
    saved_at: Option<&'a str>,
    placed_at: Option<&'a str>,
}

const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";

fn time_field(item: &serde_json::Value, key: &str) -> Option<DateTime> {
    item.get(key)
        .and_then(serde_json::Value::as_str)
        .and_then(|raw| DateTime::new(raw).ok())
        .filter(|time| instant(time).is_some())
}

// ─── The rule of the order ──────────────────────────────────────────────────

/// The collections in their order (КП4): every page's name exactly once.
///
/// 1. An entry of the file gives its place to the page of its name.
/// 2. An entry left without a page and a page left without an entry pair up
///    by equal `saved_at`, when the value is there and unique on both sides:
///    a renamed page keeps its place.
/// 3. Entries without a page are skipped.
/// 4. Pages without an entry stand above every entry: the newest `saved_at`
///    first, pages without one after those with one, then by name.
/// 5. Without a file (`order` is `None`), pages with `legacy_position` follow
///    it, then by name; pages without it stand above by step 4.
#[must_use]
pub fn arrange(pages: &[CollectionFacts], order: Option<&OrderFile>) -> Vec<String> {
    placements(pages, order)
        .into_iter()
        .map(|placement| pages[placement.page].name.clone())
        .collect()
}

/// What any write of the file holds (КП10): the shown list, each collection
/// with its page's `saved_at` and the `placed_at` of its entry, pages the
/// file did not know with `placed_at: null`, entries without a page gone.
#[must_use]
pub fn to_write(pages: &[CollectionFacts], order: Option<&OrderFile>) -> OrderFile {
    let collections = placements(pages, order)
        .into_iter()
        .map(|placement| {
            let page = &pages[placement.page];
            OrderEntry {
                name: page.name.nfc().collect(),
                saved_at: page.saved_at.clone(),
                placed_at: placement
                    .entry
                    .and_then(|entry| order.and_then(|order| order.collections[entry].placed_at.clone())),
            }
        })
        .collect();
    OrderFile { collections }
}

/// The file after `name` moves to stand right under `after`, or first when
/// `after` is `None` (КП9). The moved entry's `placed_at` becomes `now`; the
/// others keep theirs. A move that leaves the shown list as it is changes
/// nothing, its `placed_at` included.
///
/// # Errors
///
/// [`MoveError::CollectionNotFound`] when `name` or `after` is not in the
/// shown list.
pub fn moved(
    pages: &[CollectionFacts],
    order: Option<&OrderFile>,
    name: &str,
    after: Option<&str>,
    now: DateTime,
) -> Result<OrderFile, MoveError> {
    let current = to_write(pages, order);
    let not_found = |collection: &str| MoveError::CollectionNotFound {
        collection: collection.to_string(),
    };
    let from = current.position_of(name).ok_or_else(|| not_found(name))?;
    if let Some(after) = after {
        current.position_of(after).ok_or_else(|| not_found(after))?;
        if name_key(after) == name_key(name) {
            return Ok(current);
        }
    }
    let mut next = current.clone();
    let mut entry = next.collections.remove(from);
    let to = match after {
        None => 0,
        Some(after) => next.position_of(after).map_or(0, |index| index + 1),
    };
    if to == from {
        return Ok(current);
    }
    entry.placed_at = Some(now);
    next.collections.insert(to, entry);
    Ok(next)
}

/// The file with the entry `old` named `new`, its place and times kept
/// (КП8). Another entry already named `new` goes: the renamed collection is
/// that page now. A file without `old` comes back as it was.
#[must_use]
pub fn renamed(order: &OrderFile, old: &str, new: &str) -> OrderFile {
    let Some(index) = order.position_of(old) else {
        return order.clone();
    };
    let new_key = name_key(new);
    let mut collections = Vec::with_capacity(order.collections.len());
    for (at, entry) in order.collections.iter().enumerate() {
        if at == index {
            collections.push(OrderEntry {
                name: new.nfc().collect(),
                ..entry.clone()
            });
        } else if name_key(&entry.name) != new_key {
            collections.push(entry.clone());
        }
    }
    OrderFile { collections }
}

/// One order from versions of the file two devices wrote (КП13). `versions`
/// come in their fixed order: the file in the folder, then iCloud's hidden
/// versions from the oldest, then the numbered copies.
///
/// The version holding the latest move is the base. A collection another
/// version moved later than the base did, or one the base lacks, moves into
/// the base under the nearest collection above it in that version; one that
/// has none of those above it stands first. Moves of different collections
/// on two devices both survive; of the same one, the later one wins.
#[must_use]
pub fn merge(versions: &[OrderFile]) -> OrderFile {
    let Some(base_index) = versions
        .iter()
        .enumerate()
        .fold(None::<(usize, Option<i64>)>, |best, (index, version)| {
            let latest = version
                .collections
                .iter()
                .map(placed_instant)
                .max()
                .flatten();
            match best {
                Some((_, best_latest)) if latest <= best_latest => best,
                _ => Some((index, latest)),
            }
        })
        .map(|(index, _)| index)
    else {
        return OrderFile::default();
    };
    let base = &versions[base_index];
    let base_placed: HashMap<String, Option<i64>> = base
        .collections
        .iter()
        .map(|entry| (name_key(&entry.name), placed_instant(entry)))
        .collect();

    // One candidate per name: the latest move, the lower version on a tie.
    let mut candidates: BTreeMap<String, Candidate> = BTreeMap::new();
    for (index, version) in versions.iter().enumerate() {
        if index == base_index {
            continue;
        }
        for (at, entry) in version.collections.iter().enumerate() {
            let key = name_key(&entry.name);
            let placed = placed_instant(entry);
            let moved_later = match base_placed.get(&key) {
                None => true,
                Some(in_base) => placed > *in_base,
            };
            if !moved_later {
                continue;
            }
            let anchors = version.collections[..at]
                .iter()
                .rev()
                .map(|above| name_key(&above.name))
                .collect();
            let replaces = candidates
                .get(&key)
                .is_none_or(|kept| placed > kept.placed);
            if replaces {
                candidates.insert(
                    key,
                    Candidate {
                        entry: entry.clone(),
                        placed,
                        anchors,
                    },
                );
            }
        }
    }

    let mut ordered: Vec<Candidate> = candidates.into_values().collect();
    ordered.sort_by(|left, right| {
        left.placed
            .cmp(&right.placed)
            .then_with(|| left.entry.name.cmp(&right.entry.name))
    });
    let mut result = base.collections.clone();
    for candidate in ordered {
        let key = name_key(&candidate.entry.name);
        result.retain(|entry| name_key(&entry.name) != key);
        let at = candidate
            .anchors
            .iter()
            .find_map(|anchor| result.iter().position(|entry| name_key(&entry.name) == *anchor))
            .map_or(0, |index| index + 1);
        result.insert(at, candidate.entry);
    }
    OrderFile { collections: result }
}

// ─── Internals ──────────────────────────────────────────────────────────────

/// A page in its place, with the entry that gave it the place.
struct Placement {
    page: usize,
    entry: Option<usize>,
}

struct Candidate {
    entry: OrderEntry,
    placed: Option<i64>,
    /// The names above the entry in its version, the nearest first.
    anchors: Vec<String>,
}

fn placements(pages: &[CollectionFacts], order: Option<&OrderFile>) -> Vec<Placement> {
    // Each name once: a second page of the same name has no place of its own.
    let mut seen = HashSet::new();
    let pages_once: Vec<usize> = (0..pages.len())
        .filter(|&index| seen.insert(name_key(&pages[index].name)))
        .collect();

    let Some(order) = order else {
        let (mut by_position, unknown): (Vec<usize>, Vec<usize>) = pages_once
            .into_iter()
            .partition(|&index| pages[index].legacy_position.is_some());
        by_position.sort_by(|&left, &right| {
            pages[left]
                .legacy_position
                .cmp(&pages[right].legacy_position)
                .then_with(|| pages[left].name.cmp(&pages[right].name))
        });
        return unknown_first(pages, unknown)
            .into_iter()
            .chain(by_position)
            .map(|page| Placement { page, entry: None })
            .collect();
    };

    // Step 1: by name.
    let page_by_key: HashMap<String, usize> = pages_once
        .iter()
        .map(|&index| (name_key(&pages[index].name), index))
        .collect();
    let mut page_of_entry: Vec<Option<usize>> = order
        .collections
        .iter()
        .map(|entry| page_by_key.get(&name_key(&entry.name)).copied())
        .collect();
    let matched: HashSet<usize> = page_of_entry.iter().flatten().copied().collect();

    // Step 2: what is left pairs by a `saved_at` unique on both sides.
    let mut left_entries: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, entry) in order.collections.iter().enumerate() {
        if page_of_entry[index].is_none() {
            if let Some(saved_at) = &entry.saved_at {
                left_entries.entry(saved_at.as_str()).or_default().push(index);
            }
        }
    }
    let mut left_pages: HashMap<&str, Vec<usize>> = HashMap::new();
    for &index in &pages_once {
        if !matched.contains(&index) {
            if let Some(saved_at) = &pages[index].saved_at {
                left_pages.entry(saved_at.as_str()).or_default().push(index);
            }
        }
    }
    let mut renamed_pages = HashSet::new();
    for (saved_at, entries) in &left_entries {
        if let (&[entry], Some(&[page])) = (entries.as_slice(), left_pages.get(saved_at).map(Vec::as_slice)) {
            page_of_entry[entry] = Some(page);
            renamed_pages.insert(page);
        }
    }

    // Step 4: pages without an entry stand above all entries.
    let unknown: Vec<usize> = pages_once
        .iter()
        .copied()
        .filter(|index| !matched.contains(index) && !renamed_pages.contains(index))
        .collect();
    let mut placements: Vec<Placement> = unknown_first(pages, unknown)
        .into_iter()
        .map(|page| Placement { page, entry: None })
        .collect();
    // Steps 1–3: entries in their order, those without a page skipped.
    placements.extend(
        page_of_entry
            .into_iter()
            .enumerate()
            .filter_map(|(entry, page)| page.map(|page| Placement { page, entry: Some(entry) })),
    );
    placements
}

/// Pages the file does not know, in their order (КП4, step 4).
fn unknown_first(pages: &[CollectionFacts], mut unknown: Vec<usize>) -> Vec<usize> {
    unknown.sort_by(|&left, &right| {
        newest_first(pages[left].saved_at.as_ref(), pages[right].saved_at.as_ref())
            .then_with(|| pages[left].name.cmp(&pages[right].name))
    });
    unknown
}

/// The newest time first, no time last.
fn newest_first(left: Option<&DateTime>, right: Option<&DateTime>) -> Ordering {
    match (left, right) {
        (Some(left), Some(right)) => time_order(right, left),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

/// Two times by the instant they name; the text itself when an instant
/// cannot be read from either.
fn time_order(left: &DateTime, right: &DateTime) -> Ordering {
    match (instant(left), instant(right)) {
        (Some(left_at), Some(right_at)) => left_at.cmp(&right_at),
        _ => left.as_str().cmp(right.as_str()),
    }
    .then_with(|| left.as_str().cmp(right.as_str()))
}

fn placed_instant(entry: &OrderEntry) -> Option<i64> {
    entry.placed_at.as_ref().and_then(instant)
}

/// The comparable form of a name: NFC, as the file writes it. Names from a
/// disk that decomposes them still find their entry.
fn name_key(name: &str) -> String {
    name.nfc().collect()
}

/// Seconds since the Unix epoch of a time [`DateTime`] accepts: a date, or a
/// date and time with `Z`, an offset or no zone (read as UTC).
fn instant(time: &DateTime) -> Option<i64> {
    let text = time.as_str();
    let number = |range: std::ops::Range<usize>| -> Option<i64> {
        text.get(range).filter(|part| part.bytes().all(|b| b.is_ascii_digit()))?.parse().ok()
    };
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    let days = days_from_civil(year, month, day);
    if text.len() == 10 {
        return Some(days * SECONDS_PER_DAY);
    }
    let (hour, minute, second) = (number(11..13)?, number(14..16)?, number(17..19)?);
    let offset = match text.get(19..)? {
        "" | "Z" => 0,
        zone => {
            let sign = match zone.as_bytes().first()? {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let digits: String = zone[1..].chars().filter(char::is_ascii_digit).collect();
            if digits.len() != 4 {
                return None;
            }
            let hours: i64 = digits[..2].parse().ok()?;
            let minutes: i64 = digits[2..].parse().ok()?;
            sign * (hours * 3600 + minutes * 60)
        }
    };
    Some(days * SECONDS_PER_DAY + hour * 3600 + minute * 60 + second - offset)
}

const SECONDS_PER_DAY: i64 = 86_400;

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn time(value: &str) -> DateTime {
        DateTime::new(value).unwrap()
    }

    fn page(name: &str, saved_at: Option<&str>) -> CollectionFacts {
        CollectionFacts {
            name: name.into(),
            saved_at: saved_at.map(time),
            legacy_position: None,
        }
    }

    fn legacy(name: &str, position: i64) -> CollectionFacts {
        CollectionFacts {
            legacy_position: Some(position),
            ..page(name, Some("2026-01-01T00:00:00Z"))
        }
    }

    fn entry(name: &str, saved_at: Option<&str>, placed_at: Option<&str>) -> OrderEntry {
        OrderEntry {
            name: name.into(),
            saved_at: saved_at.map(time),
            placed_at: placed_at.map(time),
        }
    }

    fn file(entries: Vec<OrderEntry>) -> OrderFile {
        OrderFile { collections: entries }
    }

    /// A file of bare names, each without times.
    fn names(list: &[&str]) -> OrderFile {
        file(list.iter().map(|name| entry(name, None, None)).collect())
    }

    const EXAMPLE: &str = "{\n  \"version\": 1,\n  \"collections\": [\n    {\n      \"name\": \"Красивый веб\",\n      \"saved_at\": \"2026-09-13T01:07:21Z\",\n      \"placed_at\": \"2026-11-24T10:15:02Z\"\n    },\n    {\n      \"name\": \"Collections/Видео\",\n      \"saved_at\": \"2026-08-05T15:15:00Z\",\n      \"placed_at\": null\n    }\n  ]\n}\n";

    // ── КП-Т1: reading and writing ──────────────────────────────────────

    #[test]
    fn the_example_file_comes_back_byte_for_byte() {
        let order = parse(EXAMPLE.as_bytes()).unwrap();
        assert_eq!(
            order,
            file(vec![
                entry("Красивый веб", Some("2026-09-13T01:07:21Z"), Some("2026-11-24T10:15:02Z")),
                entry("Collections/Видео", Some("2026-08-05T15:15:00Z"), None),
            ])
        );
        let written = serialize(&order);
        assert_eq!(String::from_utf8(written.clone()).unwrap(), EXAMPLE);
        assert!(!written.starts_with(UTF8_BOM));
        assert!(!written.contains(&b'\r'));
        assert!(written.ends_with(b"}\n"));
    }

    #[test]
    fn names_are_written_composed() {
        let decomposed = "Ве\u{0438}\u{0306}";
        let written = serialize(&file(vec![entry(decomposed, None, None)]));
        let text = String::from_utf8(written).unwrap();
        assert!(text.contains("\"Вей\""), "{text}");
        assert!(!text.contains('\u{0306}'));
    }

    #[test]
    fn a_byte_order_mark_and_unknown_fields_are_read_past() {
        let mut bytes = UTF8_BOM.to_vec();
        bytes.extend_from_slice(
            br#"{"version":1,"extra":true,"collections":[{"name":"A","color":"red","saved_at":null,"placed_at":null}]}"#,
        );
        let order = parse(&bytes).unwrap();
        assert_eq!(order, names(&["A"]));
        assert!(!String::from_utf8(serialize(&order)).unwrap().contains("color"));
    }

    // ── КП-Т2: files that are no order ──────────────────────────────────

    #[test]
    fn unusable_files_say_why() {
        assert_eq!(parse(b""), Err(OrderFileError::Empty));
        assert_eq!(parse(b"  \n"), Err(OrderFileError::Empty));
        assert!(matches!(parse(b"not json"), Err(OrderFileError::Malformed { .. })));
        assert!(matches!(parse(br#"{"version":1}"#), Err(OrderFileError::Malformed { .. })));
        assert!(matches!(parse(br#"{"collections":[]}"#), Err(OrderFileError::Malformed { .. })));
        assert!(matches!(
            parse(br#"{"version":"1","collections":[]}"#),
            Err(OrderFileError::Malformed { .. })
        ));
        assert!(matches!(
            parse(br#"{"version":1,"collections":{}}"#),
            Err(OrderFileError::Malformed { .. })
        ));
        assert!(matches!(parse(b"[]"), Err(OrderFileError::Malformed { .. })));
        assert_eq!(
            parse(br#"{"version":2,"collections":[]}"#),
            Err(OrderFileError::FromNewerMine { version: 2 })
        );
    }

    #[test]
    fn a_repeated_name_a_bad_time_and_a_bad_name_read_by_the_rules() {
        let order = parse(
            br#"{"version":1,"collections":[
                {"name":"A","saved_at":"yesterday","placed_at":"2026-11-24T10:15:02Z"},
                {"name":"","saved_at":null,"placed_at":null},
                {"name":"../Escape","saved_at":null,"placed_at":null},
                {"saved_at":null},
                {"name":"B","saved_at":"2026-01-01T00:00:00Z","placed_at":42},
                {"name":"A","saved_at":null,"placed_at":null}
            ]}"#,
        )
        .unwrap();
        assert_eq!(
            order,
            file(vec![
                entry("A", None, Some("2026-11-24T10:15:02Z")),
                entry("B", Some("2026-01-01T00:00:00Z"), None),
            ])
        );
    }

    // ── КП-Т3: arrange by the file ──────────────────────────────────────

    #[test]
    fn pages_take_the_places_of_their_entries() {
        let pages = [page("A", None), page("B", None), page("C", None)];
        let order = names(&["C", "Gone", "A", "B"]);
        assert_eq!(arrange(&pages, Some(&order)), ["C", "A", "B"]);
    }

    #[test]
    fn every_page_stands_exactly_once() {
        let pages = [page("A", None), page("A", None), page("B", Some("2026-01-01T00:00:00Z"))];
        let order = names(&["A"]);
        assert_eq!(arrange(&pages, Some(&order)), ["B", "A"]);
        assert_eq!(arrange(&pages, None), ["B", "A"]);
    }

    #[test]
    fn a_decomposed_page_name_finds_its_entry() {
        let pages = [page("Ве\u{0438}\u{0306}", None), page("Z", None)];
        let order = names(&["Z", "Вей"]);
        assert_eq!(arrange(&pages, Some(&order)), ["Z", "Ве\u{0438}\u{0306}"]);
    }

    // ── КП-Т4: pages the file does not know ─────────────────────────────

    #[test]
    fn unknown_pages_stand_above_newest_first() {
        let pages = [
            page("Old", Some("2026-01-01T00:00:00Z")),
            page("Listed", Some("2026-12-01T00:00:00Z")),
            page("New", Some("2026-11-24T00:00:00Z")),
            page("Bare", None),
            page("Twin B", Some("2026-05-05T00:00:00Z")),
            page("Twin A", Some("2026-05-05T00:00:00Z")),
            page("Alone", None),
        ];
        let order = file(vec![entry("Listed", Some("2026-12-01T00:00:00Z"), None)]);
        assert_eq!(
            arrange(&pages, Some(&order)),
            ["New", "Twin A", "Twin B", "Old", "Alone", "Bare", "Listed"]
        );
    }

    #[test]
    fn times_compare_by_the_instant_they_name() {
        let pages = [
            page("Utc", Some("2026-05-05T10:00:00Z")),
            page("Moscow", Some("2026-05-05T12:30:00+03:00")),
        ];
        assert_eq!(arrange(&pages, Some(&OrderFile::default())), ["Utc", "Moscow"]);
    }

    // ── КП-Т5: a rename recognised by saved_at ──────────────────────────

    #[test]
    fn a_renamed_page_keeps_the_place_of_its_entry() {
        let pages = [
            page("A", Some("2026-01-01T00:00:00Z")),
            page("Renamed", Some("2026-02-02T00:00:00Z")),
            page("C", Some("2026-03-03T00:00:00Z")),
        ];
        let order = file(vec![
            entry("C", Some("2026-03-03T00:00:00Z"), None),
            entry("Before", Some("2026-02-02T00:00:00Z"), Some("2026-11-01T00:00:00Z")),
            entry("A", Some("2026-01-01T00:00:00Z"), None),
        ]);
        assert_eq!(arrange(&pages, Some(&order)), ["C", "Renamed", "A"]);
        let written = to_write(&pages, Some(&order));
        assert_eq!(
            written.collections[1],
            entry("Renamed", Some("2026-02-02T00:00:00Z"), Some("2026-11-01T00:00:00Z"))
        );
    }

    #[test]
    fn two_equal_saved_at_make_no_pair() {
        let pages = [
            page("One", Some("2026-02-02T00:00:00Z")),
            page("Two", Some("2026-02-02T00:00:00Z")),
            page("Kept", None),
        ];
        let order = file(vec![
            entry("Kept", None, None),
            entry("Gone", Some("2026-02-02T00:00:00Z"), None),
        ]);
        assert_eq!(arrange(&pages, Some(&order)), ["One", "Two", "Kept"]);

        let entries_twice = file(vec![
            entry("Gone 1", Some("2026-02-02T00:00:00Z"), None),
            entry("Gone 2", Some("2026-02-02T00:00:00Z"), None),
            entry("Kept", None, None),
        ]);
        let one_page = [page("One", Some("2026-02-02T00:00:00Z")), page("Kept", None)];
        assert_eq!(arrange(&one_page, Some(&entries_twice)), ["One", "Kept"]);
    }

    #[test]
    fn no_saved_at_makes_no_pair() {
        let pages = [page("Renamed", None), page("B", None)];
        let order = names(&["B", "Before"]);
        assert_eq!(arrange(&pages, Some(&order)), ["Renamed", "B"]);
    }

    // ── КП-Т6: the order without a file ─────────────────────────────────

    #[test]
    fn without_a_file_positions_give_the_order_of_the_index() {
        let pages = [
            legacy("Zines", 2),
            legacy("Cities", 0),
            legacy("Art", 2),
            legacy("Below", -3),
            page("Fresh", Some("2026-11-24T00:00:00Z")),
        ];
        assert_eq!(arrange(&pages, None), ["Fresh", "Below", "Cities", "Art", "Zines"]);
    }

    #[test]
    fn with_a_file_positions_mean_nothing() {
        let pages = [legacy("A", 0), legacy("B", 1)];
        assert_eq!(arrange(&pages, Some(&names(&["B", "A"]))), ["B", "A"]);
    }

    // ── КП-Т7: moves ────────────────────────────────────────────────────

    const NOW: &str = "2026-11-24T12:00:00Z";

    fn four() -> ([CollectionFacts; 4], OrderFile) {
        (
            [page("A", None), page("B", None), page("C", None), page("D", None)],
            names(&["A", "B", "C", "D"]),
        )
    }

    #[test]
    fn a_collection_moves_to_the_top() {
        let (pages, order) = four();
        let next = moved(&pages, Some(&order), "C", None, time(NOW)).unwrap();
        assert_eq!(next.names(), ["C", "A", "B", "D"]);
        assert_eq!(next.collections[0].placed_at, Some(time(NOW)));
        assert!(next.collections[1..].iter().all(|entry| entry.placed_at.is_none()));
    }

    #[test]
    fn a_collection_moves_under_another() {
        let (pages, order) = four();
        assert_eq!(
            moved(&pages, Some(&order), "A", Some("C"), time(NOW)).unwrap().names(),
            ["B", "C", "A", "D"]
        );
        assert_eq!(
            moved(&pages, Some(&order), "D", Some("A"), time(NOW)).unwrap().names(),
            ["A", "D", "B", "C"]
        );
    }

    #[test]
    fn a_move_to_its_own_place_changes_nothing() {
        let (pages, mut order) = four();
        order.collections[2].placed_at = Some(time("2026-01-01T00:00:00Z"));
        let same = moved(&pages, Some(&order), "C", Some("B"), time(NOW)).unwrap();
        assert_eq!(same, order);
        assert_eq!(moved(&pages, Some(&order), "A", None, time(NOW)).unwrap(), order);
        assert_eq!(moved(&pages, Some(&order), "C", Some("C"), time(NOW)).unwrap(), order);
    }

    #[test]
    fn a_move_keeps_the_other_times() {
        let (pages, mut order) = four();
        order.collections[3].placed_at = Some(time("2026-01-01T00:00:00Z"));
        let next = moved(&pages, Some(&order), "A", Some("B"), time(NOW)).unwrap();
        assert_eq!(next.names(), ["B", "A", "C", "D"]);
        assert_eq!(next.collections[1].placed_at, Some(time(NOW)));
        assert_eq!(next.collections[3].placed_at, Some(time("2026-01-01T00:00:00Z")));
        assert_eq!(next.collections[0].placed_at, None);
    }

    #[test]
    fn a_missing_collection_refuses_the_move() {
        let (pages, order) = four();
        assert_eq!(
            moved(&pages, Some(&order), "Nope", None, time(NOW)),
            Err(MoveError::CollectionNotFound { collection: "Nope".into() })
        );
        assert_eq!(
            moved(&pages, Some(&order), "A", Some("Gone"), time(NOW)),
            Err(MoveError::CollectionNotFound { collection: "Gone".into() })
        );
    }

    #[test]
    fn a_move_without_a_file_starts_from_the_shown_order() {
        let pages = [legacy("A", 0), legacy("B", 1), page("New", Some("2026-11-24T00:00:00Z"))];
        let next = moved(&pages, None, "A", Some("B"), time(NOW)).unwrap();
        assert_eq!(next.names(), ["New", "B", "A"]);
    }

    // ── КП-Т8: what a write holds ───────────────────────────────────────

    #[test]
    fn a_write_takes_in_new_pages_and_drops_gone_entries() {
        let pages = [
            page("A", Some("2026-01-01T00:00:00Z")),
            page("New", Some("2026-11-24T00:00:00Z")),
        ];
        let order = file(vec![
            entry("Gone", None, Some("2026-11-01T00:00:00Z")),
            entry("A", Some("2025-01-01T00:00:00Z"), Some("2026-11-02T00:00:00Z")),
        ]);
        assert_eq!(
            to_write(&pages, Some(&order)),
            file(vec![
                entry("New", Some("2026-11-24T00:00:00Z"), None),
                entry("A", Some("2026-01-01T00:00:00Z"), Some("2026-11-02T00:00:00Z")),
            ])
        );
    }

    // ── renamed ─────────────────────────────────────────────────────────

    #[test]
    fn a_rename_keeps_the_entry_in_its_place() {
        let order = file(vec![
            entry("A", None, None),
            entry("Old", Some("2026-01-01T00:00:00Z"), Some("2026-11-01T00:00:00Z")),
            entry("New", None, None),
        ]);
        assert_eq!(
            renamed(&order, "Old", "New"),
            file(vec![
                entry("A", None, None),
                entry("New", Some("2026-01-01T00:00:00Z"), Some("2026-11-01T00:00:00Z")),
            ])
        );
        assert_eq!(renamed(&order, "Missing", "Other"), order);
    }

    // ── КП-Т14 … КП-Т17: merging versions ───────────────────────────────

    const T1: &str = "2026-11-24T10:00:00Z";
    const T2: &str = "2026-11-24T11:00:00Z";

    #[test]
    fn moves_of_different_collections_both_survive() {
        let one = file(vec![
            entry("D", None, Some(T1)),
            entry("A", None, None),
            entry("B", None, None),
            entry("C", None, None),
        ]);
        let two = file(vec![
            entry("B", None, None),
            entry("C", None, None),
            entry("A", None, Some(T2)),
            entry("D", None, None),
        ]);
        assert_eq!(merge(&[one.clone(), two.clone()]).names(), ["D", "B", "C", "A"]);
        assert_eq!(merge(&[two, one]).names(), ["D", "B", "C", "A"]);
    }

    #[test]
    fn the_later_move_of_one_collection_wins() {
        let early = file(vec![entry("B", None, None), entry("A", None, Some(T1)), entry("C", None, None)]);
        let late = file(vec![entry("B", None, None), entry("C", None, None), entry("A", None, Some(T2))]);
        assert_eq!(merge(&[early.clone(), late.clone()]).names(), ["B", "C", "A"]);
        assert_eq!(merge(&[late, early]).names(), ["B", "C", "A"]);
    }

    #[test]
    fn a_collection_only_one_version_has_stands_under_its_anchor() {
        let base = file(vec![entry("A", None, Some(T2)), entry("B", None, None), entry("C", None, None)]);
        let other = file(vec![
            entry("B", None, None),
            entry("Extra", None, None),
            entry("A", None, None),
            entry("C", None, None),
        ]);
        assert_eq!(merge(&[base.clone(), other]).names(), ["A", "B", "Extra", "C"]);

        let first_in_other = file(vec![entry("Top", None, None), entry("A", None, None)]);
        assert_eq!(merge(&[base.clone(), first_in_other]).names(), ["Top", "A", "B", "C"]);

        let anchor_missing = file(vec![entry("Unknown", None, None), entry("Extra", None, None)]);
        assert_eq!(merge(&[base, anchor_missing]).names(), ["Unknown", "Extra", "A", "B", "C"]);
    }

    #[test]
    fn merging_one_version_or_a_twin_gives_it_back() {
        let version = file(vec![entry("A", None, Some(T1)), entry("B", Some(T2), None), entry("C", None, Some(T2))]);
        assert_eq!(merge(std::slice::from_ref(&version)), version);
        assert_eq!(merge(&[version.clone(), version.clone()]), version);
        assert_eq!(merge(&[]), OrderFile::default());
    }

    #[test]
    fn merging_the_merged_result_again_gives_the_same_bytes() {
        let one = file(vec![
            entry("D", None, Some(T1)),
            entry("A", None, None),
            entry("B", None, None),
            entry("C", None, None),
            entry("Only One", None, None),
        ]);
        let two = file(vec![
            entry("B", None, None),
            entry("C", None, None),
            entry("A", None, Some(T2)),
            entry("D", None, None),
        ]);
        let merged = merge(&[one.clone(), two.clone()]);
        let again = merge(&[merged.clone(), one, two]);
        assert_eq!(serialize(&again), serialize(&merged));
    }

    // ── instants ────────────────────────────────────────────────────────

    #[test]
    fn instants_read_every_accepted_form() {
        assert_eq!(instant(&time("1970-01-01T00:00:00Z")), Some(0));
        assert_eq!(instant(&time("1970-01-02")), Some(SECONDS_PER_DAY));
        assert_eq!(instant(&time("2026-11-24T10:15:02Z")), Some(1_795_515_302));
        assert_eq!(instant(&time("2026-11-24T13:15:02+03:00")), Some(1_795_515_302));
        assert_eq!(instant(&time("2026-11-24T10:15:02")), Some(1_795_515_302));
    }
}
