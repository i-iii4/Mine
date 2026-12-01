// Shared Markdown body transformations — pure functions with no IO.
//
// Phase 18.H.3 migration: convert legacy percent-encoded markdown image
// embeds (`![alt](Title%20%28image%201%29.jpg)`) into Obsidian wikilinks
// (`![[Title (image 1).jpg|alt]]`). Remote URLs (http/https) are left
// untouched — they are genuine URL references, not local filesystem
// lookups.
//
// The transformation is stable: applying it twice yields the same
// result as applying it once. This lets a user re-run the migration
// safely without corrupting already-converted bodies.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use crate::domain::element::{
    body_embeds_outside_code, inline_media_spans_outside_code, markdown_image_source, BodyEmbed,
    InlineMediaReference, InlineMediaSyntax,
};
use crate::domain::markdown_link::{
    encode_destination_like, inline_links_outside_code, is_external_destination,
    unescape_destination, wikilinks_outside_code,
};

/// Rewrite markdown image embeds into Obsidian wikilinks for every
/// locally-addressed URL in `body`. Returns the new body.
///
/// Rules:
/// - `![alt](<local-url>)` -> `![[<decoded-name>|alt]]` (alt preserved)
/// - `![](<local-url>)`    -> `![[<decoded-name>]]`     (no alt)
/// - `![alt](<remote-url>)` kept as-is
/// - `![[...]]` already a wikilink: kept as-is
///
/// Decoding is percent-decode on local URLs only — the filename on
/// disk is the decoded form. A `|` in alt text is escaped to `&#124;`
/// so it does not split the wikilink. A `]]` inside a filename (rare)
/// falls back to keeping the original markdown form. An image in code is an
/// example, not an embed, and stays byte for byte (`SPEC_AUDIT_FIXES.md`,
/// Д2.5; `markdown_link::inline_links_outside_code`).
#[must_use]
pub fn convert_markdown_images_to_wikilinks(body: &str) -> String {
    let mut images: Vec<_> = inline_links_outside_code(body)
        .into_iter()
        .filter(|link| link.image)
        .collect();
    images.sort_by_key(|image| image.start);
    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    for image in images {
        let url = &body[image.destination.clone()];
        // A title has no place in a wikilink: such an image keeps its form.
        let titled = !body[image.destination.end..image.end]
            .trim_start_matches('>')
            .trim_end_matches(')')
            .trim()
            .is_empty();
        if url.starts_with("http://") || url.starts_with("https://") || url.is_empty() || titled {
            continue;
        }

        // Local URL: decode and emit as wikilink.
        let decoded: String = percent_encoding::percent_decode_str(&unescape_destination(url))
            .decode_utf8_lossy()
            .into_owned();
        if decoded.contains("]]") {
            // Pathological filename: leave the original markdown form.
            continue;
        }

        out.push_str(&body[cursor..image.start]);
        out.push_str("![[");
        out.push_str(&decoded);
        let alt_trimmed = body[image.text].trim();
        if !alt_trimmed.is_empty() {
            out.push('|');
            out.push_str(&alt_trimmed.replace('|', "&#124;").replace('\n', " "));
        }
        out.push_str("]]");
        cursor = image.end;
    }
    out.push_str(&body[cursor..]);
    out
}

