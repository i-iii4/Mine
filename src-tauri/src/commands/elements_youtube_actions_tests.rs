//! The actions of a YouTube player act on the video of its line, not on the
//! element's `url` (SPEC_NOTE_BODY_CONTENT.md, МТ11.7): test МТ-Т18. Download
//! Media puts the file where the video stood, Delete Media of that file
//! returns a note of a YouTube page to its player, Delete Embed takes the
//! video and its cover away. The network is not used: a download is the file
//! a finished job hands over.

use super::*;

const FIRST_VIDEO: &str = "dQw4w9WgXcQ";
const SECOND_VIDEO: &str = "9KDDhAOyv9k";

struct Space {
    _root: tempfile::TempDir,
    _derived: tempfile::TempDir,
    staging: tempfile::TempDir,
    vault: VaultLayout,
    conn: rusqlite::Connection,
    state: AppState,
}

impl Space {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let derived = tempfile::tempdir().unwrap();
        let vault = VaultLayout::with_derived_root(root.path().to_path_buf(), derived.path().to_path_buf());
        let conn = db::open_or_create(&vault.index_db_path()).unwrap();
        Self {
            _root: root,
            _derived: derived,
            staging: tempfile::tempdir().unwrap(),
            vault,
            conn,
            state: AppState::new(),
        }
    }

    /// A note exactly as these bytes, with `saved_at` after its properties.
    fn note(&self, name: &str, properties: &str, body: &str) -> &Self {
        std::fs::write(self.vault.element_path(name), note_text(properties, body)).unwrap();
        self
    }

    fn file(&self, name: &str) -> &Self {
        std::fs::write(self.vault.root().join(name), format!("bytes of {name}")).unwrap();
        self
    }

    fn index(&self) -> &Self {
        reconcile::reconcile_vault(&self.conn, &self.vault).unwrap();
        self
    }

    fn text(&self, name: &str) -> String {
        std::fs::read_to_string(self.vault.element_path(name)).unwrap()
    }

    fn read(&self, name: &str) -> ElementFile {
        parse_markdown_document(name, &self.text(name), DateTime::new("2026-01-01T00:00:00Z").unwrap())
            .unwrap()
            .element
    }

    fn exists(&self, name: &str) -> bool {
        self.vault.root().join(name).exists()
    }

    /// A finished download: the file a job hands to its element.
    fn downloaded(&self, video: &str) -> PathBuf {
        let path = self.staging.path().join(format!("{video}.mp4"));
        std::fs::write(&path, format!("video {video}")).unwrap();
        path
    }

    /// Download Media of `video` of the element `name` came to its end.
    fn download(&self, name: &str, video: &str) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
        attach_downloaded_source_video_inner(
            &self.state,
            &self.conn,
            &self.vault,
            name,
            None,
            video,
            &self.downloaded(video),
        )
    }

    fn delete_embed(&self, name: &str, video: &str) -> Result<MediaAssetMutationResult, MediaAssetActionError> {
        delete_source_video_inner(&self.state, &self.conn, &self.vault, name, video)
    }
}

fn note_text(properties: &str, body: &str) -> String {
    format!("---\n{properties}saved_at: 2026-11-30T10:00:00\n---\n{body}")
}

fn line(video: &str) -> String {
    format!("![](https://www.youtube.com/watch?v={video})")
}

fn cover(note: &str, video: &str) -> String {
    format!("{note} (poster {video}).jpg")
}

/// A note saved from the page of a YouTube video: the address in `url`, the
/// cover in `thumbnail`, the video at its line under the heading (МТ11.6).
fn youtube_page(space: &Space) {
    space
        .file("Film.jpg")
        .note(
            "Film",
            &format!("url: https://www.youtube.com/watch?v={FIRST_VIDEO}\nthumbnail: Film.jpg\nauthor: \"@studio\"\n"),
            &format!("# Film\n\n{}\n\n**0:04** · Transcript stays.\n", line(FIRST_VIDEO)),
        )
        .index();
}

