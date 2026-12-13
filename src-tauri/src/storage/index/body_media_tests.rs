//! The index reads an element's media file from the text of its note
//! (SPEC_NOTE_BODY_CONTENT.md, МТ2.2–МТ2.4, МТ8, МТ11.4, МТ11.5): tests
//! МТ-Т5 and МТ-Т14, and the move of an index to schema 13 and media version
//! 10 without a preview made again or a note read.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::*;
use crate::storage::{derived_preview, reconcile, thumbnails};

const YOUTUBE_LINE: &str = "![](https://www.youtube.com/watch?v=E_Mqf-Guuik)";
const YOUTUBE_URL: &str = "url: https://www.youtube.com/watch?v=E_Mqf-Guuik\n";

/// A space with its own derived store and an index on disk.
struct Space {
    _dir: tempfile::TempDir,
    vault: VaultLayout,
    conn: Connection,
}

impl Space {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        std::fs::create_dir_all(root.join("Media")).unwrap();
        let vault = VaultLayout::with_derived_root(root, dir.path().join("derived"));
        std::fs::create_dir_all(vault.thumbs_dir()).unwrap();
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        Self { _dir: dir, vault, conn }
    }

    /// A note exactly as these bytes, with `saved_at` after its properties.
    fn note(&self, name: &str, properties: &str, body: &str) -> &Self {
        std::fs::write(
            self.vault.root().join(format!("{name}.md")),
            format!("---\n{properties}saved_at: 2026-11-30T10:00:00\n---\n{body}"),
        )
        .unwrap();
        self
    }

    fn picture(&self, path: &str, width: u32, height: u32) -> &Self {
        image::RgbImage::from_pixel(width, height, image::Rgb([120, 180, 200]))
            .save_with_format(self.vault.root().join(path), image::ImageFormat::Jpeg)
            .unwrap();
        self
    }

    fn file(&self, path: &str, bytes: &[u8]) -> &Self {
        std::fs::write(self.vault.root().join(path), bytes).unwrap();
        self
    }

    fn index(&self) -> reconcile::ReconcileReport {
        reconcile::reconcile_vault(&self.conn, &self.vault).unwrap()
    }

    fn text(&self, slug: &str, column: &str) -> Option<String> {
        self.conn
            .query_row(&format!("SELECT {column} FROM elements WHERE slug = ?1"), [slug], |row| row.get(0))
            .unwrap()
    }

    fn number(&self, slug: &str, column: &str) -> Option<i64> {
        self.conn
            .query_row(&format!("SELECT {column} FROM elements WHERE slug = ?1"), [slug], |row| row.get(0))
            .unwrap()
    }

    fn reading(&self, slug: &str) -> Reading {
        Reading {
            element_kind: self.text(slug, "element_kind"),
            frontmatter_type: self.text(slug, "frontmatter_type"),
            media_file: self.text(slug, "media_file"),
            preview_manifest: self.text(slug, "preview_manifest"),
            feed_playback: self.text(slug, "feed_playback"),
            width: self.number(slug, "width"),
            height: self.number(slug, "height"),
        }
    }
}

/// What МТ-Т5 compares between the two forms of a note.
#[derive(Debug, Clone, PartialEq)]
struct Reading {
    element_kind: Option<String>,
    frontmatter_type: Option<String>,
    media_file: Option<String>,
    preview_manifest: Option<String>,
    feed_playback: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
}

/// Index one note named `Note` in a space of its own, with a thumbnail on
/// disk so a video gets its playback descriptor.
fn read_note(properties: &str, body: &str, media: impl Fn(&Space)) -> (Space, Reading) {
    let space = Space::new();
    media(&space);
    space.note("Note", properties, body).index();
    let thumb = space.vault.thumb_path("Note");
    image::RgbImage::from_pixel(8, 8, image::Rgb([1, 2, 3]))
        .save_with_format(&thumb, image::ImageFormat::Jpeg)
        .unwrap();
    sync_thumb_metadata(&space.conn, "Note", &thumb, Some(space.vault.root())).unwrap();
    backfill_missing_feed_playback(&space.conn, &space.vault).unwrap();
    let reading = space.reading("Note");
    (space, reading)
}

// ── МТ-Т5: one reading for both forms of a note ─────────────────────────────