/// Rewrite the target of every wikilink outside code for which `retarget`
/// returns a new one.
///
/// Applies to both text links (`[[note]]`) and embeds (`![[note]]`).
/// `retarget` receives the target without its `#...` fragment and alias; both
/// are kept. The caller decides what a target means, typically by resolving
/// it the way Obsidian does (SPEC_AUDIT_FIXES.md, Ф3): `[[Foo]]` names
/// `Elements/Foo.md` as much as `[[Elements/Foo]]` does. A wikilink in code is no
/// link to Obsidian and stays as written (Г1.7,
/// `markdown_link::wikilinks_outside_code`); so do other wikilinks and all
/// other text, byte for byte.
pub fn retarget_wikilinks(body: &str, mut retarget: impl FnMut(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    for wikilink in wikilinks_outside_code(body) {
        let inner = &body[wikilink.inner.clone()];
        let mut parts = inner.splitn(2, '|');
        let raw_target = parts.next().unwrap_or("").trim();
        let (target_base, target_fragment) = split_wikilink_fragment(raw_target);
        let Some(new_target) = retarget(target_base) else {
            continue;
        };
        out.push_str(&body[cursor..wikilink.inner.start]);
        out.push_str(&new_target);
        if let Some(fragment) = target_fragment {
            out.push('#');
            out.push_str(fragment);
        }
        if let Some(alias) = parts.next() {
            out.push('|');
            out.push_str(alias);
        }
        cursor = wikilink.inner.end;
    }
    out.push_str(&body[cursor..]);
    out
}

fn split_wikilink_fragment(target: &str) -> (&str, Option<&str>) {
    crate::links::split_link_fragment(target)
}

/// Rewrite local inline-media references according to `renames`.
///
/// Supports both canonical Obsidian embeds (`![[file]]`, `![[file|alt]]`) and
/// legacy markdown images (`![alt](file%20name.jpg)`). Only local filenames
/// present in `renames` are rewritten; remote URLs and non-matching embeds are
/// preserved verbatim.
///
/// Keys are references as the parser reads them (a Markdown URL
/// percent-decoded). An embed gets the new value as written. A rename keeps
/// the file in its folder, and a Markdown path resolves from the note's
/// folder (`SPEC_AUDIT_FIXES.md`, Ф3): a Markdown image keeps its written
/// prefix (`../Media/`) and its encoding, and only its file-name segment
/// becomes the file name of the new value.
///
/// Code is never rewritten (Д2.5): an image or an embed in a code block or
/// a code span is an example, not a reference, and stays byte for byte
/// (`markdown_link::inline_links_outside_code`, `wikilinks_outside_code`).
#[must_use]
pub fn rename_inline_media_references(body: &str, renames: &BTreeMap<String, String>) -> String {
    if renames.is_empty() {
        return body.to_string();
    }

    // Each rewritten span of the body and what it becomes.
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    for embed in wikilinks_outside_code(body).into_iter().filter(|wikilink| wikilink.embed) {
        let mut parts = body[embed.inner.clone()].splitn(2, '|');
        let Some(new_name) = renames.get(parts.next().unwrap_or("").trim()) else {
            continue;
        };
        let mut inner = new_name.clone();
        if let Some(alias) = parts.next() {
            inner.push('|');
            inner.push_str(alias);
        }
        edits.push((embed.inner, inner));
    }
    for image in inline_links_outside_code(body).into_iter().filter(|link| link.image) {
        let raw_url = &body[image.destination.clone()];
        if is_external_destination(&unescape_destination(raw_url)) {
            continue;
        }
        if let Some(new_name) = markdown_image_source(raw_url).and_then(|decoded| renames.get(&decoded)) {
            // Only the destination changes; the alt text, the angle
            // brackets and the title stay as written.
            let destination = renamed_markdown_url(raw_url, new_name, image.angle_brackets);
            edits.push((image.destination, destination));
        }
    }
    // Both lists come from the same walk of the body: the spans are disjoint.
    edits.sort_by_key(|(span, _)| span.start);

    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    for (span, replacement) in edits {
        out.push_str(&body[cursor..span.start]);
        out.push_str(&replacement);
        cursor = span.end;
    }
    out.push_str(&body[cursor..]);
    out
}

/// `raw_url` with its file-name segment replaced by the file name of
/// `new_name`: the directory prefix and a `#fragment` stay as written, and
/// the new name is encoded the way the old one was.
fn renamed_markdown_url(raw_url: &str, new_name: &str, angle_brackets: bool) -> String {
    let (prefix, rest) = raw_url
        .rfind('/')
        .map_or(("", raw_url), |slash| raw_url.split_at(slash + 1));
    let (segment, fragment) = rest.find(['#', '?']).map_or((rest, ""), |hash| rest.split_at(hash));
    let file_name = new_name.rsplit('/').next().unwrap_or(new_name);
    format!(
        "{prefix}{}{fragment}",
        encode_destination_like(segment, angle_brackets, file_name)
    )
}

/// Rewrite the destination of each Markdown link and image outside code for
/// which `retarget` returns a new path (`SPEC_AUDIT_FIXES.md`, Ф3, В1.3).
///
/// `retarget` receives a local destination as written, without its angle
/// brackets and with its backslash escapes resolved, still percent-encoded
/// and with any `#fragment`; it returns the new file path, decoded and
/// without a fragment. The new path is written in the style of the old one
/// (`encode_destination_like`); the fragment or query, the title, the link
/// text and the angle brackets stay byte for byte. Destinations outside the
/// space are never offered, and code is never rewritten. An image inside a
/// link's text is rewritten like any other (Г1.6).
pub fn retarget_markdown_destinations(
    body: &str,
    mut retarget: impl FnMut(&str) -> Option<String>,
) -> String {
    let mut links = inline_links_outside_code(body);
    // A nested image's destination comes before its link's: rewrite in the
    // order destinations stand in the text.
    links.sort_by_key(|link| link.destination.start);
    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    for link in links {
        let written = &body[link.destination.clone()];
        let destination = unescape_destination(written);
        if is_external_destination(&destination) {
            continue;
        }
        let Some(new_path) = retarget(&destination) else {
            continue;
        };
        let (written_path, suffix) = written.split_at(written.find(['#', '?']).unwrap_or(written.len()));
        out.push_str(&body[cursor..link.destination.start]);
        out.push_str(&encode_destination_like(written_path, link.angle_brackets, &new_path));
        out.push_str(suffix);
        cursor = link.destination.end;
    }
    out.push_str(&body[cursor..]);
    out
}

/// Remove local inline-media references listed in `removals`.
///
/// Supports both canonical Obsidian embeds (`![[file]]`, `![[file|alt]]`) and
/// legacy markdown images (`![alt](file%20name.jpg)`). When a removed media
/// reference occupies a whole line, the whole line is removed so article bodies
/// do not retain an empty media row. An image or an embed in code is an
/// example, not a reference, and stays byte for byte (`SPEC_AUDIT_FIXES.md`,
/// Д2.5; `inline_media_spans_outside_code`).
#[must_use]
pub fn remove_inline_media_references(body: &str, removals: &BTreeSet<String>) -> String {
    if removals.is_empty() {
        return body.to_string();
    }
    let ranges = inline_media_spans_outside_code(body)
        .into_iter()
        .filter(|span| !is_remote_markdown_image(&span.reference))
        .filter(|span| removals.contains(&span.reference.source))
        .map(|span| expand_media_removal_range(body, span.range.start, span.range.end))
        .collect();
    remove_ranges(body, ranges)
}

/// Remove the one inline media reference whose `!` is the `opener`-th `![`
/// of the body, counted from 0 in document order (`SPEC_AUDIT_FIXES.md`,
/// Г1.4). Returns the new body and the removed reference, for the caller to
/// check that it names the file it meant; `None` when no reference opens
/// there.
///
/// The `![` count is the coordinate the reading view and the core share: the
/// view finds the clicked image's `![` in the source and counts the ones
/// before it, with no Markdown reading of its own to disagree with this one
/// about titles, angle brackets, parentheses or spellings of a name. Every
/// other reference stays byte for byte.
///
/// The count takes in every `![`, those in code too, as the view's does; but
/// an opener inside code names no reference, since code is never shown as an
/// image (Д2.5): `None` then, and nothing is removed.
#[must_use]
pub fn remove_inline_media_reference_at_opener(
    body: &str,
    opener: usize,
) -> Option<(String, InlineMediaReference)> {
    let (start, _) = body.match_indices("![").nth(opener)?;
    let span = inline_media_spans_outside_code(body)
        .into_iter()
        .find(|span| span.range.start == start)?;
    let range = expand_media_removal_range(body, span.range.start, span.range.end);
    Some((remove_ranges(body, vec![range]), span.reference))
}

/// The bytes of every line of the YouTube video `video_id` in `body`, in
/// document order (SPEC_NOTE_BODY_CONTENT.md, МТ11.1): each embed in the
/// picture syntax of Markdown whose address the shared grammar reads as this
/// video, in whichever form the address is written. A line in code is an
/// example, not a video, and is not listed.
#[must_use]
pub fn youtube_video_line_ranges(body: &str, video_id: &str) -> Vec<Range<usize>> {
    body_embeds_outside_code(body)
        .into_iter()
        .filter(|span| matches!(&span.embed, BodyEmbed::YoutubeVideo(video) if video.video_id == video_id))
        .map(|span| span.range)
        .collect()
}

/// Put `replacement` in the place of every line of the YouTube video
/// `video_id` (МТ11.7, Download Media): the downloaded file stands where the
/// video stood, at each of its places. Every other byte stays as written.
#[must_use]
pub fn replace_youtube_video_lines(body: &str, video_id: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut cursor = 0;
    for range in youtube_video_line_ranges(body, video_id) {
        out.push_str(&body[cursor..range.start]);
        out.push_str(replacement);
        cursor = range.end;
    }
    out.push_str(&body[cursor..]);
    out
}

/// Remove every line of the YouTube video `video_id` (МТ11.7, Delete Embed),
/// the way a medium is removed from a text: a line the video has to itself
/// goes whole, with one of the blank lines round it
/// (`remove_inline_media_references`).
#[must_use]
pub fn remove_youtube_video_lines(body: &str, video_id: &str) -> String {
    let ranges = youtube_video_line_ranges(body, video_id)
        .into_iter()
        .map(|range| expand_media_removal_range(body, range.start, range.end))
        .collect();
    remove_ranges(body, ranges)
}

/// A Markdown image of a remote URL: never a reference to remove by name.
fn is_remote_markdown_image(reference: &InlineMediaReference) -> bool {
    reference.syntax == InlineMediaSyntax::MarkdownImage
        && (reference.source.starts_with("http://") || reference.source.starts_with("https://"))
}

/// `body` without `ranges`, which may overlap.
fn remove_ranges(body: &str, mut ranges: Vec<(usize, usize)>) -> String {
    if ranges.is_empty() {
        return body.to_string();
    }

    ranges.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        if let Some((_, last_end)) = merged.last_mut() {
            if start <= *last_end {
                *last_end = (*last_end).max(end);
                continue;
            }
        }
        merged.push((start, end));
    }

    let mut out = String::with_capacity(body.len());
    let mut cursor = 0usize;
    for (start, end) in merged {
        out.push_str(&body[cursor..start]);
        cursor = end;
    }
    out.push_str(&body[cursor..]);
    out
}

