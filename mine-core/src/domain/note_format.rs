// The form of a note in which its content stands in the text: the element's
// media file as an embed instead of the `file` property, a YouTube video as a
// line of the text.
//
// Contract: SPEC_NOTE_BODY_CONTENT.md, МТ1.2, МТ9.2, МТ11.6, МТ11.9;
// SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5 (where the parts of the earlier form
// stand in the open element before the note is converted).
//
// This module places the embed, tells which notes are still in the earlier
// form, and converts the text of one such note. It reads no file: which notes
// to convert, when, and whether the file a note names exists are the
// executor's to decide (МТ9.3–МТ9.5).

use thiserror::Error;

use crate::domain::element::{
    body_embeds_outside_code, derive_element_kind, derive_frontmatter_type,
    extract_first_markdown_h1, inline_media_spans_outside_code, media_frontmatter_type,
    names_same_media_file, parse_markdown_document, written_saved_at, BodyEmbed, ElementFile,
    FrontmatterType, PARTIAL_FRONTMATTER_ORIGIN,
};
use crate::domain::source_patch::{apply_element_changes, SourcePatchError};
use crate::domain::video_source::{parse_youtube_source, youtube_video_line, YoutubeSource};

/// Why a note is left in the form it has. Nothing is written in any of these
/// cases, and the note keeps reading as it did.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum NoteFormatRefusal {
    /// The note is not an element Mine saved: it has no properties, no valid
    /// `saved_at`, or it is a collection page (МТ9.4).
    #[error("the note is not an element saved by Mine")]
    NotAnElement,

    /// The fenced properties are not valid YAML properties.
    #[error("the note's properties are not valid YAML")]
    MalformedProperties,

    /// The file name cannot stand inside `![[…]]` (МТ1.5).
    #[error("the file name \"{name}\" cannot be written as an embed")]
    UnwritableName { name: String },

    /// The in-place writer cannot make the change without touching bytes it
    /// does not own, or its result reads back differently.
    #[error(transparent)]
    Patch(#[from] SourcePatchError),

    /// The converted note would read as an element of another kind.
    #[error("the converted note would read as a different {what}")]
    ReadsDifferently { what: &'static str },
}

/// What separates a note from the form new notes are written in.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PendingNoteFormat {
    /// The value of `file` that is to stand in the text as an embed (МТ1.1).
    pub file: Option<String>,
    /// The video of the note's `url` whose line the text lacks (МТ11.9).
    pub youtube_video: Option<YoutubeSource>,
}

impl PendingNoteFormat {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.file.is_none() && self.youtube_video.is_none()
    }
}

/// Whether `name` can stand inside `![[…]]` and be read back whole: `]]` ends
/// the embed, `|` starts its caption, and an embed ends with its line
/// (SPEC_OBSIDIAN_WIKILINKS.md, «Reserved characters»).
#[must_use]
pub fn embeds_as_wikilink(name: &str) -> bool {
    !name.trim().is_empty() && !name.contains("]]") && !name.contains(['|', '\n', '\r'])
}

/// The video of the element's `url` that the text does not show yet: the
/// `url` is a YouTube video, the text holds no line of this video, and the
/// element has no video of its own, neither in `file` nor embedded
/// (МТ11.6, МТ11.9). A new note and a converted one get the line by this one
/// condition.
#[must_use]
pub fn missing_youtube_line(element: &ElementFile) -> Option<YoutubeSource> {
    if element.frontmatter.frontmatter_type == FrontmatterType::Channel {
        return None;
    }
    let video = parse_youtube_source(element.frontmatter.url.as_deref()?)?;
    let is_video = |reference: &str| media_frontmatter_type(reference) == FrontmatterType::Video;
    if element.frontmatter.file.as_deref().is_some_and(is_video) {
        return None;
    }
    for span in body_embeds_outside_code(&element.body) {
        match span.embed {
            BodyEmbed::YoutubeVideo(shown) if shown == video => return None,
            BodyEmbed::Media(reference) if is_video(&reference.source) => return None,
            BodyEmbed::YoutubeVideo(_) | BodyEmbed::Media(_) => {}
        }
    }
    Some(video)
}

/// What the conversion would change in `element`; empty for a note already in
/// the current form. A collection page is never converted. A note whose
/// `file` cannot be written as an embed stays whole in the earlier form
/// (МТ1.5), so nothing is pending for it.
///
/// The index marks its conversion queue by this (МТ9.3). It judges the note
/// as read: whether the note is an element Mine saved (МТ9.4) is known to
/// the caller from how the note was parsed, and [`convert_note_format`]
/// checks it again on the text.
#[must_use]
pub fn pending_note_format(element: &ElementFile) -> PendingNoteFormat {
    if element.frontmatter.frontmatter_type == FrontmatterType::Channel {
        return PendingNoteFormat::default();
    }
    let file = element.frontmatter.file.clone();
    if file.as_deref().is_some_and(|name| !embeds_as_wikilink(name)) {
        return PendingNoteFormat::default();
    }
    PendingNoteFormat {
        file,
        youtube_video: missing_youtube_line(element),
    }
}

/// Whether the note is still in the earlier form: the conversion would
/// change it ([`pending_note_format`]).
#[must_use]
pub fn is_legacy_note_format(element: &ElementFile) -> bool {
    !pending_note_format(element).is_empty()
}

/// Where МТ1.2 puts a leading embed in `body`, in bytes: the end of the line
/// of the first-level heading the text starts with (after leading blank
/// lines), before that line's break; otherwise 0. [`body_with_leading_embed`]
/// places its embed by this offset, so the open element shows a part of the
/// earlier form where the conversion will write it (SPEC_OPEN_ELEMENT_UNIFIED.md,
/// ОЭ5).
#[must_use]
pub fn leading_embed_offset(body: &str) -> usize {
    let text = body.trim_start_matches(['\n', '\r']);
    let first_line = text.lines().next().unwrap_or_default();
    if extract_first_markdown_h1(first_line).is_none() {
        return 0;
    }
    (body.len() - text.len()) + first_line.len()
}

/// A part of the earlier form of a note that its text does not show yet
/// (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PendingPart {
    /// The line of the video of the note's `url` ([`missing_youtube_line`]).
    YoutubeLine(YoutubeSource),
    /// The value of the `file` property, which no embed of the text names.
    File(String),
}

/// Where a [`PendingPart`] stands: `offset` bytes into the note's text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingPartPlace {
    pub offset: usize,
    pub part: PendingPart,
}