#[test]
fn a_media_note_reads_the_same_in_both_forms() {
    type Media = fn(&Space);
    let picture: Media = |space| {
        space.picture("Media/photo.jpg", 60, 40);
    };
    let video: Media = |space| {
        space.file("Media/clip.mp4", b"not a real mp4");
    };
    let document: Media = |space| {
        space.file("Media/paper.pdf", b"%PDF-1.4");
    };
    let with_cover: Media = |space| {
        space.picture("Media/page.jpg", 60, 40).picture("Media/cover.jpg", 30, 30);
    };
    let cases: [(&str, &str, &str, &str, Media, &str, &str); 7] = [
        // A picture.
        ("", "file: \"[[photo.jpg]]\"\n", "", "![[photo.jpg]]\n", picture, "Media/photo.jpg", "image"),
        // A picture with its size in the properties.
        ("width: 600\nheight: 400\n", "file: \"[[photo.jpg]]\"\n", "", "![[photo.jpg]]\n", picture, "Media/photo.jpg", "image"),
        // A video.
        ("", "file: \"[[clip.mp4]]\"\n", "", "![[clip.mp4]]\n", video, "Media/clip.mp4", "video"),
        // A file that is neither.
        ("", "file: \"[[paper.pdf]]\"\n", "", "![[paper.pdf]]\n", document, "Media/paper.pdf", "file"),
        // A link of the earlier releases: the title in a property, the
        // picture of the page in `file`, a second picture in `thumbnail`.
        (
            "title: Romina Malta\nurl: https://romi.link\nthumbnail: cover.jpg\n",
            "file: \"[[page.jpg]]\"\n",
            "",
            "![[page.jpg]]\n",
            with_cover,
            "Media/page.jpg",
            "image",
        ),
        // A post without text and with one picture, and with one video.
        ("url: https://x.com/poellll/status/2055006271602884646\n", "file: \"[[photo.jpg]]\"\n", "", "![[photo.jpg]]\n", picture, "Media/photo.jpg", "image"),
        ("url: https://x.com/poellll/status/2055006271602884646\n", "file: \"[[clip.mp4]]\"\n", "", "![[clip.mp4]]\n", video, "Media/clip.mp4", "video"),
    ];
    for (shared, file_property, earlier_body, current_body, media, media_file, frontmatter_type) in cases {
        let (earlier_space, earlier) = read_note(&format!("{shared}{file_property}"), earlier_body, media);
        let (current_space, current) = read_note(shared, current_body, media);

        assert_eq!(earlier, current, "{shared}{file_property}");
        assert_eq!(current.element_kind.as_deref(), Some("media"), "{shared}");
        assert_eq!(current.frontmatter_type.as_deref(), Some(frontmatter_type), "{shared}");
        assert_eq!(current.media_file.as_deref(), Some(media_file), "{shared}");
        assert_eq!(earlier_space.text("Note", "media_file_origin").as_deref(), Some("property"));
        assert_eq!(current_space.text("Note", "media_file_origin").as_deref(), Some("body"));
        // Only the note in the earlier form is in the queue of the conversion.
        assert_eq!(earlier_space.number("Note", "legacy_format"), Some(1));
        assert_eq!(current_space.number("Note", "legacy_format"), Some(0));
        if frontmatter_type == "video" {
            let playback: FeedPlaybackDescriptor =
                serde_json::from_str(current.feed_playback.as_deref().expect("a video plays in the feed")).unwrap();
            assert_eq!(playback.source_path, media_file);
        }
        if frontmatter_type != "file" {
            let manifest = parse_feed_preview_manifest(current.preview_manifest.as_deref()).unwrap();
            assert_eq!(manifest.primary_preview_path.as_deref(), Some("Note.jpg"));
            assert_eq!(manifest.tiles.len(), 1);
            assert_eq!(manifest.tiles[0].source_path, media_file);
        }
    }
}

#[test]
fn the_size_in_the_properties_belongs_to_the_media_file_in_both_forms() {
    let media = |space: &Space| {
        // A format whose size the index does not read from the file.
        space.file("Media/photo.heic", b"heic");
    };
    let (_, earlier) = read_note("width: 600\nheight: 400\nfile: \"[[photo.heic]]\"\n", "", media);
    let (_, current) = read_note("width: 600\nheight: 400\n", "![[photo.heic]]\n", media);
    assert_eq!(earlier, current);
    let manifest = parse_feed_preview_manifest(current.preview_manifest.as_deref()).unwrap();
    assert_eq!((manifest.width, manifest.height), (Some(600), Some(400)));
    assert_eq!((current.width, current.height), (Some(600), Some(400)));
}

/// An element with words of its own has no primary media file in the
/// current form (МТ2.1): the picture is one of the pictures of its text. Its
/// kind, its type and the pictures it is drawn from are those of the note in
/// the earlier form; only `media_file` is empty.
#[test]
fn a_note_with_its_own_text_keeps_its_kind_and_its_pictures_in_both_forms() {
    let media = |space: &Space| {
        space.picture("Media/page.jpg", 60, 40);
    };
    let (_, earlier) = read_note("url: https://example.com/a\nfile: \"[[page.jpg]]\"\n", "# Title\n", media);
    let (_, current) = read_note("url: https://example.com/a\n", "# Title\n\n![[page.jpg]]\n", media);

    assert_eq!(earlier.element_kind, current.element_kind);
    assert_eq!(current.element_kind.as_deref(), Some("article"));
    assert_eq!(earlier.frontmatter_type, current.frontmatter_type);
    assert!(!picture_plans_differ(earlier.preview_manifest.as_deref(), current.preview_manifest.as_deref()));
    assert_eq!(earlier.media_file.as_deref(), Some("Media/page.jpg"));
    assert_eq!(current.media_file, None);
}