const ARTICLE_PROPERTIES_HEAD: &str = "url: https://example.com/post\nreviewed: yes\n";

/// An article with two videos in its text, the first of them at two places,
/// and a cover file for each (МТ11.5).
fn article_with_two_videos(space: &Space) {
    space
        .file(&cover("Article", FIRST_VIDEO))
        .file(&cover("Article", SECOND_VIDEO))
        .note(
            "Article",
            &format!(
                "{ARTICLE_PROPERTIES_HEAD}Mine Video Covers:\n  - \"[[{}]]\"\n  - \"[[{}]]\"\n",
                cover("Article", FIRST_VIDEO),
                cover("Article", SECOND_VIDEO)
            ),
            &format!(
                "# Article\n\nIntro.\n\n{}\n\nMiddle.\n\n{}\n\nOnce more: ![again](https://youtu.be/{FIRST_VIDEO})\n",
                line(FIRST_VIDEO),
                line(SECOND_VIDEO),
            ),
        )
        .index();
}

#[test]
fn a_downloaded_video_of_a_youtube_page_stands_where_its_line_stood() {
    let space = Space::new();
    youtube_page(&space);

    let result = space.download("Film", FIRST_VIDEO).unwrap();

    assert_eq!(result.media_ref, "Film (video 1).mp4");
    assert_eq!(result.affected_slugs, ["Film"]);
    assert_eq!(std::fs::read_to_string(space.vault.root().join("Film (video 1).mp4")).unwrap(), format!("video {FIRST_VIDEO}"));
    // The line became the embed; the address, the cover and every other
    // byte of the note stayed.
    assert_eq!(
        space.text("Film"),
        note_text(
            &format!("url: https://www.youtube.com/watch?v={FIRST_VIDEO}\nthumbnail: Film.jpg\nauthor: \"@studio\"\n"),
            "# Film\n\n![[Film (video 1).mp4]]\n\n**0:04** · Transcript stays.\n",
        )
    );
    assert!(space.exists("Film.jpg"), "the cover of the video of `url` stays in `thumbnail`");
    // The feed shows a frame of the video and can play it, as a post's video.
    let row = index::get_element(&space.conn, "Film").unwrap().unwrap();
    assert!(row.preview_manifest.as_deref().unwrap_or("").contains("\"kind\":\"video_poster\""), "{:?}", row.preview_manifest);
}

#[test]
fn a_downloaded_video_replaces_every_line_of_it_and_takes_its_cover_away() {
    let space = Space::new();
    article_with_two_videos(&space);

    let result = space.download("Article", FIRST_VIDEO).unwrap();

    assert_eq!(result.media_ref, "Article (video 1).mp4");
    assert_eq!(
        space.text("Article"),
        note_text(
            &format!(
                "{ARTICLE_PROPERTIES_HEAD}Mine Video Covers:\n  - \"[[{}]]\"\n",
                cover("Article", SECOND_VIDEO)
            ),
            &format!(
                "# Article\n\nIntro.\n\n![[Article (video 1).mp4]]\n\nMiddle.\n\n{}\n\nOnce more: ![[Article (video 1).mp4]]\n",
                line(SECOND_VIDEO),
            ),
        )
    );
    assert!(!space.exists(&cover("Article", FIRST_VIDEO)), "the cover of a video without lines goes with its entry");
    assert!(space.exists(&cover("Article", SECOND_VIDEO)));

    // The second video of the same article: the next free name, the last
    // entry of the list and the property itself go.
    let result = space.download("Article", SECOND_VIDEO).unwrap();

    assert_eq!(result.media_ref, "Article (video 2).mp4");
    assert_eq!(
        space.text("Article"),
        note_text(
            ARTICLE_PROPERTIES_HEAD,
            "# Article\n\nIntro.\n\n![[Article (video 1).mp4]]\n\nMiddle.\n\n![[Article (video 2).mp4]]\n\nOnce more: ![[Article (video 1).mp4]]\n",
        )
    );
    assert!(!space.exists(&cover("Article", SECOND_VIDEO)));
    assert!(space.exists("Article (video 1).mp4") && space.exists("Article (video 2).mp4"));
}