/// The parts of the earlier form the text does not show yet, in the order
/// they stand: the video's line above the file, both at one offset, the one
/// [`leading_embed_offset`] gives (the order of [`in_current_form`]). Any
/// `file` that no embed outside code names counts, a name `![[…]]` cannot
/// hold included (МТ1.5): such a note is never converted, and it still shows
/// its file in its text where the conversion would put it. A collection page
/// has none.
///
/// The open element draws the parts at their place without writing the note
/// (ОЭ5, ОВ3); the list is not [`pending_note_format`], which is empty for a
/// name an embed cannot hold.
#[must_use]
pub fn pending_part_places(element: &ElementFile) -> Vec<PendingPartPlace> {
    if element.frontmatter.frontmatter_type == FrontmatterType::Channel {
        return Vec::new();
    }
    let offset = leading_embed_offset(&element.body);
    let mut places = Vec::new();
    if let Some(video) = missing_youtube_line(element) {
        places.push(PendingPartPlace { offset, part: PendingPart::YoutubeLine(video) });
    }
    if let Some(file) = element.frontmatter.file.as_deref().filter(|file| !file.trim().is_empty()) {
        let embedded = inline_media_spans_outside_code(&element.body)
            .iter()
            .any(|span| names_same_media_file(file, &span.reference.source));
        if !embedded {
            places.push(PendingPartPlace { offset, part: PendingPart::File(file.to_string()) });
        }
    }
    places
}

/// Put `embed` where an element's leading media stands in its text (МТ1.2):
/// under the first-level heading the text starts with, a blank line between
/// them; first when there is no such heading. A blank line and the rest of
/// the text follow. Blank lines before the text and around the embed are not
/// kept; a text the embed ends closes with one line break.
///
/// The same placing as a downloaded video has had since 27.09.2026
/// (`insert_video_embed`), with the line break of the note: `newline` is
/// `"\n"` or `"\r\n"`.
#[must_use]
pub fn body_with_leading_embed(body: &str, embed: &str, newline: &str) -> String {
    let offset = leading_embed_offset(body);
    if offset == 0 {
        let text = body.trim_start_matches(['\n', '\r']);
        return if text.trim().is_empty() {
            format!("{embed}{newline}")
        } else {
            format!("{embed}{newline}{newline}{text}")
        };
    }
    let first_line = body[..offset].trim_start_matches(['\n', '\r']);
    let rest = body[offset..].trim_start_matches(['\n', '\r']);
    if rest.trim().is_empty() {
        format!("{first_line}{newline}{newline}{embed}{newline}")
    } else {
        format!("{first_line}{newline}{newline}{embed}{newline}{newline}{rest}")
    }
}

/// The text with the element's media file embedded by МТ1.1 and МТ1.2:
/// `![[target]]`, without a caption. `target` is what `file` would have held.
#[must_use]
pub fn body_with_file_embed(body: &str, target: &str, newline: &str) -> String {
    body_with_leading_embed(body, &format!("![[{target}]]"), newline)
}

/// The text with the canonical line of a YouTube video placed by МТ1.2.
#[must_use]
pub fn body_with_youtube_line(body: &str, video: &YoutubeSource, newline: &str) -> String {
    body_with_leading_embed(body, &youtube_video_line(&video.video_id), newline)
}

/// `element` in the form new notes are written in (МТ1, МТ11.6): the value
/// of `file` stands in the text as an embed placed by МТ1.2 and leaves the
/// properties, and an element whose `url` is a YouTube video gets the line of
/// that video ([`missing_youtube_line`]), above the embed of `file` when both
/// are due. A text that already embeds the file loses only the property
/// (МТ1.4). An element already in this form is returned as it is, and so is
/// one whose `file` cannot be written as an embed (МТ1.5).
///
/// Every writer of a new note and the conversion of an existing one
/// ([`convert_note_format`]) place the embeds by this one function, so a
/// converted note equals the note a new capture of the same content is.
/// `newline` is the line break of the note, `"\n"` or `"\r\n"`.
#[must_use]
pub fn in_current_form(element: &ElementFile, newline: &str) -> ElementFile {
    let pending = pending_note_format(element);
    let mut current = element.clone();
    if let Some(file) = pending.file.as_deref() {
        current.frontmatter.file = None;
        let embedded = inline_media_spans_outside_code(&current.body)
            .iter()
            .any(|span| names_same_media_file(file, &span.reference.source));
        if !embedded {
            current.body = body_with_file_embed(&current.body, file, newline);
        }
    }
    if let Some(video) = pending.youtube_video.as_ref() {
        current.body = body_with_youtube_line(&current.body, video, newline);
    }
    current
}

/// The YouTube videos the text shows, each once, in the order of the text
/// (МТ11.1). A line in code is an example and shows nothing.
#[must_use]
pub fn youtube_videos_of_text(body: &str) -> Vec<YoutubeSource> {
    let mut videos: Vec<YoutubeSource> = Vec::new();
    for span in body_embeds_outside_code(body) {
        if let BodyEmbed::YoutubeVideo(video) = span.embed {
            if !videos.contains(&video) {
                videos.push(video);
            }
        }
    }
    videos
}

/// The text with every YouTube video line in the one form Mine writes
/// (МТ11.1, МТ11.6): `![](https://www.youtube.com/watch?v=ID)`. Every other
/// byte stays as written; a line in code is left alone.
#[must_use]
pub fn with_canonical_youtube_lines(body: &str) -> String {
    let mut text = body.to_string();
    for span in body_embeds_outside_code(body).into_iter().rev() {
        if let BodyEmbed::YoutubeVideo(video) = span.embed {
            text.replace_range(span.range, &youtube_video_line(&video.video_id));
        }
    }
    text
}