/// МТ6.3: a note that names one file in `file` and in an embed has one
/// primary media file and one tile.
#[test]
fn a_file_named_in_the_property_and_in_an_embed_is_one_tile() {
    let (space, reading) = read_note("file: \"[[photo.jpg]]\"\n", "![[photo.jpg]]\n", |space| {
        space.picture("Media/photo.jpg", 60, 40);
    });
    let manifest = parse_feed_preview_manifest(reading.preview_manifest.as_deref()).unwrap();
    assert_eq!(manifest.kind, FeedPreviewKind::Image);
    assert_eq!(manifest.tiles.len(), 1);
    assert_eq!(manifest.overflow_count, 0);
    assert_eq!(reading.media_file.as_deref(), Some("Media/photo.jpg"));
    assert_eq!(space.text("Note", "media_file_origin").as_deref(), Some("property"));
    assert_eq!(space.text("Note", "media_dimensions").as_deref(), Some("{\"Media/photo.jpg\":[60,40]}"));

    // The row gives the note back with the file named once, in the property.
    let row = get_element(&space.conn, "Note").unwrap().unwrap();
    let element = row.to_domain_element().unwrap();
    let primary = primary_media(&element).unwrap();
    assert_eq!(primary.origin, PrimaryMediaOrigin::Property);
    assert!(primary.embed.is_some());
}

/// МТ2.3: a note built back from its row names the file where its note does.
#[test]
fn a_row_gives_back_a_note_that_names_its_file_where_the_note_does() {
    let media = |space: &Space| {
        space.picture("Media/photo.jpg", 60, 40);
    };
    let (earlier_space, _) = read_note("file: \"[[photo.jpg]]\"\n", "", media);
    let (current_space, _) = read_note("", "![[photo.jpg]]\n", media);

    let earlier = get_element(&earlier_space.conn, "Note").unwrap().unwrap();
    assert_eq!(earlier.media_file_origin, Some(PrimaryMediaOrigin::Property));
    let earlier = earlier.to_domain_element().unwrap();
    assert_eq!(primary_media(&earlier).unwrap().reference, "Media/photo.jpg");
    assert!(iter_inline_media_sources_of(&earlier).is_empty());

    let current = get_element(&current_space.conn, "Note").unwrap().unwrap();
    assert_eq!(current.media_file.as_deref(), Some("Media/photo.jpg"));
    assert_eq!(current.media_file_origin, Some(PrimaryMediaOrigin::Body));
    let current = current.to_domain_element().unwrap();
    let primary = primary_media(&current).unwrap();
    assert_eq!(primary.origin, PrimaryMediaOrigin::Body);
    // The file is named once: by the embed of the text, not by a property.
    assert_eq!(primary_media::property_files(&current), []);
    assert_eq!(iter_inline_media_sources_of(&current), ["photo.jpg"]);

    // The feed's row carries the origin too.
    let rows = list_elements_light(&current_space.conn).unwrap();
    assert_eq!(rows[0].media_file_origin, Some(PrimaryMediaOrigin::Body));
    assert!(rows[0].video_covers.is_empty());
}

fn iter_inline_media_sources_of(element: &ElementFile) -> Vec<String> {
    body_media_references(&element.body)
        .into_iter()
        .map(|reference| reference.source)
        .collect()
}

/// МТ2.8: several embeds without text and an article with embeds have no
/// primary media file; a note embedded in the text is not a media file.
#[test]
fn several_embeds_and_an_embedded_note_give_no_primary_media_file() {
    for body in ["![[a.jpg]]\n\n![[b.jpg]]\n", "Text\n\n![[a.jpg]]\n", "![[Another note]]\n", "![[Another note.md]]\n"] {
        let (space, reading) = read_note("", body, |space| {
            space.picture("Media/a.jpg", 20, 20).picture("Media/b.jpg", 20, 20);
        });
        assert_eq!(reading.media_file, None, "{body}");
        assert_eq!(space.text("Note", "media_file_origin"), None, "{body}");
        assert_eq!(space.number("Note", "legacy_format"), Some(0), "{body}");
    }
}