/// Columns between two tab stops: CommonMark expands a tab to the next one.
const TAB_STOP_COLUMNS: usize = 4;

/// The most digits of an ordered list marker (CommonMark: from one to nine).
const MAX_ORDERED_MARKER_DIGITS: usize = 9;

/// The widest gap between a list marker and the item's text, in columns. One
/// column more makes the text indented code, and no task.
const MAX_LIST_MARKER_PADDING_COLUMNS: usize = 4;

/// What a toggle writes as the state of a task that becomes done.
const TASK_DONE: char = 'x';

/// What a toggle writes as the state of a task that becomes open.
const TASK_OPEN: char = ' ';

/// Why [`toggle_task_marker`] changed nothing.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TaskMarkerError {
    /// `item_start` is past the end of the body or inside a character.
    #[error("offset {item_start} is outside the body of {body_len} bytes or inside a character")]
    OutsideBody { item_start: usize, body_len: usize },
    /// No task list item starts at `item_start`: no list marker there, or no
    /// `[ ]`, `[x]` or `[X]` right after it.
    #[error("no task list item starts at offset {item_start}")]
    NoTask { item_start: usize },
    /// The task is not in the state the reader saw; `found_checked` is the
    /// state it is in.
    #[error(
        "the task at offset {item_start} is already {}",
        if *found_checked { "done" } else { "open" }
    )]
    OtherState { item_start: usize, found_checked: bool },
}

/// Toggle the GFM task whose list item starts at `item_start`, a byte offset
/// of `body` (SPEC_READING_MODE.md, Ч12.3). `checked` is the state the reader
/// saw: an open task (`[ ]`, or a tab between the brackets) becomes done
/// (`[x]`), a done one (`[x]`, `[X]`) becomes open (`[ ]`).
///
/// Exactly one byte of the body changes, the state character; every other
/// byte stays as written, line endings and Unicode spellings included, and
/// the offsets of the other tasks stay where they were.
///
/// The item is read the way GFM reads it, from `item_start` and within its
/// line: a list marker (`-`, `*`, `+`, or from one to nine digits with `.` or
/// `)`), a gap of one to four columns of spaces and tabs (a tab reaches the
/// next multiple of four, counted from the start of the line), `[`, the state
/// character, `]`, then a space, a tab or the end of the line. In a quote or
/// a callout the item starts at its marker after `> `. Other characters
/// between the brackets (`[/]`, `[-]`, `[>]`) make no task in GFM.
///
/// # Errors
///
/// [`TaskMarkerError`] when no task starts at `item_start`, or the one there
/// is not in the state `checked` says; the body is left as it was.
pub fn toggle_task_marker(
    body: &str,
    item_start: usize,
    checked: bool,
) -> Result<String, TaskMarkerError> {
    let state = task_state_offset(body, item_start)?;
    let found_checked = matches!(body.as_bytes()[state], b'x' | b'X');
    if found_checked != checked {
        return Err(TaskMarkerError::OtherState {
            item_start,
            found_checked,
        });
    }
    // The state character is ASCII: both slices end and begin on character
    // boundaries.
    let mut toggled = String::with_capacity(body.len());
    toggled.push_str(&body[..state]);
    toggled.push(if checked { TASK_OPEN } else { TASK_DONE });
    toggled.push_str(&body[state + 1..]);
    Ok(toggled)
}

/// The offset of the state character of the task list item that starts at
/// `item_start`, by the rule of [`toggle_task_marker`].
fn task_state_offset(body: &str, item_start: usize) -> Result<usize, TaskMarkerError> {
    let bytes = body.as_bytes();
    if item_start >= bytes.len() || !body.is_char_boundary(item_start) {
        return Err(TaskMarkerError::OutsideBody {
            item_start,
            body_len: bytes.len(),
        });
    }
    let no_task = || TaskMarkerError::NoTask { item_start };
    let line_start = body[..item_start]
        .rfind(['\n', '\r'])
        .map_or(0, |line_end| line_end + 1);
    let marker_len = list_marker_len(&bytes[item_start..]).ok_or_else(no_task)?;
    let mut cursor = item_start + marker_len;
    let padding_start = body[line_start..cursor].chars().fold(0, next_column);
    let mut column = padding_start;
    while let Some(&byte @ (b' ' | b'\t')) = bytes.get(cursor) {
        column = next_column(column, char::from(byte));
        cursor += 1;
    }
    if !(1..=MAX_LIST_MARKER_PADDING_COLUMNS).contains(&(column - padding_start)) {
        return Err(no_task());
    }
    let state = cursor + 1;
    let opens = bytes.get(cursor) == Some(&b'[');
    let holds_state = matches!(bytes.get(state), Some(b' ' | b'\t' | b'x' | b'X'));
    let closes = bytes.get(state + 1) == Some(&b']');
    let ends = matches!(bytes.get(state + 2), None | Some(b' ' | b'\t' | b'\n' | b'\r'));
    if opens && holds_state && closes && ends {
        Ok(state)
    } else {
        Err(no_task())
    }
}

/// The length of the list marker `rest` starts with, `None` when it starts
/// with none.
fn list_marker_len(rest: &[u8]) -> Option<usize> {
    match rest.first()? {
        b'-' | b'*' | b'+' => Some(1),
        b'0'..=b'9' => {
            let digits = rest.iter().take_while(|byte| byte.is_ascii_digit()).count();
            let delimited = matches!(rest.get(digits), Some(b'.' | b')'));
            (digits <= MAX_ORDERED_MARKER_DIGITS && delimited).then_some(digits + 1)
        }
        _ => None,
    }
}