/// Convert the text of one note to the current form (МТ9.2, МТ11.9).
///
/// `Ok(None)`: the note is an element already in the current form, nothing
/// to write. `Ok(Some(text))`: the new text of the note. It differs from
/// `source` only by the `file` line that left the properties and by the
/// embeds that entered the text; every other byte stays where it was
/// (`source_patch::apply_element_changes`), and the result is read back before
/// it is returned.
///
/// - The value of `file` becomes an embed placed by МТ1.2. When the text
///   already embeds that file, only the property goes (МТ1.4).
/// - A note saved from a YouTube page gets the line of its video
///   ([`missing_youtube_line`]), above the embed of `file` when both are due.
///
/// Converting the result again changes nothing.
pub fn convert_note_format(slug: &str, source: &str) -> Result<Option<String>, NoteFormatRefusal> {
    let Some(saved_at) = written_saved_at(source) else {
        return Err(match crate::domain::source_patch::source_shape(source) {
            crate::domain::source_patch::SourceShape::Malformed => NoteFormatRefusal::MalformedProperties,
            _ => NoteFormatRefusal::NotAnElement,
        });
    };
    let parsed = parse_markdown_document(slug, source, saved_at)
        .map_err(|_| NoteFormatRefusal::NotAnElement)?;
    if parsed.origin != PARTIAL_FRONTMATTER_ORIGIN
        || parsed.element.frontmatter.frontmatter_type == FrontmatterType::Channel
    {
        return Err(NoteFormatRefusal::NotAnElement);
    }
    let before = parsed.element;
    if let Some(name) = before.frontmatter.file.as_deref().filter(|name| !embeds_as_wikilink(name)) {
        return Err(NoteFormatRefusal::UnwritableName { name: name.to_string() });
    }
    let pending = pending_note_format(&before);
    if pending.is_empty() {
        return Ok(None);
    }

    let newline = if source.contains("\r\n") { "\r\n" } else { "\n" };
    let after = in_current_form(&before, newline);

    let converted = apply_element_changes(source, &before, &after)?;

    // The kind an element shows must not move with the form of its note.
    if derive_element_kind(&before) != derive_element_kind(&after) {
        return Err(NoteFormatRefusal::ReadsDifferently { what: "kind" });
    }
    if derive_frontmatter_type(&before.frontmatter, &before.body)
        != derive_frontmatter_type(&after.frontmatter, &after.body)
    {
        return Err(NoteFormatRefusal::ReadsDifferently { what: "type" });
    }
    if !pending_note_format(&after).is_empty() {
        return Err(NoteFormatRefusal::ReadsDifferently { what: "form" });
    }
    Ok(Some(converted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::element::{
        derive_element_kind, derive_frontmatter_type, parse_element, primary_media, serialize_element,
        ElementKind, PrimaryMediaOrigin, IMAGE_MEDIA_EXTS, VIDEO_MEDIA_EXTS,
    };
    use crate::domain::source_patch::user_properties;
    use crate::save::{build_capture, CaptureIntent, CaptureRequest};

    fn converted(source: &str) -> String {
        convert_note_format("Note", source)
            .expect("the note converts")
            .expect("the note changes")
    }

    fn read(source: &str) -> ElementFile {
        parse_element("Note", source).expect("a Mine note")
    }

    // ── МТ1.2: where the embed stands ───────────────────────────────────

    #[test]
    fn the_embed_stands_under_the_heading_or_first() {
        let place = |body: &str| body_with_file_embed(body, "a.jpg", "\n");
        assert_eq!(place(""), "![[a.jpg]]\n");
        assert_eq!(place("\n"), "![[a.jpg]]\n");
        assert_eq!(place("# Title"), "# Title\n\n![[a.jpg]]\n");
        assert_eq!(place("# Title\n"), "# Title\n\n![[a.jpg]]\n");
        assert_eq!(place("# Title\n\nText"), "# Title\n\n![[a.jpg]]\n\nText");
        assert_eq!(place("# Title\nText\n"), "# Title\n\n![[a.jpg]]\n\nText\n");
        assert_eq!(place("\n\n# Title\n\n\n\nText"), "# Title\n\n![[a.jpg]]\n\nText");
        assert_eq!(place("Text only"), "![[a.jpg]]\n\nText only");
        assert_eq!(place("\nText only\n"), "![[a.jpg]]\n\nText only\n");
        // Only a first-level heading leads the text.
        assert_eq!(place("## Section\n\nText"), "![[a.jpg]]\n\n## Section\n\nText");
        assert_eq!(place("#tag text"), "![[a.jpg]]\n\n#tag text");
        assert_eq!(place("Text\n\n# Later heading"), "![[a.jpg]]\n\nText\n\n# Later heading");
    }

    #[test]
    fn the_embed_is_placed_with_the_line_break_of_the_note() {
        assert_eq!(
            body_with_file_embed("# Title\r\n\r\nText\r\n", "a.jpg", "\r\n"),
            "# Title\r\n\r\n![[a.jpg]]\r\n\r\nText\r\n"
        );
        assert_eq!(body_with_file_embed("", "a.jpg", "\r\n"), "![[a.jpg]]\r\n");
        assert_eq!(body_with_file_embed("Text\r\n", "a.jpg", "\r\n"), "![[a.jpg]]\r\n\r\nText\r\n");
    }

    #[test]
    fn the_placing_equals_the_one_a_downloaded_video_has() {
        // The cases of `video_embed_goes_under_the_heading_or_first`
        // (commands/elements.rs), the reference of МТ1.2.
        for (body, expected) in [
            ("# Film\n\nText", "# Film\n\n![[a.mp4]]\n\nText"),
            ("# Film", "# Film\n\n![[a.mp4]]\n"),
            ("Text only", "![[a.mp4]]\n\nText only"),
            ("", "![[a.mp4]]\n"),
            ("## Section\n\nText", "![[a.mp4]]\n\n## Section\n\nText"),
        ] {
            assert_eq!(body_with_file_embed(body, "a.mp4", "\n"), expected, "{body:?}");
        }
    }

    // ── МТ9.2: notes as they lie in the person's space ──────────────────

    #[test]
    fn a_picture_note_gets_its_embed_and_loses_the_property() {
        let source = "---\nurl: https://eng.basement.studio/tools/shader-lab\nfile: \"[[Shader Lab basement.studio.png]]\"\nsaved_at: 2026-05-14T08:27:04Z\nsource: web-clipper\nauthor: basement.studio\nMine Collections:\n  - \"[[Интерфейсы]]\"\n---\n";
        assert_eq!(
            converted(source),
            "---\nurl: https://eng.basement.studio/tools/shader-lab\nsaved_at: 2026-05-14T08:27:04Z\nsource: web-clipper\nauthor: basement.studio\nMine Collections:\n  - \"[[Интерфейсы]]\"\n---\n![[Shader Lab basement.studio.png]]\n"
        );
    }

    #[test]
    fn a_video_file_note_gets_its_embed() {
        let source = "---\nfile: \"[[mooligan · scrub by @nsjunxiu (video 1).mp4]]\"\nsaved_at: 2026-09-30T08:52:22\n---\n";
        let text = converted(source);
        assert_eq!(
            text,
            "---\nsaved_at: 2026-09-30T08:52:22\n---\n![[mooligan · scrub by @nsjunxiu (video 1).mp4]]\n"
        );
        let element = read(&text);
        assert_eq!(derive_element_kind(&element), ElementKind::Media);
        assert_eq!(element.frontmatter.frontmatter_type, FrontmatterType::Video);
        let primary = primary_media(&element).unwrap();
        assert_eq!(primary.origin, PrimaryMediaOrigin::Body);
        assert_eq!(primary.reference, "mooligan · scrub by @nsjunxiu (video 1).mp4");
    }

    #[test]
    fn a_link_with_a_heading_gets_the_picture_under_it() {
        let source = "---\nurl: https://www.anthropic.com/research/self-replicating-ai\nfile: \"[[AI models may be capable of self-replicating without access to a datacenter.jpg]]\"\nsaved_at: 2026-10-13T06:24:26\n---\n# AI models may be capable of self-replicating without access to a datacenter\n";
        assert_eq!(
            converted(source),
            "---\nurl: https://www.anthropic.com/research/self-replicating-ai\nsaved_at: 2026-10-13T06:24:26\n---\n# AI models may be capable of self-replicating without access to a datacenter\n\n![[AI models may be capable of self-replicating without access to a datacenter.jpg]]\n"
        );
    }

    #[test]
    fn a_link_of_an_earlier_release_keeps_its_title_and_thumbnail() {
        let source = "---\ntitle: Romina Malta\nurl: https://romi.link\nfile: \"[[Romina-Malta.jpg]]\"\nthumbnail: romina-malta.jpg\nsaved_at: 2026-04-11T13:44:23Z\nsource: web-clipper\nMine Collections:\n  - \"[[Интерфейсы]]\"\n---\n";
        let text = converted(source);
        assert_eq!(
            text,
            "---\ntitle: Romina Malta\nurl: https://romi.link\nthumbnail: romina-malta.jpg\nsaved_at: 2026-04-11T13:44:23Z\nsource: web-clipper\nMine Collections:\n  - \"[[Интерфейсы]]\"\n---\n![[Romina-Malta.jpg]]\n"
        );
        // The title does not move into a heading: the element stays media (МТ9.11).
        assert_eq!(derive_element_kind(&read(&text)), ElementKind::Media);
    }

    #[test]
    fn a_note_of_a_youtube_page_gets_the_line_of_its_video_under_the_heading() {
        let source = "---\nurl: https://www.youtube.com/watch?v=E_Mqf-Guuik\nthumbnail: Shadow Diver (2019) Trailer Falling.jpg\nsaved_at: 2026-11-21T17:15:58\nauthor: \"@studiotumble5557\"\n---\n# Shadow Diver (2019) Trailer: Falling\n\n**0:04** · [Música] …\n";
        assert_eq!(
            converted(source),
            "---\nurl: https://www.youtube.com/watch?v=E_Mqf-Guuik\nthumbnail: Shadow Diver (2019) Trailer Falling.jpg\nsaved_at: 2026-11-21T17:15:58\nauthor: \"@studiotumble5557\"\n---\n# Shadow Diver (2019) Trailer: Falling\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n\n**0:04** · [Música] …\n"
        );
    }

    #[test]
    fn notes_already_in_the_current_form_are_left_alone() {
        for source in [
            // A post of several pictures.
            "---\nurl: https://x.com/poellll/status/2055006271602884646\nsaved_at: 2026-05-14T21:14:20Z\nsource: web-clipper\nauthor: \"@poellll\"\nMine Collections:\n  - \"[[Периферия]]\"\n---\n![[@poellll (image 1).jpg]]\n\n![[@poellll (image 2).jpg]]\n",
            // Text without media.
            "---\nsaved_at: 2026-05-14T21:14:20Z\n---\n# Note\n\nText\n",
            // A YouTube page whose video was downloaded.
            "---\nurl: https://youtu.be/E_Mqf-Guuik\nthumbnail: Film.jpg\nsaved_at: 2026-05-14T21:14:20Z\n---\n# Film\n\n![[Film (video 1).mp4]]\n\nTranscript\n",
            // An article that embeds videos of its own choosing.
            "---\nurl: https://example.com/post\nsaved_at: 2026-05-14T21:14:20Z\n---\n# Post\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\nText\n",
        ] {
            assert_eq!(convert_note_format("Note", source), Ok(None), "{source}");
            assert!(!is_legacy_note_format(&read(source)));
        }
    }

    // ── МТ9.2: every other byte stays ───────────────────────────────────

    #[test]
    fn the_persons_properties_comments_and_key_order_stay() {
        let source = "---\naliases:\n  - Foo\n# a comment of the person\nrating: 5\nfile: \"[[photo.jpg]]\" # the picture\n\ntags: [personal, art]\nsaved_at: 2026-01-01\ncssclasses:\n  - wide\n---\n";
        let text = converted(source);
        assert_eq!(
            text,
            "---\naliases:\n  - Foo\n# a comment of the person\nrating: 5\n# the picture\n\ntags: [personal, art]\nsaved_at: 2026-01-01\ncssclasses:\n  - wide\n---\n![[photo.jpg]]\n"
        );
        assert_eq!(user_properties(&text), user_properties(source));
    }

    #[test]
    fn windows_line_breaks_stay() {
        let source = "---\r\nfile: \"[[photo.jpg]]\"\r\nrating: 5\r\nsaved_at: 2026-01-01\r\n---\r\n# Title\r\n\r\nText\r\n";
        assert_eq!(
            converted(source),
            "---\r\nrating: 5\r\nsaved_at: 2026-01-01\r\n---\r\n# Title\r\n\r\n![[photo.jpg]]\r\n\r\nText\r\n"
        );
        let bare = "---\r\nfile: \"[[photo.jpg]]\"\r\nsaved_at: 2026-01-01\r\n---\r\n";
        assert_eq!(converted(bare), "---\r\nsaved_at: 2026-01-01\r\n---\r\n![[photo.jpg]]\r\n");
    }

    #[test]
    fn a_file_the_text_already_embeds_loses_only_the_property() {
        for body in ["![[photo.jpg]]\n", "Text\n\n![[Media/photo.jpg|caption]]\n\nMore\n", "![](Media/photo.jpg)\n"] {
            let source = format!("---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n{body}");
            assert_eq!(converted(&source), format!("---\nsaved_at: 2026-01-01\n---\n{body}"));
        }
        // An example in code embeds nothing.
        let source = "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n`![[photo.jpg]]`\n";
        assert_eq!(
            converted(source),
            "---\nsaved_at: 2026-01-01\n---\n![[photo.jpg]]\n\n`![[photo.jpg]]`\n"
        );
    }

    #[test]
    fn a_file_beside_text_of_its_own_and_other_media_stands_first() {
        let source = "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\nA thought.\n\n![[other.png]]\n";
        assert_eq!(
            converted(source),
            "---\nsaved_at: 2026-01-01\n---\n![[photo.jpg]]\n\nA thought.\n\n![[other.png]]\n"
        );
    }

    #[test]
    fn the_file_written_without_a_wikilink_and_in_a_folder_is_embedded_as_named() {
        let source = "---\nfile: My%20photo.jpg\nsaved_at: 2026-01-01\n---\n";
        assert_eq!(converted(source), "---\nsaved_at: 2026-01-01\n---\n![[My photo.jpg]]\n");
        let source = "---\nfile: \"[[Media/clip.gif]]\"\nsaved_at: 2026-01-01\n---\n";
        assert_eq!(converted(source), "---\nsaved_at: 2026-01-01\n---\n![[Media/clip.gif]]\n");
    }

    #[test]
    fn converting_again_changes_nothing() {
        for source in [
            "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n",
            "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n# Title\n\nText\n",
            "---\nurl: https://www.youtube.com/watch?v=E_Mqf-Guuik\nsaved_at: 2026-01-01\n---\n# Film\n\nTranscript\n",
            "---\nurl: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\nsaved_at: 2026-01-01\n---\n",
        ] {
            let once = converted(source);
            assert_eq!(convert_note_format("Note", &once), Ok(None), "{source}");
            assert!(!is_legacy_note_format(&read(&once)), "{source}");
            assert!(is_legacy_note_format(&read(source)), "{source}");
        }
    }

    // ── МТ9.2, step 4: refusals ─────────────────────────────────────────

    #[test]
    fn a_name_an_embed_cannot_hold_keeps_the_note_as_it_is() {
        // `|` never reaches the name: `file` is read up to it, as a caption.
        assert!(!embeds_as_wikilink("a|b.jpg"));
        for name in ["a]]b.jpg", "Media/a]]b.jpg"] {
            let source = format!("---\nfile: {name}\nurl: https://www.youtube.com/watch?v=E_Mqf-Guuik\nsaved_at: 2026-01-01\n---\n");
            assert_eq!(
                convert_note_format("Note", &source),
                Err(NoteFormatRefusal::UnwritableName { name: name.to_string() })
            );
            // Such a note is not queued: it stays whole in the earlier form (МТ1.5).
            let element = read(&source);
            assert!(!is_legacy_note_format(&element));
            assert_eq!(primary_media(&element).unwrap().origin, PrimaryMediaOrigin::Property);
        }
    }

    #[test]
    fn properties_that_are_not_yaml_are_refused() {
        for source in [
            "---\nfile: [unclosed\nsaved_at: 2026-01-01\n---\n",
            "---\njust a sentence between two rules\n---\n",
        ] {
            assert_eq!(
                convert_note_format("Note", source),
                Err(NoteFormatRefusal::MalformedProperties),
                "{source}"
            );
        }
    }

    #[test]
    fn a_note_mine_did_not_save_is_refused() {
        for source in [
            // The person's own `file` property, no `saved_at`.
            "---\nfile: \"[[report.pdf]]\"\n---\nText\n",
            "---\nfile: \"[[photo.jpg]]\"\nsaved_at: yesterday\n---\n",
            // No properties at all.
            "# A plain note\n\n![[photo.jpg]]\n",
            "",
            // A collection page.
            "---\ntype: channel\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n",
        ] {
            assert_eq!(
                convert_note_format("Note", source),
                Err(NoteFormatRefusal::NotAnElement),
                "{source}"
            );
        }
    }

    #[test]
    fn a_layout_the_writer_cannot_change_in_place_is_refused() {
        // A flow mapping that holds a comment: `source_patch` refuses it.
        let source = "---\n{file: \"[[photo.jpg]]\", # the picture\n saved_at: 2026-01-01}\n---\n";
        assert!(matches!(
            convert_note_format("Note", source),
            Err(NoteFormatRefusal::Patch(_))
        ));
    }

    #[test]
    fn a_note_that_ends_at_its_closing_fence_is_refused_not_broken() {
        // No line break after the closing `---`: the in-place writer would
        // put the embed on the fence line, and its read-back refuses that.
        let source = "---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---";
        assert_eq!(
            convert_note_format("Note", source),
            Err(NoteFormatRefusal::Patch(SourcePatchError::RoundTrip { field: "body" }))
        );
    }

    // ── МТ9.2: the result is the note a new capture is ──────────────────

    fn capture(mode: &str, intent: CaptureIntent, body: &str, file: Option<&str>) -> CaptureRequest {
        CaptureRequest {
            slug: "Elements/Note".to_string(),
            frontmatter_type: mode.to_string(),
            intent,
            title: Some("Title of the page".to_string()),
            description: Some("About".to_string()),
            url: Some("https://example.com/page".to_string()),
            body: body.to_string(),
            file: file.map(str::to_string),
            thumbnail: None,
            video_covers: Vec::new(),
            tags: vec!["Design".to_string()],
            saved_at: "2026-11-30T10:00:00Z".to_string(),
            width: Some(1200),
            height: Some(800),
            author: Some("Author".to_string()),
            selection: false,
        }
    }

    #[test]
    fn a_converted_capture_equals_the_same_capture_built_now() {
        let youtube = "https://www.youtube.com/watch?v=E_Mqf-Guuik";
        for (mode, intent, url, body, file) in [
            ("image", CaptureIntent::WebClip, None, "", Some("photo.jpg")),
            ("file", CaptureIntent::WebClip, None, "", Some("paper.pdf")),
            ("video", CaptureIntent::WebClip, None, "", Some("clip.mp4")),
            ("link", CaptureIntent::WebClip, None, "", Some("page.jpg")),
            ("link", CaptureIntent::WebClip, None, "A description the person kept.", Some("page.jpg")),
            ("article", CaptureIntent::WebClip, None, "First paragraph.\n\nSecond paragraph.", Some("lead.png")),
            ("image", CaptureIntent::Desktop, None, "", Some("Media/dropped.gif")),
            ("image", CaptureIntent::Manual, None, "", Some("photo.jpg")),
            ("article", CaptureIntent::Manual, None, "A note of the person.", Some("photo.jpg")),
            // A YouTube page: the line of its video, with and without a file.
            ("video", CaptureIntent::WebClip, Some(youtube), "**0:04** · Transcript", None),
            ("video", CaptureIntent::WebClip, Some(youtube), "", None),
            ("link", CaptureIntent::Manual, Some(youtube), "", None),
            ("link", CaptureIntent::Desktop, Some(youtube), "", Some("still.jpg")),
        ] {
            let mut request = capture(mode, intent, body, file);
            if let Some(url) = url {
                request.url = Some(url.to_string());
            }
            // The note as it was written before 01.12.2026: the file in the
            // property, no line of the video.
            let earlier = crate::save::capture_with_file_property(&request).unwrap();
            assert_eq!(earlier.frontmatter.file.as_deref(), file, "{mode}: the earlier capture names its file");
            assert!(is_legacy_note_format(&earlier), "{mode} {intent:?} {body:?}");

            let current = build_capture(&request).unwrap();
            assert!(current.frontmatter.file.is_none(), "{mode} {intent:?} {body:?}");
            assert!(!is_legacy_note_format(&current), "{mode} {intent:?} {body:?}");

            let converted = convert_note_format("Elements/Note", &serialize_element(&earlier))
                .unwrap()
                .unwrap();
            assert_eq!(converted, serialize_element(&current), "{mode} {intent:?} {body:?}");
        }
    }

    // ── МТ1, МТ11.6: the one rule every writer of a new note applies ───

    #[test]
    fn a_new_note_is_brought_to_the_current_form_once() {
        let earlier = read("---\nurl: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\nsaved_at: 2026-01-01\n---\n# Film\n");
        let current = in_current_form(&earlier, "\n");
        assert_eq!(current.frontmatter.file, None);
        assert_eq!(
            current.body,
            "# Film\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n\n![[Film.jpg]]\n"
        );
        // Every other property stays.
        assert_eq!(current.frontmatter.url, earlier.frontmatter.url);
        assert_eq!(current.frontmatter.saved_at, earlier.frontmatter.saved_at);
        assert_eq!(in_current_form(&current, "\n"), current);
    }

    #[test]
    fn a_new_note_whose_file_no_embed_can_hold_keeps_the_property() {
        let earlier = read("---\nfile: a]]b.jpg\nsaved_at: 2026-01-01\n---\n");
        assert_eq!(in_current_form(&earlier, "\n"), earlier);
    }

    #[test]
    fn a_new_note_that_embeds_its_file_already_loses_only_the_property() {
        let earlier = read("---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\nText\n\n![[photo.jpg]]\n");
        let current = in_current_form(&earlier, "\n");
        assert_eq!(current.frontmatter.file, None);
        assert_eq!(current.body, earlier.body);
    }

    // ── МТ11.1, МТ11.6: the videos of a text and their one written form ─

    #[test]
    fn the_videos_of_a_text_are_listed_once_in_its_order() {
        let body = "![](https://youtu.be/dQw4w9WgXcQ)\n\nText ![a](https://www.youtube.com/embed/9KDDhAOyv9k) more\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10)\n\n`![](https://youtu.be/E_Mqf-Guuik)`\n\n[link](https://youtu.be/E_Mqf-Guuik)\n\n![[Film.mp4]]\n";
        let ids: Vec<String> = youtube_videos_of_text(body).into_iter().map(|video| video.video_id).collect();
        assert_eq!(ids, ["dQw4w9WgXcQ", "9KDDhAOyv9k"]);
        assert!(youtube_videos_of_text("Text\n\n![](https://example.com/a.jpg)\n").is_empty());
    }

    #[test]
    fn every_video_line_is_written_in_the_one_form() {
        let body = "# Post\n\n![](https://youtu.be/dQw4w9WgXcQ?t=10)\n\nТекст ![клип](https://www.youtube.com/embed/9KDDhAOyv9k) дальше\n\n![](https://www.youtube.com/shorts/E_Mqf-Guuik/)\n\n```\n![](https://youtu.be/dQw4w9WgXcQ)\n```\n\n[link](https://youtu.be/dQw4w9WgXcQ) ![p](https://example.com/a.jpg)\n";
        let written = with_canonical_youtube_lines(body);
        assert_eq!(
            written,
            "# Post\n\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n\nТекст ![](https://www.youtube.com/watch?v=9KDDhAOyv9k) дальше\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n\n```\n![](https://youtu.be/dQw4w9WgXcQ)\n```\n\n[link](https://youtu.be/dQw4w9WgXcQ) ![p](https://example.com/a.jpg)\n"
        );
        // Written once, it stays.
        assert_eq!(with_canonical_youtube_lines(&written), written);
        let plain = "Text without a video.\n\n![[photo.jpg]]\n";
        assert_eq!(with_canonical_youtube_lines(plain), plain);
    }

    // ── МТ-Т1: the kind does not depend on the form ─────────────────────

    #[test]
    fn a_note_reads_as_the_same_kind_in_both_forms() {
        let extensions = IMAGE_MEDIA_EXTS.iter().chain(VIDEO_MEDIA_EXTS).chain(&["pdf"]);
        for extension in extensions {
            for body in ["", "# Title\n", "# Title\n\nText\n", "![[other.png]]\n"] {
                let earlier = format!("---\nurl: https://example.com\nfile: \"[[media.{extension}]]\"\nsaved_at: 2026-01-01\n---\n{body}");
                let current = converted(&earlier);
                let (earlier, current) = (read(&earlier), read(&current));
                assert!(current.frontmatter.file.is_none());
                assert_eq!(derive_element_kind(&earlier), derive_element_kind(&current), "{extension} {body:?}");
                assert_eq!(
                    derive_frontmatter_type(&earlier.frontmatter, &earlier.body),
                    derive_frontmatter_type(&current.frontmatter, &current.body),
                    "{extension} {body:?}"
                );
                if body.is_empty() {
                    assert_eq!(derive_element_kind(&current), ElementKind::Media);
                    assert_eq!(
                        derive_frontmatter_type(&current.frontmatter, &current.body),
                        media_frontmatter_type(&format!("media.{extension}"))
                    );
                    let (before, after) = (primary_media(&earlier).unwrap(), primary_media(&current).unwrap());
                    assert_eq!(before.reference, after.reference);
                    assert_eq!(before.origin, PrimaryMediaOrigin::Property);
                    assert_eq!(after.origin, PrimaryMediaOrigin::Body);
                }
            }
        }
    }

    // ── МТ11.6, МТ11.9: the line of a YouTube page ──────────────────────

    fn youtube_note(url: &str, extra: &str, body: &str) -> ElementFile {
        read(&format!("---\nurl: {url}\n{extra}saved_at: 2026-01-01\n---\n{body}"))
    }

    #[test]
    fn the_line_is_due_once_and_only_without_a_video_of_the_note() {
        let url = "https://www.youtube.com/watch?v=E_Mqf-Guuik";
        let due = |extra: &str, body: &str| missing_youtube_line(&youtube_note(url, extra, body)).map(|video| video.video_id);
        assert_eq!(due("", "").as_deref(), Some("E_Mqf-Guuik"));
        assert_eq!(due("", "# Film\n\nTranscript\n").as_deref(), Some("E_Mqf-Guuik"));
        assert_eq!(due("thumbnail: Film.jpg\n", "![[still.jpg]]\n").as_deref(), Some("E_Mqf-Guuik"));
        // The line of this video stands already, in any address of the grammar.
        assert_eq!(due("", "# Film\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n"), None);
        assert_eq!(due("", "![](https://youtu.be/E_Mqf-Guuik)\n"), None);
        assert_eq!(due("", "![cover](https://www.youtube.com/embed/E_Mqf-Guuik)\n"), None);
        // The line of another video does not stand for this one.
        assert_eq!(due("", "![](https://youtu.be/dQw4w9WgXcQ)\n").as_deref(), Some("E_Mqf-Guuik"));
        // A link and a bare address are links, not the video.
        assert_eq!(due("", "[Film](https://youtu.be/E_Mqf-Guuik)\n").as_deref(), Some("E_Mqf-Guuik"));
        assert_eq!(due("", "https://youtu.be/E_Mqf-Guuik\n").as_deref(), Some("E_Mqf-Guuik"));
        // The note has its own video: downloaded into the text, or in `file`.
        assert_eq!(due("", "# Film\n\n![[Film (video 1).mp4]]\n"), None);
        assert_eq!(due("", "![](Media/Film.webm)\n"), None);
        assert_eq!(due("file: \"[[Film.mov]]\"\n", ""), None);
        // A picture in `file` is not a video.
        assert_eq!(due("file: \"[[Film.jpg]]\"\n", "").as_deref(), Some("E_Mqf-Guuik"));
        // The `url` is no video on YouTube.
        assert_eq!(missing_youtube_line(&youtube_note("https://www.youtube.com/@channel", "", "")), None);
        assert_eq!(missing_youtube_line(&youtube_note("https://vimeo.com/1", "", "")), None);
        assert_eq!(missing_youtube_line(&read("---\nsaved_at: 2026-01-01\n---\n")), None);
    }

    #[test]
    fn the_line_is_placed_canonical_under_the_heading_and_not_twice() {
        let mut element = youtube_note("https://youtu.be/E_Mqf-Guuik?t=10", "", "# Film\n\nTranscript\n");
        let video = missing_youtube_line(&element).unwrap();
        element.body = body_with_youtube_line(&element.body, &video, "\n");
        assert_eq!(
            element.body,
            "# Film\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n\nTranscript\n"
        );
        assert_eq!(missing_youtube_line(&element), None);

        let mut bare = youtube_note("https://www.youtube.com/shorts/E_Mqf-Guuik", "", "");
        let video = missing_youtube_line(&bare).unwrap();
        bare.body = body_with_youtube_line(&bare.body, &video, "\n");
        assert_eq!(bare.body, "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n");
        assert_eq!(missing_youtube_line(&bare), None);
    }

    #[test]
    fn a_youtube_note_keeps_its_properties_and_its_kind() {
        let source = "---\nurl: https://youtu.be/E_Mqf-Guuik\nthumbnail: Film.jpg\nrating: 5\nsaved_at: 2026-01-01\n---\n";
        let text = converted(source);
        assert_eq!(
            text,
            "---\nurl: https://youtu.be/E_Mqf-Guuik\nthumbnail: Film.jpg\nrating: 5\nsaved_at: 2026-01-01\n---\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n"
        );
        assert_eq!(derive_element_kind(&read(source)), ElementKind::Link);
        assert_eq!(derive_element_kind(&read(&text)), ElementKind::Link);
    }

    #[test]
    fn a_picture_in_file_and_the_line_are_both_placed_the_video_first() {
        let source = "---\nurl: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\nsaved_at: 2026-01-01\n---\n# Film\n";
        let text = converted(source);
        assert_eq!(
            text,
            "---\nurl: https://youtu.be/E_Mqf-Guuik\nsaved_at: 2026-01-01\n---\n# Film\n\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n\n![[Film.jpg]]\n"
        );
    }

    #[test]
    fn an_article_with_videos_in_its_text_is_not_touched() {
        let source = "---\nurl: https://example.com/post\nsaved_at: 2026-01-01\n---\n# Post\n\n![](https://youtu.be/dQw4w9WgXcQ)\n\nText\n\n![](https://www.youtube.com/embed/9KDDhAOyv9k)\n";
        assert_eq!(convert_note_format("Note", source), Ok(None));
    }

    // ── ОЭ5: where the parts of the earlier form stand ──────────────────

    /// The embed text of a pending part as the conversion writes it.
    fn written(part: &PendingPart) -> String {
        match part {
            PendingPart::YoutubeLine(video) => youtube_video_line(&video.video_id),
            PendingPart::File(name) => format!("![[{name}]]"),
        }
    }

    /// The parts put at their offset in the text as it is, each its own
    /// paragraph, and the blank lines around them tidied by МТ1.2: blank lines
    /// before the text and around the parts are not kept, one blank line
    /// parts them from the text, and a text the parts end closes with one
    /// line break. The text's other bytes are not touched.
    fn placed_and_tidied(body: &str, places: &[PendingPartPlace], newline: &str) -> String {
        let offset = places[0].offset;
        assert!(places.iter().all(|place| place.offset == offset), "the parts stand at one offset");
        let parts: Vec<String> = places.iter().map(|place| written(&place.part)).collect();
        let parts = parts.join(&format!("{newline}{newline}"));
        let before = body[..offset].trim_start_matches(['\n', '\r']);
        let after = body[offset..].trim_start_matches(['\n', '\r']);
        let mut text = String::new();
        if !before.is_empty() {
            text.push_str(before);
            text.push_str(newline);
            text.push_str(newline);
        }
        text.push_str(&parts);
        text.push_str(newline);
        if !after.trim().is_empty() {
            text.push_str(newline);
            text.push_str(after);
        }
        text
    }

    #[test]
    fn the_leading_embed_offset_is_the_end_of_the_leading_heading_line_or_zero() {
        assert_eq!(leading_embed_offset(""), 0);
        assert_eq!(leading_embed_offset("Text only"), 0);
        assert_eq!(leading_embed_offset("## Section\n\nText"), 0);
        assert_eq!(leading_embed_offset("#tag text"), 0);
        assert_eq!(leading_embed_offset("Text\n\n# Later heading"), 0);
        assert_eq!(leading_embed_offset("# Title"), "# Title".len());
        assert_eq!(leading_embed_offset("# Title\n\nText"), "# Title".len());
        assert_eq!(leading_embed_offset("\n\n# Title\n\nText"), "\n\n# Title".len());
        assert_eq!(leading_embed_offset("# Title\r\n\r\nText"), "# Title".len());
        assert_eq!(leading_embed_offset("# Заголовок\nТекст"), "# Заголовок".len());
    }

    #[test]
    fn a_part_placed_at_its_offset_reads_as_the_converted_text() {
        let cases: &[(&str, &str)] = &[
            ("file: \"[[a.jpg]]\"\n", ""),
            ("file: \"[[a.jpg]]\"\n", "\n"),
            ("file: \"[[a.jpg]]\"\n", "# Title"),
            ("file: \"[[a.jpg]]\"\n", "# Title\n"),
            ("file: \"[[a.jpg]]\"\n", "# Title\n\nText"),
            ("file: \"[[a.jpg]]\"\n", "# Title\nText\n"),
            ("file: \"[[a.jpg]]\"\n", "\n\n# Title\n\nText"),
            ("file: \"[[a.jpg]]\"\n", "Text only"),
            ("file: \"[[a.jpg]]\"\n", "\nText only\n"),
            ("file: \"[[a.jpg]]\"\n", "## Section\n\nText"),
            ("url: https://youtu.be/E_Mqf-Guuik\n", "# Film\n\nTranscript\n"),
            ("url: https://youtu.be/E_Mqf-Guuik\n", ""),
            ("url: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\n", "# Film\n"),
            ("url: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\n", "Notes on the film\n"),
        ];
        for (properties, body) in cases {
            let element = read(&format!("---\n{properties}saved_at: 2026-01-01\n---\n{body}"));
            let places = pending_part_places(&element);
            assert!(!places.is_empty(), "{properties:?} {body:?}");
            assert_eq!(
                placed_and_tidied(&element.body, &places, "\n"),
                in_current_form(&element, "\n").body,
                "{properties:?} {body:?}"
            );
        }
    }

    #[test]
    fn a_part_placed_at_its_offset_keeps_windows_line_breaks() {
        let mut element = read("---\nfile: \"[[a.jpg]]\"\nsaved_at: 2026-01-01\n---\n");
        element.body = "# Title\r\n\r\nText\r\n".to_string();
        let places = pending_part_places(&element);
        assert_eq!(places[0].offset, "# Title".len());
        assert_eq!(
            placed_and_tidied(&element.body, &places, "\r\n"),
            in_current_form(&element, "\r\n").body
        );
    }

    #[test]
    fn the_video_line_stands_above_the_file_at_one_offset() {
        let element = read("---\nurl: https://youtu.be/E_Mqf-Guuik\nfile: \"[[Film.jpg]]\"\nsaved_at: 2026-01-01\n---\n# Film\n\nText\n");
        assert_eq!(
            pending_part_places(&element),
            [
                PendingPartPlace {
                    offset: "# Film".len(),
                    part: PendingPart::YoutubeLine(YoutubeSource { video_id: "E_Mqf-Guuik".to_string() }),
                },
                PendingPartPlace { offset: "# Film".len(), part: PendingPart::File("Film.jpg".to_string()) },
            ]
        );
    }

    #[test]
    fn a_file_name_no_embed_can_hold_still_gets_a_place() {
        let element = read("---\nfile: a]]b.jpg\nsaved_at: 2026-01-01\n---\n# Title\n");
        assert!(pending_note_format(&element).is_empty());
        assert_eq!(
            pending_part_places(&element),
            [PendingPartPlace { offset: "# Title".len(), part: PendingPart::File("a]]b.jpg".to_string()) }]
        );
    }

    #[test]
    fn a_file_the_text_embeds_and_a_note_in_the_current_form_have_no_part() {
        let embedded = read("---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\nText\n\n![[photo.jpg]]\n");
        assert_eq!(pending_part_places(&embedded), []);
        let in_folder = read("---\nfile: \"[[Media/photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n![[photo.jpg]]\n");
        assert_eq!(pending_part_places(&in_folder), []);
        let current = read("---\nsaved_at: 2026-01-01\n---\n![[photo.jpg]]\n");
        assert_eq!(pending_part_places(&current), []);
        let lined = read("---\nurl: https://youtu.be/E_Mqf-Guuik\nsaved_at: 2026-01-01\n---\n![](https://www.youtube.com/watch?v=E_Mqf-Guuik)\n");
        assert_eq!(pending_part_places(&lined), []);
        // An embed inside code is an example: it names nothing.
        let coded = read("---\nfile: \"[[photo.jpg]]\"\nsaved_at: 2026-01-01\n---\n```\n![[photo.jpg]]\n```\n");
        assert_eq!(pending_part_places(&coded), [PendingPartPlace { offset: 0, part: PendingPart::File("photo.jpg".to_string()) }]);
    }

    #[test]
    fn a_collection_page_has_no_part() {
        let page = read("---\ntype: channel\nurl: https://youtu.be/E_Mqf-Guuik\nfile: \"[[cover.jpg]]\"\nsaved_at: 2026-01-01\n---\n# Page\n");
        assert_eq!(page.frontmatter.frontmatter_type, FrontmatterType::Channel);
        assert_eq!(pending_part_places(&page), []);
    }
}