/// МТ9.4: only a note read as an element Mine saved enters the queue of the
/// conversion.
#[test]
fn a_note_that_is_not_an_element_of_mine_is_never_queued_for_conversion() {
    let space = Space::new();
    space.picture("Media/photo.jpg", 20, 20);
    // No properties at all: an ordinary note of Obsidian.
    std::fs::write(space.vault.root().join("Plain.md"), "file: photo.jpg\n\n![[photo.jpg]]\n").unwrap();
    // Properties that do not parse.
    std::fs::write(space.vault.root().join("Broken.md"), "---\nfile: [photo.jpg\n---\nText\n").unwrap();
    space.note("Mine", "file: \"[[photo.jpg]]\"\n", "");
    space.index();

    assert_eq!(space.number("Plain", "legacy_format"), Some(0));
    assert_eq!(space.number("Broken", "legacy_format"), Some(0));
    assert_eq!(space.number("Mine", "legacy_format"), Some(1));
}

// ── МТ-Т14: a YouTube video line is no medium of the text ───────────────────

#[test]
fn a_video_line_is_outside_the_media_fields() {
    let space = Space::new();
    space
        .picture("Media/still.jpg", 60, 40)
        .note("Only line", YOUTUBE_URL, &format!("{YOUTUBE_LINE}\n"))
        .note("Line and picture", "", &format!("# Post\n\nText\n\n{YOUTUBE_LINE}\n\n![[still.jpg]]\n"))
        .note("Lines", "", &format!("# Post\n\nText\n\n{YOUTUBE_LINE}\n\n![](https://youtu.be/9KDDhAOyv9k)\n"));
    space.index();

    for slug in ["Only line", "Lines"] {
        assert_eq!(space.text(slug, "first_image"), None, "{slug}");
        assert_eq!(space.text(slug, "media_urls"), None, "{slug}");
        assert_eq!(space.text(slug, "media_dimensions"), None, "{slug}");
    }
    assert_eq!(space.text("Line and picture", "first_image").as_deref(), Some("Media/still.jpg"));
    assert_eq!(space.text("Line and picture", "media_urls").as_deref(), Some("[\"Media/still.jpg\"]"));
    assert_eq!(space.text("Line and picture", "media_dimensions").as_deref(), Some("{\"Media/still.jpg\":[60,40]}"));

    // The kinds of МТ11.2.
    assert_eq!(space.text("Only line", "element_kind").as_deref(), Some("link"));
    assert_eq!(space.text("Lines", "element_kind").as_deref(), Some("article"));
    // An article with videos and no pictures is planned as text.
    let manifest = parse_feed_preview_manifest(space.text("Lines", "preview_manifest").as_deref()).unwrap();
    assert_eq!(manifest.kind, FeedPreviewKind::Text);
    assert!(manifest.tiles.is_empty());
    // A line is no file of the space: nothing is recorded as a dependency.
    for slug in ["Only line", "Lines"] {
        let stamp = space
            .conn
            .query_row("SELECT source_stamp FROM source_index_state WHERE slug = ?1", [slug], |row| {
                row.get::<_, String>(0)
            })
            .unwrap();
        assert!(!stamp.contains("youtu"), "{stamp}");
    }
}

/// МТ11.4: the plan of a note with the line of its video equals the plan of
/// the same note without the line, so the conversion leaves previews alone.
#[test]
fn the_plan_of_a_note_with_a_video_line_is_the_plan_without_it() {
    let cover = |space: &Space| {
        space.picture("Media/Film.jpg", 64, 36).picture("Media/still.jpg", 60, 40);
    };
    let properties = format!("{YOUTUBE_URL}thumbnail: Film.jpg\n");
    for (without, with) in [
        // A note saved from a YouTube page: a heading and a transcript.
        ("# Film\n\n**0:04** · words\n".to_string(), format!("# Film\n\n{YOUTUBE_LINE}\n\n**0:04** · words\n")),
        // The same without any text.
        (String::new(), format!("{YOUTUBE_LINE}\n")),
        // With a picture of its own in the text.
        ("# Film\n\n![[still.jpg]]\n".to_string(), format!("# Film\n\n{YOUTUBE_LINE}\n\n![[still.jpg]]\n")),
    ] {
        let (_, plain) = read_note(&properties, &without, cover);
        let (space, lined) = read_note(&properties, &with, cover);
        assert_eq!(plain, lined, "{with}");
        // The line is shown: the note has left the queue of the conversion.
        assert_eq!(space.number("Note", "legacy_format"), Some(0), "{with}");
    }
    // The poster of the video is the plan of a note that is nothing but the
    // video.
    let (space, reading) = read_note(&properties, &format!("{YOUTUBE_LINE}\n"), cover);
    let manifest = parse_feed_preview_manifest(reading.preview_manifest.as_deref()).unwrap();
    assert_eq!(manifest.kind, FeedPreviewKind::Image);
    assert_eq!(manifest.tiles[0].source_path, "Media/Film.jpg");
    assert_eq!(reading.feed_playback, None, "a video on YouTube never plays in the feed");
    assert_eq!(space.text("Note", "media_file"), None);
}