#[test]
fn a_cover_something_else_shows_stays_when_its_video_is_downloaded() {
    let space = Space::new();
    article_with_two_videos(&space);
    // Another element lists the first cover; this element's own text shows
    // the second one as a picture.
    space.note(
        "Other",
        &format!("Mine Video Covers:\n  - \"[[{}]]\"\n", cover("Article", FIRST_VIDEO)),
        "Words.\n",
    );
    let shown = format!("{}\n\n![[{}]]\n", space.read("Article").body.trim_end(), cover("Article", SECOND_VIDEO));
    let properties = format!(
        "{ARTICLE_PROPERTIES_HEAD}Mine Video Covers:\n  - \"[[{}]]\"\n  - \"[[{}]]\"\n",
        cover("Article", FIRST_VIDEO),
        cover("Article", SECOND_VIDEO)
    );
    space.note("Article", &properties, &shown).index();

    space.download("Article", FIRST_VIDEO).unwrap();
    space.download("Article", SECOND_VIDEO).unwrap();

    assert!(space.read("Article").frontmatter.video_covers.is_empty(), "both entries go: no line is left");
    assert!(space.exists(&cover("Article", FIRST_VIDEO)), "another element shows it");
    assert!(space.exists(&cover("Article", SECOND_VIDEO)), "the text of the element shows it");
}

#[test]
fn a_line_is_a_place_of_its_own_beside_other_media_of_the_element() {
    let space = Space::new();
    // A picture in `file`, the form before МТ1, and a video at a line; and a
    // text that already holds a video file.
    space
        .file("photo.jpg")
        .file("clip.mp4")
        .note("Picture", "file: \"[[photo.jpg]]\"\n", &format!("{}\n", line(FIRST_VIDEO)))
        .note("Post", "", &format!("![[clip.mp4]]\n\nWords.\n\n{}\n", line(SECOND_VIDEO)))
        .index();

    space.download("Picture", FIRST_VIDEO).unwrap();
    space.download("Post", SECOND_VIDEO).unwrap();

    assert_eq!(space.text("Picture"), note_text("file: \"[[photo.jpg]]\"\n", "![[Picture (video 1).mp4]]\n"));
    assert_eq!(space.text("Post"), note_text("", "![[clip.mp4]]\n\nWords.\n\n![[Post (video 1).mp4]]\n"));
}

#[test]
fn a_download_of_a_video_the_element_no_longer_shows_is_refused_for_good() {
    let space = Space::new();
    article_with_two_videos(&space);
    let before = space.text("Article");
    let downloaded = space.downloaded("abcdefghijk");

    let error = attach_downloaded_source_video_inner(
        &space.state,
        &space.conn,
        &space.vault,
        "Article",
        None,
        "abcdefghijk",
        &downloaded,
    )
    .unwrap_err();

    assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }), "{error:?}");
    assert!(downloaded.exists(), "the download is left for the job to clean up");
    assert_eq!(space.text("Article"), before);
    // A line in code is an example: it shows no video to download.
    space.note("Example", "", &format!("```\n{}\n```\n", line(FIRST_VIDEO))).index();
    assert!(matches!(space.download("Example", FIRST_VIDEO), Err(MediaAssetActionError::InvalidMediaRef { .. })));
}