/// The column after `ch` written at `column`.
fn next_column(column: usize, ch: char) -> usize {
    if ch == '\t' {
        column + TAB_STOP_COLUMNS - column % TAB_STOP_COLUMNS
    } else {
        column + 1
    }
}

fn expand_media_removal_range(body: &str, start: usize, end: usize) -> (usize, usize) {
    let line_start = body[..start]
        .rfind('\n')
        .map(|index| index + 1)
        .unwrap_or(0);
    let line_end = body[end..]
        .find('\n')
        .map(|index| end + index)
        .unwrap_or(body.len());

    if !body[line_start..start].trim().is_empty() || !body[end..line_end].trim().is_empty() {
        return (start, end);
    }

    let bytes = body.as_bytes();
    let mut remove_start = line_start;
    let mut remove_end = if line_end < body.len() {
        line_end + 1
    } else {
        line_end
    };

    if remove_start > 0 && remove_end < body.len() && bytes[remove_start - 1] == b'\n' {
        remove_start -= 1;
    } else if remove_start == 0 && remove_end < body.len() && bytes[remove_end] == b'\n' {
        remove_end += 1;
    } else if remove_end == body.len() && remove_start > 0 && bytes[remove_start - 1] == b'\n' {
        remove_start -= 1;
    }

    (remove_start, remove_end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn converts_local_markdown_without_alt() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![](photo.jpg)"),
            "![[photo.jpg]]"
        );
    }

    #[test]
    fn converts_encoded_local_markdown_decoding_parens() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![](Title%20%28image%201%29.jpg)"),
            "![[Title (image 1).jpg]]"
        );
    }

    #[test]
    fn converts_with_alt_using_pipe_separator() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![sunset](photo.jpg)"),
            "![[photo.jpg|sunset]]"
        );
    }

    #[test]
    fn converts_encoded_local_with_alt() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![view](Title%20%28image%201%29.jpg)"),
            "![[Title (image 1).jpg|view]]"
        );
    }

    #[test]
    fn preserves_remote_http_urls() {
        let input = "![](https://cdn.example.com/path%20with%20space.jpg)";
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    #[test]
    fn preserves_existing_wikilinks() {
        let input = "![[already.jpg]]\n\n![[other.png|alt text]]";
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    #[test]
    fn handles_mixed_document() {
        // Mix of: percent-encoded legacy markdown (what 18.F.1 writes),
        // remote URL, already-wikilink, and simple ASCII markdown.
        let input = "Intro paragraph.\n\n\
                     ![first](a%20%281%29.jpg)\n\n\
                     ![](https://remote.example/pic.png)\n\n\
                     ![[already.mp4]]\n\n\
                     ![cap](b.png)";
        let expected = "Intro paragraph.\n\n\
                        ![[a (1).jpg|first]]\n\n\
                        ![](https://remote.example/pic.png)\n\n\
                        ![[already.mp4]]\n\n\
                        ![[b.png|cap]]";
        assert_eq!(convert_markdown_images_to_wikilinks(input), expected);
    }

    #[test]
    fn idempotent_second_run_is_noop() {
        let input = "![alt](Title%20%28image%201%29.jpg)\n\n![](plain.png)";
        let once = convert_markdown_images_to_wikilinks(input);
        let twice = convert_markdown_images_to_wikilinks(&once);
        assert_eq!(once, twice);
    }

    #[test]
    fn escapes_pipe_in_alt_text() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![a | b](x.jpg)"),
            "![[x.jpg|a &#124; b]]"
        );
    }

    #[test]
    fn leaves_malformed_markdown_untouched() {
        // Missing closing paren — cannot parse, leave the raw text.
        let input = "![broken](no-close";
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    #[test]
    fn preserves_unicode_names() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![](Закат%20%28image%201%29.jpg)"),
            "![[Закат (image 1).jpg]]"
        );
    }

    #[test]
    fn falls_back_to_markdown_when_decoded_name_contains_close_delim() {
        // Filename literally containing `]]` would corrupt the wikilink;
        // leave the original markdown form.
        let input = "![alt](weird%5D%5Dname.jpg)";
        // percent-decoded → `weird]]name.jpg`
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    #[test]
    fn skips_empty_url() {
        let input = "![empty]()";
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    #[test]
    fn trims_surrounding_whitespace_in_alt() {
        assert_eq!(
            convert_markdown_images_to_wikilinks("![  padded  ](x.png)"),
            "![[x.png|padded]]"
        );
    }

    #[test]
    fn no_op_on_body_without_images() {
        let input = "Just a paragraph with **bold** and [a link](https://e.com).";
        assert_eq!(convert_markdown_images_to_wikilinks(input), input);
    }

    fn old_to_new(target: &str) -> Option<String> {
        (target == "Old Name").then(|| "New Name".to_string())
    }

    #[test]
    fn retarget_wikilinks_updates_text_and_embed_forms() {
        let input = "See [[Old Name]] and ![[Old Name|preview]], leave [[Other]].";
        let expected = "See [[New Name]] and ![[New Name|preview]], leave [[Other]].";
        assert_eq!(retarget_wikilinks(input, old_to_new), expected);
    }

    #[test]
    fn retarget_wikilinks_preserves_fragments() {
        let input = "See [[Old Name#^abc123]] and ![[Old Name#Heading|preview]].";
        let expected = "See [[New Name#^abc123]] and ![[New Name#Heading|preview]].";
        assert_eq!(retarget_wikilinks(input, old_to_new), expected);
    }

    #[test]
    fn retarget_wikilinks_hands_the_bare_target_to_the_resolver() {
        let mut seen = Vec::new();
        let input = "[[Elements/Foo#Heading|alias]] [[Foo]]";
        let output = retarget_wikilinks(input, |target| {
            seen.push(target.to_string());
            None
        });
        assert_eq!(output, input);
        assert_eq!(seen, ["Elements/Foo", "Foo"]);
    }

    #[test]
    fn rename_inline_media_references_updates_wikilinks_and_legacy_markdown() {
        let input = "![[Old Name (image 1).jpg|alt]]\n![cap](Old%20Name%20%28image%201%29.jpg)";
        let mut renames = BTreeMap::new();
        renames.insert(
            "Old Name (image 1).jpg".to_string(),
            "New Name (image 1).jpg".to_string(),
        );
        let expected = "![[New Name (image 1).jpg|alt]]\n![cap](New%20Name%20%28image%201%29.jpg)";
        assert_eq!(rename_inline_media_references(input, &renames), expected);
    }

    #[test]
    fn rename_inline_media_references_keeps_the_relative_prefix_of_a_markdown_path() {
        let input = "![cap](../Media/old.jpg) ![[Media/old.jpg]] ![](/Media/old.jpg#crop)";
        let renames = BTreeMap::from([
            ("../Media/old.jpg".to_string(), "Media/new name.jpg".to_string()),
            ("Media/old.jpg".to_string(), "Media/new name.jpg".to_string()),
            ("/Media/old.jpg".to_string(), "Media/new name.jpg".to_string()),
        ]);
        assert_eq!(
            rename_inline_media_references(input, &renames),
            "![cap](../Media/new%20name.jpg) ![[Media/new name.jpg]] ![](/Media/new%20name.jpg#crop)"
        );
    }

    #[test]
    fn rename_inline_media_references_keeps_the_encoding_style_of_a_markdown_path() {
        let input = "![](../Media/%D1%84%D0%BE%D1%82%D0%BE.jpg) ![](../Media/%D0%B0%20b.jpg)";
        let renames = BTreeMap::from([
            ("../Media/фото.jpg".to_string(), "Media/снимок 2.jpg".to_string()),
            ("../Media/а b.jpg".to_string(), "Media/c d.jpg".to_string()),
        ]);
        assert_eq!(
            rename_inline_media_references(input, &renames),
            "![](../Media/%D1%81%D0%BD%D0%B8%D0%BC%D0%BE%D0%BA%202.jpg) ![](../Media/c%20d.jpg)"
        );
    }

    /// В1.1: a rename changes the file name inside the destination and
    /// nothing around it: titles in all three forms and angle brackets stay.
    #[test]
    fn rename_inline_media_references_keeps_titles_and_angle_brackets() {
        let input = "![a](../Media/p.jpg \"t\") ![b](<../Media/p q.jpg> 't') ![c](../Media/Foo (image 1).jpg (t))";
        let renames = BTreeMap::from([
            ("../Media/p.jpg".to_string(), "Media/new.jpg".to_string()),
            ("../Media/p q.jpg".to_string(), "Media/c d.jpg".to_string()),
            ("../Media/Foo (image 1).jpg".to_string(), "Media/Bar (image 1).jpg".to_string()),
        ]);
        assert_eq!(
            rename_inline_media_references(input, &renames),
            "![a](../Media/new.jpg \"t\") ![b](<../Media/c d.jpg> 't') ![c](../Media/Bar%20%28image%201%29.jpg (t))"
        );
    }

    #[test]
    fn remove_inline_media_references_removes_a_titled_image_whole() {
        let input = "Intro\n\n![cap](Foo (image 1).jpg \"t\")\n\nOutro";
        let removals = BTreeSet::from(["Foo (image 1).jpg".to_string()]);
        assert_eq!(remove_inline_media_references(input, &removals), "Intro\n\nOutro");
    }

    #[test]
    fn converting_to_wikilinks_keeps_an_image_with_a_title() {
        let input = "![cap](<a b.jpg> \"title\") ![x](<c d.jpg>)";
        assert_eq!(
            convert_markdown_images_to_wikilinks(input),
            "![cap](<a b.jpg> \"title\") ![[c d.jpg|x]]"
        );
    }

    /// В1.3: a retarget hands each local destination to the resolver as
    /// written and writes the answer in the destination's own style, with its
    /// fragment, title and brackets; code and remote links are left alone.
    #[test]
    fn retarget_markdown_destinations_rewrites_only_the_path() {
        let input = "[a](Foo.md#Part \"t\") ![b](<Media/a b.jpg>) [c](Foo) [w](https://e.com/Foo.md) `[d](Foo.md)` [e](Other.md)";
        let mut seen = Vec::new();
        let output = retarget_markdown_destinations(input, |destination| {
            seen.push(destination.to_string());
            match destination {
                "Foo.md#Part" => Some("Archive/Foo bar.md".to_string()),
                "Media/a b.jpg" => Some("../Media/a b.jpg".to_string()),
                "Foo" => Some("Archive/Foo".to_string()),
                _ => None,
            }
        });
        assert_eq!(
            output,
            "[a](Archive/Foo%20bar.md#Part \"t\") ![b](<../Media/a b.jpg>) [c](Archive/Foo) [w](https://e.com/Foo.md) `[d](Foo.md)` [e](Other.md)"
        );
        assert_eq!(seen, ["Foo.md#Part", "Media/a b.jpg", "Foo", "Other.md"]);
    }

    /// Г1.6: an image inside a link is a reference of its own: a move
    /// rewrites its path and leaves the outer link as written.
    #[test]
    fn retarget_markdown_destinations_reaches_an_image_inside_a_link() {
        let input = "[![x](../Media/a.jpg)](https://e.com/page) [![y](<../Media/b c.jpg> \"t\")](Foo.md)";
        let output = retarget_markdown_destinations(input, |destination| match destination {
            "../Media/a.jpg" => Some("Media/a.jpg".to_string()),
            "../Media/b c.jpg" => Some("Media/b c.jpg".to_string()),
            "Foo.md" => Some("Archive/Foo.md".to_string()),
            _ => None,
        });
        assert_eq!(
            output,
            "[![x](Media/a.jpg)](https://e.com/page) [![y](<Media/b c.jpg> \"t\")](Archive/Foo.md)"
        );
    }

    /// Г1.7: Obsidian reads no link in code, so a rename leaves fenced,
    /// inline and indented code byte for byte. A line indented inside a list
    /// item or continuing a paragraph is text, not code.
    #[test]
    fn retarget_wikilinks_leaves_code_alone() {
        let input = "See [[Old Name]].\n\
                     \n\
                     ```\n\
                     [[Old Name]] fenced\n\
                     ```\n\
                     \n\
                     Inline `[[Old Name]]` and ``x [[Old Name]] y`` code, then [[Old Name|alias]].\n\
                     \n    \
                     [[Old Name]] indented code\n\
                     \n\
                     Text\n    \
                     [[Old Name]] continues the paragraph\n\
                     \n\
                     - item\n\
                     \n    \
                     [[Old Name]] in the item's second paragraph\n\
                     \n      \
                     [[Old Name]] indented code inside the item\n\
                     \n\
                     > quote\n\
                     >\n\
                     >     [[Old Name]] indented code inside the quote\n";
        let expected = input
            .replacen("See [[Old Name]]", "See [[New Name]]", 1)
            .replacen("[[Old Name|alias]]", "[[New Name|alias]]", 1)
            .replacen("    [[Old Name]] continues", "    [[New Name]] continues", 1)
            .replacen("    [[Old Name]] in the item's", "    [[New Name]] in the item's", 1);
        assert_eq!(retarget_wikilinks(input, old_to_new), expected);
    }

    /// Г1.7: a Markdown link in indented code is code too; one indented
    /// inside a list item is not.
    #[test]
    fn retarget_markdown_destinations_leaves_indented_code_alone() {
        let input = "Text.\n\n    [code](Foo.md)\n\n1. item\n\n   [text](Foo.md)\n\n~~~\n[fenced](Foo.md)\n~~~\n";
        let output = retarget_markdown_destinations(input, |destination| {
            (destination == "Foo.md").then(|| "Bar.md".to_string())
        });
        assert_eq!(
            output,
            "Text.\n\n    [code](Foo.md)\n\n1. item\n\n   [text](Bar.md)\n\n~~~\n[fenced](Foo.md)\n~~~\n"
        );
    }

    /// Д2.5: a media rename rewrites references, not examples: an image or an
    /// embed in fenced, indented or inline code stays byte for byte, a fence
    /// right after a list marker included, and the reference after that
    /// fence inside the item is rewritten.
    #[test]
    fn rename_inline_media_references_leaves_code_alone() {
        let input = "\
![x](photo.jpg) ![[photo.jpg|alt]]

    ![x](photo.jpg) indented

```
![x](photo.jpg) ![[photo.jpg]]
```

- ```md
  ![x](photo.jpg) ![[photo.jpg]]
  ```
  `![x](photo.jpg)` ![y](photo.jpg \"t\") ![[photo.jpg]]
";
        let renames = BTreeMap::from([("photo.jpg".to_string(), "Media/new.jpg".to_string())]);
        let expected = input
            .replacen(
                "![x](photo.jpg) ![[photo.jpg|alt]]",
                "![x](new.jpg) ![[Media/new.jpg|alt]]",
                1,
            )
            .replacen(
                "![y](photo.jpg \"t\") ![[photo.jpg]]",
                "![y](new.jpg \"t\") ![[Media/new.jpg]]",
                1,
            );
        assert_eq!(rename_inline_media_references(input, &renames), expected);
    }

    /// Д2.5: removing a media removes its references, not examples: an image
    /// or an embed in fenced, indented, list-fenced or inline code stays byte
    /// for byte.
    #[test]
    fn remove_inline_media_references_leaves_code_alone() {
        let input = "\
Real ![x](photo.jpg) and ![[photo.jpg|alt]].

    ![x](photo.jpg) indented

```
![x](photo.jpg) ![[photo.jpg]]
```

- ```md
  ![x](photo.jpg)
  ```
  Item ![y](photo.jpg \"t\") `![z](photo.jpg)` end.
";
        let removals = BTreeSet::from(["photo.jpg".to_string()]);
        assert_eq!(
            remove_inline_media_references(input, &removals),
            "\
Real  and .

    ![x](photo.jpg) indented

```
![x](photo.jpg) ![[photo.jpg]]
```

- ```md
  ![x](photo.jpg)
  ```
  Item  `![z](photo.jpg)` end.
"
        );
    }

    /// Д2.5, Г1.4: the opener still counts every `![` of the body, code
    /// included, the way the reading view counts; an opener inside code
    /// names no reference and removes nothing.
    #[test]
    fn remove_inline_media_reference_at_opener_never_removes_code() {
        let input = "```\n![x](p.jpg)\n```\n\n- ```md\n  ![x](p.jpg)\n  ```\n  `![x](p.jpg)` ![y](p.jpg)\n";
        for opener in 0..3 {
            assert_eq!(remove_inline_media_reference_at_opener(input, opener), None, "{opener}");
        }
        let (removed, reference) = remove_inline_media_reference_at_opener(input, 3).unwrap();
        assert_eq!(
            removed,
            "```\n![x](p.jpg)\n```\n\n- ```md\n  ![x](p.jpg)\n  ```\n  `![x](p.jpg)` \n"
        );
        assert_eq!(reference.source, "p.jpg");
    }

    /// Д2.5: the migration converts images, not examples in code.
    #[test]
    fn converting_to_wikilinks_leaves_code_alone() {
        let input = "![a](a.jpg)\n\n    ![f](f.jpg)\n\n```\n![b](b.jpg)\n```\n\n- ```md\n  ![c](c.jpg)\n  ```\n  ![d](d.jpg) `![e](e.jpg)`\n";
        assert_eq!(
            convert_markdown_images_to_wikilinks(input),
            "![[a.jpg|a]]\n\n    ![f](f.jpg)\n\n```\n![b](b.jpg)\n```\n\n- ```md\n  ![c](c.jpg)\n  ```\n  ![[d.jpg|d]] `![e](e.jpg)`\n"
        );
    }

    /// Д2.5: a wikilink in a fence right after a list marker is code.
    #[test]
    fn retarget_wikilinks_leaves_a_fence_after_a_list_marker_alone() {
        let input = "- ```md\n  [[Old Name]]\n  ```\n  See [[Old Name]].\n";
        assert_eq!(
            retarget_wikilinks(input, old_to_new),
            "- ```md\n  [[Old Name]]\n  ```\n  See [[New Name]].\n"
        );
    }

    #[test]
    fn rename_inline_media_references_leaves_remote_urls_unchanged() {
        let input = "![cap](https://cdn.example.com/Old%20Name.jpg)";
        let mut renames = BTreeMap::new();
        renames.insert("Old Name.jpg".to_string(), "New Name.jpg".to_string());
        assert_eq!(rename_inline_media_references(input, &renames), input);
    }

    #[test]
    fn remove_inline_media_references_removes_wikilink_media_line() {
        let input = "Intro\n\n![[photo.jpg|alt]]\n\nOutro";
        let mut removals = BTreeSet::new();
        removals.insert("photo.jpg".to_string());
        assert_eq!(
            remove_inline_media_references(input, &removals),
            "Intro\n\nOutro"
        );
    }

    #[test]
    fn remove_inline_media_reference_at_opener_removes_only_that_reference() {
        let input = "a\n\n![[photo.png]]\n\nb\n\n![[photo.png]]\n\nc";
        let embed = InlineMediaReference {
            source: "photo.png".to_string(),
            syntax: InlineMediaSyntax::ObsidianEmbed,
        };

        assert_eq!(
            remove_inline_media_reference_at_opener(input, 0),
            Some(("a\n\nb\n\n![[photo.png]]\n\nc".to_string(), embed.clone()))
        );
        assert_eq!(
            remove_inline_media_reference_at_opener(input, 1),
            Some(("a\n\n![[photo.png]]\n\nb\n\nc".to_string(), embed))
        );
        // No such opener.
        assert_eq!(remove_inline_media_reference_at_opener(input, 5), None);
    }

    /// Г1.4: the opener count names one image whatever its title, angle
    /// brackets, parentheses or spelling; an opener that starts no reference
    /// names nothing; every other image stays byte for byte.
    #[test]
    fn remove_inline_media_reference_at_opener_keeps_the_other_images_byte_for_byte() {
        let cases = [
            ("![a](p.jpg \"t1\")\n\n![b](p.jpg \"t2\")\n", 1, "![a](p.jpg \"t1\")\n", "p.jpg"),
            ("![a](<p q.jpg>)\n\n![b](<p q.jpg> 't')\n", 1, "![a](<p q.jpg>)\n", "p q.jpg"),
            ("![a](Foo (1).jpg)\n\n![b](Foo (1).jpg (t))\n", 1, "![a](Foo (1).jpg)\n", "Foo (1).jpg"),
            ("x ![[p.jpg]] y ![](../p.jpg) z ![](./p%2Ejpg)", 2, "x ![[p.jpg]] y ![](../p.jpg) z ", "./p.jpg"),
            ("`![` ![](p.jpg) ![](p.jpg)", 2, "`![` ![](p.jpg) ", "p.jpg"),
        ];
        for (body, opener, expected, source) in cases {
            let (removed, reference) = remove_inline_media_reference_at_opener(body, opener).unwrap();
            assert_eq!(removed, expected, "{body}");
            assert_eq!(reference.source, source, "{body}");
        }
        assert_eq!(remove_inline_media_reference_at_opener("`![` ![](p.jpg)", 0), None);
        assert_eq!(remove_inline_media_reference_at_opener("![[broken\n![](p.jpg)", 0), None);
    }

    #[test]
    fn remove_inline_media_references_removes_legacy_markdown_media_line() {
        let input = "Intro\n\n![cap](Old%20Name.jpg)\n\nOutro";
        let mut removals = BTreeSet::new();
        removals.insert("Old Name.jpg".to_string());
        assert_eq!(
            remove_inline_media_references(input, &removals),
            "Intro\n\nOutro"
        );
    }

    /// МТ11.7: every line of the video goes, in whichever form its address
    /// is written; another video, a plain link and a line in code stay.
    #[test]
    fn remove_youtube_video_lines_removes_each_line_of_that_video_only() {
        let body = "# Article\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\nText.\n\n![](https://youtu.be/dQw4w9WgXcQ)\n\n![](https://www.youtube.com/watch?v=9KDDhAOyv9k)\n\n[link](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\n`![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)`\n";
        assert_eq!(
            remove_youtube_video_lines(body, "dQw4w9WgXcQ"),
            "# Article\n\nText.\n\n![](https://www.youtube.com/watch?v=9KDDhAOyv9k)\n\n[link](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\n`![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)`\n"
        );
        assert_eq!(remove_youtube_video_lines(body, "abcdefghijk"), body);
        assert_eq!(remove_youtube_video_lines("![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n", "dQw4w9WgXcQ"), "");
    }

    /// МТ11.7: the file stands at each place of the video; every other byte
    /// of the text stays, a line that shares its row with words included.
    #[test]
    fn replace_youtube_video_lines_puts_the_embed_at_each_place_of_the_video() {
        let body = "# Article\r\n\r\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\r\n\r\nSee ![again](https://www.youtube.com/embed/dQw4w9WgXcQ) here.\r\n\r\n![](https://www.youtube.com/watch?v=9KDDhAOyv9k)\r\n";
        assert_eq!(
            replace_youtube_video_lines(body, "dQw4w9WgXcQ", "![[Article (video 1).mp4]]"),
            "# Article\r\n\r\n![[Article (video 1).mp4]]\r\n\r\nSee ![[Article (video 1).mp4]] here.\r\n\r\n![](https://www.youtube.com/watch?v=9KDDhAOyv9k)\r\n"
        );
        assert_eq!(youtube_video_line_ranges(body, "dQw4w9WgXcQ").len(), 2);
        assert!(youtube_video_line_ranges("```\n![](https://youtu.be/dQw4w9WgXcQ)\n```\n", "dQw4w9WgXcQ").is_empty());
    }

    #[test]
    fn remove_inline_media_references_keeps_remote_urls() {
        let input = "![cap](https://cdn.example.com/photo.jpg)";
        let mut removals = BTreeSet::new();
        removals.insert("photo.jpg".to_string());
        assert_eq!(remove_inline_media_references(input, &removals), input);
    }

    /// `toggled` is `body` with the one byte at `at` turned to `state`.
    fn assert_only_state_changed(body: &str, toggled: &str, at: usize, state: u8) {
        let (before, after) = (body.as_bytes(), toggled.as_bytes());
        assert_eq!(before.len(), after.len(), "{body:?}");
        let changed: Vec<usize> = (0..before.len()).filter(|&i| before[i] != after[i]).collect();
        assert_eq!(changed, [at], "{body:?}");
        assert_eq!(after[at], state, "{body:?}");
    }

    /// The offset of the state character of the task at `item_start`.
    fn state_at(body: &str, item_start: usize) -> usize {
        item_start + body[item_start..].find('[').unwrap() + 1
    }

    /// Ч12.2, Ч12.3: every list marker of GFM, open and done; the state byte
    /// changes and nothing else does.
    #[test]
    fn toggle_task_marker_turns_one_state_byte_for_every_list_marker() {
        let cases = [
            ("- [ ] open", false, b'x'),
            ("* [ ] open", false, b'x'),
            ("+ [ ] open", false, b'x'),
            ("1. [ ] open", false, b'x'),
            ("1) [ ] open", false, b'x'),
            ("123456789. [ ] nine digits", false, b'x'),
            ("- [x] done", true, b' '),
            ("- [X] done", true, b' '),
            ("7) [x] done", true, b' '),
        ];
        for (body, checked, state) in cases {
            let toggled = toggle_task_marker(body, 0, checked).unwrap();
            assert_only_state_changed(body, &toggled, state_at(body, 0), state);
        }
        assert_eq!(
            toggle_task_marker("1234567890. [ ] ten digits", 0, false),
            Err(TaskMarkerError::NoTask { item_start: 0 })
        );
    }

    /// Ч12.3: the gap after the marker is one to four columns of spaces and
    /// tabs, a tab reaching the next multiple of four from the start of the
    /// line; a tab between the brackets is an open task, as GFM reads it.
    #[test]
    fn toggle_task_marker_reads_the_gap_in_columns() {
        let tasks = [
            "- [ ] a",
            "-    [ ] four spaces",
            "-\t[ ] a tab",
            "- \t[ ] a space and a tab",
            "10.\t[ ] a",
            "   -\t[ ] a tab to the fourth column",
            "- [\t] a tab between the brackets",
        ];
        for body in tasks {
            let item_start = body.find(['-', '1']).unwrap();
            let toggled = toggle_task_marker(body, item_start, false).unwrap();
            assert_only_state_changed(body, &toggled, state_at(body, item_start), b'x');
        }
        let refused = [
            "-[ ] no gap",
            "-     [ ] five spaces: indented code",
            "-   \t[ ] seven columns",
            "-\t\t[ ] seven columns",
        ];
        for body in refused {
            assert_eq!(
                toggle_task_marker(body, 0, false),
                Err(TaskMarkerError::NoTask { item_start: 0 }),
                "{body:?}"
            );
        }
    }

    /// Ч12.3: after `]` comes a space, a tab or the end of the line; Ч12.6:
    /// other characters between the brackets make no task.
    #[test]
    fn toggle_task_marker_refuses_what_gfm_reads_as_text() {
        for body in ["- [ ]", "- [ ]\nnext", "- [ ]\ttab", "- [ ]\r\n"] {
            let toggled = toggle_task_marker(body, 0, false).unwrap();
            assert_only_state_changed(body, &toggled, 3, b'x');
        }
        for body in [
            "- [ ]x", "- [ ]] a", "- [/] a", "- [-] a", "- [>] a", "- [] a", "- [xx] a",
            "- [ x] a", "- x a", "-",
        ] {
            assert_eq!(
                toggle_task_marker(body, 0, false),
                Err(TaskMarkerError::NoTask { item_start: 0 }),
                "{body:?}"
            );
        }
    }

    /// Ч12.6: each item of a nested list changes only its own byte, and the
    /// offsets of the other tasks stay where they were.
    #[test]
    fn toggle_task_marker_changes_only_the_item_of_a_nested_list() {
        let body = "- [ ] parent\n  - [x] child\n    1. [ ] grandchild\n- [ ] sibling\n";
        let parent = 0;
        let child = body.find("- [x]").unwrap();
        let grandchild = body.find("1. [ ]").unwrap();

        let once = toggle_task_marker(body, child, true).unwrap();
        assert_only_state_changed(body, &once, state_at(body, child), b' ');
        let twice = toggle_task_marker(&once, parent, false).unwrap();
        assert_only_state_changed(&once, &twice, state_at(body, parent), b'x');
        let thrice = toggle_task_marker(&twice, grandchild, false).unwrap();
        assert_only_state_changed(&twice, &thrice, state_at(body, grandchild), b'x');
        assert_eq!(
            thrice,
            "- [x] parent\n  - [ ] child\n    1. [x] grandchild\n- [ ] sibling\n"
        );
    }

    /// Ч12.6: in a quote and in a callout the item starts at its marker
    /// after `> `.
    #[test]
    fn toggle_task_marker_reads_tasks_in_quotes_and_callouts() {
        let body = "> - [ ] in a quote\n> > 1. [x] in a nested quote\n>- [ ] tight\n\n> [!note] Title\n> - [ ] in a callout\n";
        let items = [
            (body.find("- [ ] in a quote").unwrap(), false, b'x'),
            (body.find("1. [x]").unwrap(), true, b' '),
            (body.find("- [ ] tight").unwrap(), false, b'x'),
            (body.find("- [ ] in a callout").unwrap(), false, b'x'),
        ];
        for (item_start, checked, state) in items {
            let toggled = toggle_task_marker(body, item_start, checked).unwrap();
            assert_only_state_changed(body, &toggled, state_at(body, item_start), state);
        }
        // The quote marker itself starts no item.
        assert_eq!(
            toggle_task_marker(body, 0, false),
            Err(TaskMarkerError::NoTask { item_start: 0 })
        );
    }

    /// Ч12.6: CRLF line endings stay; the search stays inside the line.
    #[test]
    fn toggle_task_marker_keeps_crlf_line_endings() {
        let body = "- [ ] one\r\n- [x] two\r\n- [ ]\r\n";
        let items = [
            (0, false, b'x'),
            (body.find("- [x]").unwrap(), true, b' '),
            (body.rfind("- [ ]").unwrap(), false, b'x'),
        ];
        for (item_start, checked, state) in items {
            let toggled = toggle_task_marker(body, item_start, checked).unwrap();
            assert_only_state_changed(body, &toggled, state_at(body, item_start), state);
            assert_eq!(toggled.matches("\r\n").count(), 3);
        }
    }

    /// The body is never normalized: decomposed letters (NFD) before and in
    /// the task stay byte for byte, and an offset inside a character is
    /// refused.
    #[test]
    fn toggle_task_marker_keeps_decomposed_unicode_byte_for_byte() {
        let body = "Список и\u{0306}:\n- [ ] пои\u{0306}ти\n";
        let item_start = body.find("- [ ]").unwrap();
        let toggled = toggle_task_marker(body, item_start, false).unwrap();
        assert_only_state_changed(body, &toggled, state_at(body, item_start), b'x');
        assert_eq!(toggled.matches('\u{0306}').count(), 2);

        let inside_a_letter = "Список".len() - 1;
        assert_eq!(
            toggle_task_marker(body, inside_a_letter, false),
            Err(TaskMarkerError::OutsideBody {
                item_start: inside_a_letter,
                body_len: body.len(),
            })
        );
    }

    /// Ч12.3: an offset that names no task, or names one in the other state,
    /// changes nothing.
    #[test]
    fn toggle_task_marker_refuses_a_wrong_offset_or_the_other_state() {
        let body = "text - [ ] x\n- [ ] open\n- [x] done";
        let open = body.find("- [ ] open").unwrap();
        let done = body.find("- [x] done").unwrap();
        assert_eq!(
            toggle_task_marker(body, 0, false),
            Err(TaskMarkerError::NoTask { item_start: 0 })
        );
        assert_eq!(
            toggle_task_marker(body, open + 2, false),
            Err(TaskMarkerError::NoTask { item_start: open + 2 })
        );
        for past_the_end in [body.len(), body.len() + 1] {
            assert_eq!(
                toggle_task_marker(body, past_the_end, false),
                Err(TaskMarkerError::OutsideBody {
                    item_start: past_the_end,
                    body_len: body.len(),
                })
            );
        }
        assert_eq!(
            toggle_task_marker(body, open, true),
            Err(TaskMarkerError::OtherState {
                item_start: open,
                found_checked: false,
            })
        );
        assert_eq!(
            toggle_task_marker(body, done, false),
            Err(TaskMarkerError::OtherState {
                item_start: done,
                found_checked: true,
            })
        );
    }
}