/// МТ11.9: a note saved from a YouTube page whose text lacks the line of
/// its video waits for the conversion; one that has a video of its own does
/// not.
#[test]
fn a_youtube_note_without_its_line_is_queued_for_conversion() {
    let space = Space::new();
    space
        .picture("Media/Film.jpg", 64, 36)
        .file("Media/Film (video 1).mp4", b"mp4")
        .note("Film", &format!("{YOUTUBE_URL}thumbnail: Film.jpg\n"), "# Film\n\nwords\n")
        .note("Downloaded", &format!("{YOUTUBE_URL}thumbnail: Film.jpg\n"), "# Film\n\n![[Film (video 1).mp4]]\n")
        .note("Lined", &format!("{YOUTUBE_URL}thumbnail: Film.jpg\n"), &format!("# Film\n\n{YOUTUBE_LINE}\n"));
    space.index();

    assert_eq!(space.number("Film", "legacy_format"), Some(1));
    assert_eq!(space.number("Downloaded", "legacy_format"), Some(0));
    assert_eq!(space.number("Lined", "legacy_format"), Some(0));
}

// ── МТ11.5: the covers of the videos of the text ────────────────────────────

const COVERS: &str = "Mine Video Covers:\n  - \"[[Article (poster dQw4w9WgXcQ).jpg]]\"\n  - \"[[Article (poster 9KDDhAOyv9k).jpg]]\"\n";

fn article_with_covers(space: &Space, body: &str) {
    space
        .picture("Media/Article (poster dQw4w9WgXcQ).jpg", 64, 36)
        .picture("Media/Article (poster 9KDDhAOyv9k).jpg", 64, 36)
        .note("Article", &format!("url: https://example.com/post\n{COVERS}"), body);
}

fn covers_of(space: &Space, slug: &str) -> BTreeMap<String, String> {
    get_element(&space.conn, slug).unwrap().unwrap().video_covers
}

#[test]
fn the_row_pairs_each_cover_with_its_video_whatever_the_text_holds() {
    let both = BTreeMap::from([
        ("dQw4w9WgXcQ".to_string(), "Media/Article (poster dQw4w9WgXcQ).jpg".to_string()),
        ("9KDDhAOyv9k".to_string(), "Media/Article (poster 9KDDhAOyv9k).jpg".to_string()),
    ]);
    let first = "![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)";
    let second = "![](https://youtu.be/9KDDhAOyv9k)";
    for body in [
        // As saved.
        format!("# Post\n\nText\n\n{first}\n\n{second}\n"),
        // The lines moved around.
        format!("# Post\n\n{second}\n\nText\n\n{first}\n"),
        // A line removed: its cover stays an entry without a line.
        format!("# Post\n\nText\n\n{second}\n"),
        // One video twice: one cover for every line of it.
        format!("# Post\n\n{first}\n\nText\n\n{first}\n\n{second}\n"),
        // A video without a saved cover has no entry; the page draws its
        // cover from its address on YouTube.
        format!("# Post\n\n{first}\n\n{second}\n\n![](https://youtu.be/aaaaaaaaaaa)\n"),
    ] {
        let space = Space::new();
        article_with_covers(&space, &body);
        space.index();
        assert_eq!(covers_of(&space, "Article"), both, "{body}");
        // The covers are no tiles and no pictures of the text.
        assert_eq!(space.text("Article", "first_image"), None, "{body}");
        assert_eq!(space.text("Article", "media_urls"), None, "{body}");
        let manifest = parse_feed_preview_manifest(space.text("Article", "preview_manifest").as_deref()).unwrap();
        assert_eq!(manifest.kind, FeedPreviewKind::Text, "{body}");
    }
}

