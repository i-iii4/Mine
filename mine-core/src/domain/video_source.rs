//! Validated external video identity, independent of the element's content kind.
//!
//! Browser consumers use the shared JS grammar; both implementations run the
//! same fixtures so preview classification and actual embedding cannot drift.

/// YouTube identity derived exclusively from a supported source URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YoutubeSource {
    /// The provider's eleven-character video identifier.
    pub video_id: String,
}

/// Whether `value` is a well-formed eleven-character YouTube video identifier.
#[must_use]
pub fn valid_video_id(value: &str) -> bool {
    value.len() == 11
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// Parse the same exact host/path grammar as `extension/lib/youtubeSource.js`.
#[must_use]
pub fn parse_youtube_source(value: &str) -> Option<YoutubeSource> {
    let url = url::Url::parse(value).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let id = match url.host_str()? {
        "youtu.be" | "www.youtu.be" => {
            let path = url.path().strip_prefix('/')?;
            path.strip_suffix('/').unwrap_or(path).to_owned()
        }
        "youtube.com" | "www.youtube.com" | "m.youtube.com" => {
            if url.path() == "/watch" {
                let mut values = url.query_pairs().filter(|(key, _)| key == "v");
                let first = values.next()?.1.into_owned();
                if values.next().is_some() { return None; }
                first
            } else {
                let path = url.path().strip_prefix("/shorts/").or_else(|| url.path().strip_prefix("/embed/"))?;
                path.strip_suffix('/').unwrap_or(path).to_owned()
            }
        }
        _ => return None,
    };
    valid_video_id(&id).then_some(YoutubeSource { video_id: id })
}

/// The address of a video in the one form Mine writes: the form the help of
/// Obsidian documents (SPEC_NOTE_BODY_CONTENT.md, МТ11.1).
#[must_use]
pub fn canonical_youtube_url(video_id: &str) -> String {
    format!("https://www.youtube.com/watch?v={video_id}")
}

/// The line that stands for a YouTube video in the text of a note, in its
/// canonical form: `![](https://www.youtube.com/watch?v=ID)`. Every address
/// of the grammar is read as such a line; only this one is written.
#[must_use]
pub fn youtube_video_line(video_id: &str) -> String {
    format!("![]({})", canonical_youtube_url(video_id))
}

/// The file name, without its extension, of the cover of a video embedded in
/// the text of the note `note_stem`: `<note> (poster <video id>)` (МТ11.5).
#[must_use]
pub fn video_cover_stem(note_stem: &str, video_id: &str) -> String {
    format!("{note_stem} (poster {video_id})")
}

/// The video a cover file belongs to, read from its name (МТ11.5): the
/// identifier in the last `(poster <video id>)`, which ends the name before
/// the extension. The ` (N)` a second file of the same name receives may
/// follow it. The identifier is returned as written, with its letter case.
/// `None` for a name without such an ending: that file is the cover of no
/// video.
#[must_use]
pub fn video_cover_id(file: &str) -> Option<String> {
    let name = file.rsplit('/').next().unwrap_or(file);
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    let stem = without_copy_number(stem);
    let inner = stem.strip_suffix(')')?;
    let id = &inner[inner.rfind("(poster ")? + "(poster ".len()..];
    valid_video_id(id).then(|| id.to_owned())
}

/// `stem` without the ` (N)` that tells a second file of the same name apart.
fn without_copy_number(stem: &str) -> &str {
    let Some(open) = stem.rfind(" (") else {
        return stem;
    };
    let digits = stem[open + 2..].strip_suffix(')');
    if digits.is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())) {
        &stem[..open]
    } else {
        stem
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_canonical_address_is_written() {
        assert_eq!(canonical_youtube_url("E_Mqf-Guuik"), "https://www.youtube.com/watch?v=E_Mqf-Guuik");
        assert_eq!(youtube_video_line("E_Mqf-Guuik"), "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)");
        assert_eq!(
            parse_youtube_source(&canonical_youtube_url("E_Mqf-Guuik")).map(|source| source.video_id).as_deref(),
            Some("E_Mqf-Guuik")
        );
    }

    #[test]
    fn a_cover_is_named_after_its_note_and_its_video() {
        let stem = video_cover_stem("Статья", "dQw4w9WgXcQ");
        assert_eq!(stem, "Статья (poster dQw4w9WgXcQ)");
        assert_eq!(video_cover_id(&format!("{stem}.jpg")).as_deref(), Some("dQw4w9WgXcQ"));
    }

    #[test]
    fn the_video_of_a_cover_is_read_from_the_end_of_its_name() {
        for (file, id) in [
            ("Статья (poster dQw4w9WgXcQ).jpg", Some("dQw4w9WgXcQ")),
            ("Media/Статья (poster 9KDDhAOyv9k).jpg", Some("9KDDhAOyv9k")),
            // A second file of the same name.
            ("Статья (poster dQw4w9WgXcQ) (2).jpg", Some("dQw4w9WgXcQ")),
            ("Статья (poster dQw4w9WgXcQ) (17).webp", Some("dQw4w9WgXcQ")),
            // Two videos whose identifiers differ only by letter case keep it.
            ("Статья (poster dqw4w9wgxcq) (2).jpg", Some("dqw4w9wgxcq")),
            // The last `(poster …)` decides.
            ("Note (poster AAAAAAAAAAA) (poster _-_-_-_-_-_).jpg", Some("_-_-_-_-_-_")),
            // An identifier of digits is not a copy number.
            ("Note (poster 12345678901).jpg", Some("12345678901")),
            ("(poster dQw4w9WgXcQ).jpg", Some("dQw4w9WgXcQ")),
            // No extension: the whole name is read.
            ("Статья (poster dQw4w9WgXcQ)", Some("dQw4w9WgXcQ")),
            // The person renamed the file: it is the cover of no video.
            ("Статья.jpg", None),
            ("Статья (poster).jpg", None),
            ("Статья (poster dQw4w9WgXcQ) final.jpg", None),
            ("Статья (poster too-short).jpg", None),
            ("Статья (poster dQw4w9WgXcQ!).jpg", None),
            ("Статья (poster dQw4w9WgXcQ) (2) (3).jpg", None),
            ("Статья (image 1).jpg", None),
            ("", None),
        ] {
            assert_eq!(video_cover_id(file).as_deref(), id, "{file}");
        }
    }

    #[derive(serde::Deserialize)]
    struct Fixture { url: String, id: Option<String> }

    #[test]
    fn youtube_source_uses_shared_browser_grammar() {
        let fixtures: Vec<Fixture> = serde_json::from_str(include_str!("../../../extension/lib/youtubeSource.fixtures.json")).expect("valid provider fixtures");
        for fixture in fixtures {
            assert_eq!(parse_youtube_source(&fixture.url).map(|source| source.video_id), fixture.id, "{}", fixture.url);
        }
    }
}