/// Н4 for a video of the text: an article renamed outside Mine while its
/// video downloads is found by its file among the elements whose text shows
/// the video, though no `url` names it.
#[test]
fn a_moved_article_takes_the_video_of_its_line() {
    let space = Space::new();
    article_with_two_videos(&space);
    let key = ElementFileKey::of(&space.vault.element_path("Article"));
    assert!(key.is_some());
    std::fs::rename(space.vault.element_path("Article"), space.vault.element_path("Essay")).unwrap();
    space.index();

    let result = attach_downloaded_source_video_inner(
        &space.state,
        &space.conn,
        &space.vault,
        "Article",
        key,
        SECOND_VIDEO,
        &space.downloaded(SECOND_VIDEO),
    )
    .unwrap();

    assert_eq!(result.affected_slugs, ["Essay"]);
    assert_eq!(result.media_ref, "Essay (video 1).mp4");
    assert!(space.read("Essay").body.contains("![[Essay (video 1).mp4]]"));
}

#[test]
fn deleting_the_downloaded_file_returns_a_youtube_page_to_its_player() {
    let space = Space::new();
    youtube_page(&space);
    article_with_two_videos(&space);
    let film = space.download("Film", FIRST_VIDEO).unwrap().media_ref;
    let article = space.download("Article", SECOND_VIDEO).unwrap().media_ref;

    delete_media_asset_inner(&space.state, &space.conn, &space.vault, film.clone()).unwrap();
    delete_media_asset_inner(&space.state, &space.conn, &space.vault, article.clone()).unwrap();

    assert!(!space.exists(&film) && !space.exists(&article));
    // The note of the page keeps the address in `url`: with no line and no
    // video of its own it is read as a note whose player stands over the
    // text (МТ11.3), the reading `missing_youtube_line` names.
    let film = space.read("Film");
    assert_eq!(film.body, "# Film\n\n**0:04** · Transcript stays.\n");
    assert_eq!(
        mine_core::domain::note_format::missing_youtube_line(&film).map(|video| video.video_id),
        Some(FIRST_VIDEO.to_string())
    );
    assert_eq!(film.frontmatter.thumbnail.as_deref(), Some("Film.jpg"));
    // An article keeps no address of a video of its text: the video is gone.
    let article = space.text("Article");
    assert!(!article.contains(SECOND_VIDEO) && !article.contains(".mp4"), "{article}");
    assert!(article.contains(&line(FIRST_VIDEO)));
}

#[test]
fn delete_embed_of_the_video_of_url_takes_its_lines_its_address_and_its_cover() {
    let space = Space::new();
    youtube_page(&space);

    let result = space.delete_embed("Film", FIRST_VIDEO).unwrap();

    assert_eq!(result.media_ref, "Film.jpg");
    assert_eq!(result.affected_slugs, ["Film"]);
    assert_eq!(
        space.text("Film"),
        note_text("author: \"@studio\"\n", "# Film\n\n**0:04** · Transcript stays.\n")
    );
    assert!(!space.exists("Film.jpg"));
}

#[test]
fn delete_embed_of_a_video_of_an_article_leaves_its_address_and_the_other_video() {
    let space = Space::new();
    article_with_two_videos(&space);

    let result = space.delete_embed("Article", FIRST_VIDEO).unwrap();

    assert_eq!(result.media_ref, cover("Article", FIRST_VIDEO));
    // Both places of the video go, the one inside a paragraph without its
    // words; `url` is the article's own address and stays.
    assert_eq!(
        space.text("Article"),
        note_text(
            &format!(
                "{ARTICLE_PROPERTIES_HEAD}Mine Video Covers:\n  - \"[[{}]]\"\n",
                cover("Article", SECOND_VIDEO)
            ),
            &format!("# Article\n\nIntro.\n\nMiddle.\n\n{}\n\nOnce more: \n", line(SECOND_VIDEO)),
        )
    );
    assert!(!space.exists(&cover("Article", FIRST_VIDEO)));
    assert!(space.exists(&cover("Article", SECOND_VIDEO)));
}