#[test]
fn a_cover_is_a_dependency_of_the_source_stamp() {
    let space = Space::new();
    article_with_covers(&space, "# Post\n\nText\n");
    space.index();
    let stamp = space
        .conn
        .query_row("SELECT source_stamp FROM source_index_state WHERE slug = 'Article'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap();
    assert!(stamp.contains("Media/Article (poster dQw4w9WgXcQ).jpg"), "{stamp}");
    assert!(stamp.contains("Media/Article (poster 9KDDhAOyv9k).jpg"), "{stamp}");

    // A cover replaced outside Mine is a change of the element.
    let cover = space.vault.root().join("Media/Article (poster dQw4w9WgXcQ).jpg");
    image::RgbImage::from_pixel(80, 45, image::Rgb([9, 9, 9]))
        .save_with_format(&cover, image::ImageFormat::Jpeg)
        .unwrap();
    assert_eq!(space.index().dependency_changed, ["Article"]);
}

/// A file whose name lost `(poster <video id>)` is the cover of no video,
/// and stays a file of the element: the row keeps it, the page does not get
/// it. Two identifiers that differ by letter case are two videos.
#[test]
fn a_cover_without_a_video_in_its_name_stays_a_file_of_the_element() {
    let space = Space::new();
    space
        .picture("Media/Renamed by hand.jpg", 64, 36)
        .picture("Media/A (poster abcdefghijk).jpg", 64, 36)
        .picture("Media/A (poster ABCDEFGHIJK) (2).jpg", 64, 36)
        .note(
            "A",
            "Mine Video Covers:\n  - \"[[Renamed by hand.jpg]]\"\n  - \"[[A (poster abcdefghijk).jpg]]\"\n  - \"[[A (poster ABCDEFGHIJK) (2).jpg]]\"\n",
            "# A\n\nText\n",
        );
    space.index();

    let row = get_element(&space.conn, "A").unwrap().unwrap();
    assert_eq!(
        row.cover_files,
        [
            "Media/Renamed by hand.jpg",
            "Media/A (poster abcdefghijk).jpg",
            "Media/A (poster ABCDEFGHIJK) (2).jpg",
        ]
    );
    assert_eq!(
        row.video_covers,
        BTreeMap::from([
            ("abcdefghijk".to_string(), "Media/A (poster abcdefghijk).jpg".to_string()),
            ("ABCDEFGHIJK".to_string(), "Media/A (poster ABCDEFGHIJK) (2).jpg".to_string()),
        ])
    );
    // The note built back from the row names all three files.
    assert_eq!(row.to_domain_element().unwrap().frontmatter.video_covers, row.cover_files);
}

// ── МТ8: schema 13 and media version 10 on an index that exists ─────────────

fn tree(root: &Path) -> BTreeMap<PathBuf, (Vec<u8>, std::time::SystemTime)> {
    let mut files = BTreeMap::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let modified = entry.metadata().unwrap().modified().unwrap();
                files.insert(path.strip_prefix(root).unwrap().to_path_buf(), (std::fs::read(&path).unwrap(), modified));
            }
        }
    }
    files
}

type PreviewRows = Vec<(String, String, Option<String>, Option<String>)>;

fn preview_rows(conn: &Connection) -> PreviewRows {
    conn.prepare("SELECT slug, preview_state, preview_source_stamp, preview_manifest FROM elements ORDER BY slug")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// The notes of the person's space by kind (SPEC_NOTE_BODY_CONTENT.md,
/// «Настоящие заметки»), each with its media.
fn space_of_every_kind_of_note() -> Space {
    let space = Space::new();
    for name in ["legacy", "post", "bare", "one", "two", "film", "page"] {
        space.picture(&format!("Media/{name}.jpg"), 96, 64);
    }
    space
        .note("Legacy picture", "url: https://example.com/shot\nfile: \"[[legacy.jpg]]\"\n", "")
        .note("Legacy link", "url: https://example.com/a\nfile: \"[[page.jpg]]\"\n", "# A page\n")
        .note("Post", "url: https://x.com/poellll/status/2055006271602884646\n", "![[post.jpg]]\n")
        .note("Bare picture", "", "![[bare.jpg]]\n")
        .note("Article", "url: https://example.com/b\n", "# Article\n\nText\n\n![[one.jpg]]\n\n![[two.jpg]]\n")
        .note("Film", &format!("{YOUTUBE_URL}thumbnail: film.jpg\n"), "# Film\n\n**0:04** · words\n")
        .note("Words", "", "# Words\n\nOnly text.\n");
    space
}

/// The index as a build of schema 12 and media version 9 left it: no row
/// took its media file from the text, and no row said where it took it.
fn as_the_previous_version_left_it(space: &Space) {
    space
        .conn
        .execute_batch(
            "UPDATE elements SET media_file = NULL WHERE media_file_origin = 'body';
             UPDATE elements SET media_file_origin = NULL, video_covers = NULL, legacy_format = 0,
                                 media_index_version = 9;
             UPDATE elements SET media_file_origin = 'property' WHERE media_file IS NOT NULL;",
        )
        .unwrap();
}

/// МТ8.2, МТ8.3: the index of the previous version becomes the index of this
/// one without a note read and without a preview made again. The feed shows
/// every preview all the while.
#[test]
fn the_new_reading_of_an_existing_index_reads_no_note_and_makes_no_preview() {
    let space = space_of_every_kind_of_note();
    space.index();
    let built = derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert!(built.failed.is_empty(), "{:?}", built.failed);
    assert_eq!(built.ready, 7);

    // The previous reading planned an element of one embed from its text;
    // the plan names the same pictures as the plan this version makes.
    let post = get_element(&space.conn, "Post").unwrap().unwrap().to_domain_element().unwrap();
    let urls = Some("[\"Media/post.jpg\"]");
    let dims = Some("{\"Media/post.jpg\":[96,64]}");
    assert!(!picture_plans_differ(
        serialize_feed_preview_manifest(&post, None, None, None, dims, urls).as_deref(),
        serialize_feed_preview_manifest(&post, Some("Media/post.jpg"), None, None, dims, urls).as_deref(),
    ));

    as_the_previous_version_left_it(&space);
    let rows_before = preview_rows(&space.conn);
    let previews_before = tree(&space.vault.thumbs_dir());
    assert!(previews_before.len() >= 10, "the previews are on disk: {}", previews_before.len());
    assert!(rows_before.iter().all(|(_, state, stamp, _)| state == "ready" && stamp.is_some()));

    // No note can be read while the rows are derived again: the notes are
    // not in the space.
    let away = space.vault.derived_root().join("notes-away");
    std::fs::create_dir_all(&away).unwrap();
    let notes: Vec<PathBuf> = std::fs::read_dir(space.vault.root())
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "md"))
        .collect();
    assert_eq!(notes.len(), 7);
    for note in &notes {
        std::fs::rename(note, away.join(note.file_name().unwrap())).unwrap();
    }

    assert_eq!(backfill_media_index(&space.conn, &space.vault).unwrap(), 7);

    for note in &notes {
        std::fs::rename(away.join(note.file_name().unwrap()), note).unwrap();
    }

    // Every row holds the reading of this version.
    let read = |slug: &str| {
        (
            space.text(slug, "media_file"),
            space.text(slug, "media_file_origin"),
            space.number(slug, "legacy_format").unwrap(),
            space.number(slug, "media_index_version").unwrap(),
        )
    };
    let some = |value: &str| Some(value.to_string());
    assert_eq!(read("Legacy picture"), (some("Media/legacy.jpg"), some("property"), 1, MEDIA_INDEX_VERSION));
    assert_eq!(read("Legacy link"), (some("Media/page.jpg"), some("property"), 1, MEDIA_INDEX_VERSION));
    assert_eq!(read("Post"), (some("Media/post.jpg"), some("body"), 0, MEDIA_INDEX_VERSION));
    assert_eq!(read("Bare picture"), (some("Media/bare.jpg"), some("body"), 0, MEDIA_INDEX_VERSION));
    assert_eq!(read("Article"), (None, None, 0, MEDIA_INDEX_VERSION));
    assert_eq!(read("Film"), (None, None, 1, MEDIA_INDEX_VERSION));
    assert_eq!(read("Words"), (None, None, 0, MEDIA_INDEX_VERSION));

    // The previews and their states are untouched: the feed never stopped
    // showing them.
    assert_eq!(preview_rows(&space.conn), rows_before);
    assert_eq!(tree(&space.vault.thumbs_dir()), previews_before);

    // The pass over the space finds nothing to read, and the preview pass
    // nothing to make.
    let pass = space.index();
    assert_eq!((pass.content_reads, pass.upserted.len(), pass.dependency_changed.len()), (0, 0, 0));
    let previews = derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(previews.regenerated, 0);
    assert!(previews.changed_slugs.is_empty(), "{:?}", previews.changed_slugs);
    assert!(previews.failed.is_empty());
    assert_eq!(preview_rows(&space.conn), rows_before);
    assert_eq!(tree(&space.vault.thumbs_dir()), previews_before);

    // The thumbnail sweep finds every thumbnail fresh.
    for slug in ["Legacy picture", "Legacy link", "Post", "Bare picture", "Article", "Film"] {
        let element = get_element(&space.conn, slug).unwrap().unwrap().to_domain_element().unwrap();
        assert!(
            thumbnails::is_thumb_fresh(
                &space.vault.thumb_path(slug),
                &space.vault.element_path(slug),
                &element,
                &space.vault
            ),
            "{slug}"
        );
    }

    // A second run has nothing left to derive.
    assert_eq!(backfill_media_index(&space.conn, &space.vault).unwrap(), 0);
}