#[test]
fn delete_embed_keeps_the_thumbnail_of_an_element_whose_url_is_another_video() {
    let space = Space::new();
    // A page of the first video that also embeds the second; the cover of
    // the second is listed, and another element shows it too.
    space
        .file("Film.jpg")
        .file(&cover("Film", SECOND_VIDEO))
        .note(
            "Film",
            &format!(
                "url: https://www.youtube.com/watch?v={FIRST_VIDEO}\nthumbnail: Film.jpg\nMine Video Covers:\n  - \"[[{}]]\"\n",
                cover("Film", SECOND_VIDEO)
            ),
            &format!("# Film\n\n{}\n\n{}\n", line(FIRST_VIDEO), line(SECOND_VIDEO)),
        )
        .note("Other", "", &format!("![[{}]]\n", cover("Film", SECOND_VIDEO)))
        .index();

    let result = space.delete_embed("Film", SECOND_VIDEO).unwrap();

    assert_eq!(result.media_ref, "", "no file went: another element shows the cover");
    assert_eq!(
        space.text("Film"),
        note_text(
            &format!("url: https://www.youtube.com/watch?v={FIRST_VIDEO}\nthumbnail: Film.jpg\n"),
            &format!("# Film\n\n{}\n", line(FIRST_VIDEO)),
        )
    );
    assert!(space.exists("Film.jpg") && space.exists(&cover("Film", SECOND_VIDEO)));
}

#[test]
fn delete_embed_refuses_a_video_the_element_does_not_show() {
    let space = Space::new();
    article_with_two_videos(&space);
    let before = space.text("Article");

    let error = space.delete_embed("Article", "abcdefghijk").unwrap_err();

    assert!(matches!(error, MediaAssetActionError::InvalidMediaRef { .. }), "{error:?}");
    assert_eq!(space.text("Article"), before);
    assert!(space.exists(&cover("Article", FIRST_VIDEO)) && space.exists(&cover("Article", SECOND_VIDEO)));
}

/// One atomic write (МТ11.7): the note, the cover and the row of the index
/// change together. When the index refuses the row, the note is as it was
/// and the cover is back.
#[test]
fn delete_embed_writes_the_note_and_removes_the_cover_together_or_not_at_all() {
    let space = Space::new();
    youtube_page(&space);
    article_with_two_videos(&space);
    let (film, article) = (space.text("Film"), space.text("Article"));
    space
        .conn
        .execute_batch(
            "CREATE TEMP TRIGGER refuse_insert BEFORE INSERT ON main.elements
             BEGIN SELECT RAISE(ABORT, 'the index refuses the row'); END;
             CREATE TEMP TRIGGER refuse_update BEFORE UPDATE ON main.elements
             BEGIN SELECT RAISE(ABORT, 'the index refuses the row'); END;",
        )
        .unwrap();

    let of_url = space.delete_embed("Film", FIRST_VIDEO);
    let of_text = space.delete_embed("Article", SECOND_VIDEO);

    // Each got as far as the index: the files were written and taken back.
    for outcome in [&of_url, &of_text] {
        let said = format!("{outcome:?}");
        assert!(outcome.is_err() && said.contains("delete_source_video"), "{said}");
    }
    assert_eq!(space.text("Film"), film);
    assert_eq!(space.text("Article"), article);
    assert_eq!(std::fs::read_to_string(space.vault.root().join("Film.jpg")).unwrap(), "bytes of Film.jpg");
    assert!(space.exists(&cover("Article", SECOND_VIDEO)));

    // The same for a download: the file is not in the space, the line stands.
    let downloaded = space.download("Article", FIRST_VIDEO);
    let said = format!("{downloaded:?}");
    assert!(downloaded.is_err() && said.contains("attach_downloaded_source_video"), "{said}");
    assert_eq!(space.text("Article"), article);
    assert!(space.exists(&cover("Article", FIRST_VIDEO)) && !space.exists("Article (video 1).mp4"));
}