/// A row whose reading changes its kind does not keep the state of its
/// preview: the preview pass looks at it again. It adopts the pictures that
/// are on disk, and makes none.
#[test]
fn a_row_whose_kind_changes_is_looked_at_again_and_adopts_its_pictures() {
    let space = Space::new();
    space
        .picture("Media/clip.jpg", 96, 64)
        .note("Clip", &format!("{YOUTUBE_URL}thumbnail: clip.jpg\n"), &format!("{YOUTUBE_LINE}\n"));
    space.index();
    derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    // The previous version read the line as a picture at a web address: a
    // media element of the kind "file".
    space
        .conn
        .execute(
            "UPDATE elements
             SET element_kind = 'media', frontmatter_type = 'file', media_index_version = 9,
                 first_image = ?1, media_urls = ?2
             WHERE slug = 'Clip'",
            params![
                "https://www.youtube.com/watch?v=E_Mqf-Guuik",
                "[\"https://www.youtube.com/watch?v=E_Mqf-Guuik\"]"
            ],
        )
        .unwrap();
    let previews_before = tree(&space.vault.thumbs_dir());
    assert!(!previews_before.is_empty());

    assert_eq!(backfill_media_index(&space.conn, &space.vault).unwrap(), 1);

    assert_eq!(space.text("Clip", "element_kind").as_deref(), Some("link"));
    assert_eq!(space.text("Clip", "frontmatter_type").as_deref(), Some("link"));
    assert_eq!(space.text("Clip", "first_image"), None);
    assert_eq!(space.text("Clip", "media_urls"), None);
    assert_eq!(space.text("Clip", "preview_state").as_deref(), Some("stale"));
    assert_eq!(space.text("Clip", "preview_source_stamp"), None);

    let previews = derived_preview::reconcile_all_previews(&space.conn, &space.vault).unwrap();
    assert_eq!(previews.regenerated, 0);
    assert_eq!(space.text("Clip", "preview_state").as_deref(), Some("ready"));
    assert_eq!(tree(&space.vault.thumbs_dir()), previews_before);
}

// ── SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5: the parts of the earlier form ────────

/// One part of the earlier form as `(at, kind, value)`.
type PartShape = (u32, PendingPartKind, String);

/// The parts of the earlier form a note's rows carry, the feed's light row and
/// the whole row of the open element.
fn pending_parts_of(space: &Space, slug: &str) -> (Vec<PartShape>, Vec<PartShape>) {
    let shape = |parts: &[PendingPartRow]| parts.iter().map(|part| (part.at, part.kind, part.value.clone())).collect();
    let light = list_elements_light(&space.conn).unwrap();
    let light = light.iter().find(|element| element.slug == slug).expect("the note's light row");
    let whole = get_element(&space.conn, slug).unwrap().expect("the note's whole row");
    (shape(&light.pending_parts), shape(&whole.pending_parts))
}

#[test]
fn the_rows_of_a_note_in_the_earlier_form_carry_its_parts_at_their_place() {
    let space = Space::new();
    space
        .picture("Media/photo.jpg", 20, 20)
        .note("Picture", "file: \"[[photo.jpg]]\"\n", "# Заголовок\n\nText\n")
        .note("Film", YOUTUBE_URL, "# Film\n\nTranscript\n")
        .note("Both", &format!("{YOUTUBE_URL}file: \"[[photo.jpg]]\"\n"), "")
        .note("Odd", "file: a]]b.jpg\n", "Text\n");
    space.index();

    // The offset counts the page's UTF-16 units: «# Заголовок» is 11 of them.
    // The file is named by its path from the space root, as `media_file` is.
    let picture = vec![(11, PendingPartKind::File, "Media/photo.jpg".to_string())];
    assert_eq!(pending_parts_of(&space, "Picture"), (picture.clone(), picture));
    let film = vec![(6, PendingPartKind::YoutubeLine, "E_Mqf-Guuik".to_string())];
    assert_eq!(pending_parts_of(&space, "Film"), (film.clone(), film));
    let both = vec![
        (0, PendingPartKind::YoutubeLine, "E_Mqf-Guuik".to_string()),
        (0, PendingPartKind::File, "Media/photo.jpg".to_string()),
    ];
    assert_eq!(pending_parts_of(&space, "Both"), (both.clone(), both));
    // A name an embed cannot hold is never converted; it still has its place.
    assert_eq!(space.number("Odd", "legacy_format"), Some(0));
    let odd = vec![(0, PendingPartKind::File, "a]]b.jpg".to_string())];
    assert_eq!(pending_parts_of(&space, "Odd"), (odd.clone(), odd));
}

#[test]
fn the_rows_of_a_note_in_the_current_form_carry_no_part() {
    let space = Space::new();
    space
        .picture("Media/photo.jpg", 20, 20)
        .note("Picture", "", "![[photo.jpg]]\n")
        .note("Film", YOUTUBE_URL, &format!("# Film\n\n{YOUTUBE_LINE}\n"))
        .note("Named", "file: \"[[photo.jpg]]\"\n", "Text\n\n![[photo.jpg]]\n");
    space.index();
    for slug in ["Picture", "Film", "Named"] {
        assert_eq!(pending_parts_of(&space, slug), (Vec::new(), Vec::new()), "{slug}");
    }
}
