//! The commands of an element act on a note whose media stands in its text
//! as they act on one that names it in the `file` property
//! (SPEC_NOTE_BODY_CONTENT.md, МТ2.2, МТ2.5, МТ11.5): tests МТ-Т11 and the
//! command half of МТ-Т15.

use std::collections::BTreeMap;

use super::*;

const FIRST_VIDEO: &str = "dQw4w9WgXcQ";
const SECOND_VIDEO: &str = "9KDDhAOyv9k";

struct Space {
    _root: tempfile::TempDir,
    _derived: tempfile::TempDir,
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
            vault,
            conn,
            state: AppState::new(),
        }
    }

    /// A note exactly as these bytes, with `saved_at` after its properties.
    fn note(&self, name: &str, properties: &str, body: &str) -> &Self {
        std::fs::write(
            self.vault.element_path(name),
            format!("---\n{properties}saved_at: 2026-11-30T10:00:00\n---\n{body}"),
        )
        .unwrap();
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

    fn body(&self, name: &str) -> String {
        self.read(name).body
    }

    fn read(&self, name: &str) -> ElementFile {
        parse_markdown_document(name, &self.text(name), DateTime::new("2026-01-01T00:00:00Z").unwrap())
            .unwrap()
            .element
    }

    fn row(&self, name: &str) -> IndexedElement {
        index::get_element(&self.conn, name).unwrap().unwrap()
    }

    fn exists(&self, name: &str) -> bool {
        self.vault.root().join(name).exists()
    }
}

/// The two forms of one note: the file in the property, the file embedded.
fn both_forms() -> [(&'static str, &'static str, &'static str, PrimaryMediaOrigin); 2] {
    [
        ("file: \"[[photo.png]]\"\n", "", "frontmatter_file", PrimaryMediaOrigin::Property),
        ("", "![[photo.png]]\n", "body_embed", PrimaryMediaOrigin::Body),
    ]
}

// ── МТ-Т11: the actions on the media of an element ──────────────────────────

/// МТ2.5: removing the media from an element removes the embed of a note in
/// the current form; the element stays, empty, as after `file` is removed.
#[test]
fn removing_the_media_from_an_element_empties_it_in_both_forms() {
    for (properties, body, reference_kind, origin) in both_forms() {
        let space = Space::new();
        space.file("photo.png").note("Photo", properties, body).index();
        assert_eq!(space.row("Photo").media_file_origin, Some(origin));

        let result = remove_media_asset_from_element_inner(
            &space.state,
            &space.conn,
            &space.vault,
            "photo.png".to_string(),
            "Photo".to_string(),
            reference_kind.to_string(),
            (origin == PrimaryMediaOrigin::Body).then_some(0),
        )
        .unwrap();

        assert_eq!(result.affected_slugs, ["Photo"]);
        assert!(space.exists("photo.png"), "the file stays in the space");
        assert_eq!(space.text("Photo"), "---\nsaved_at: 2026-11-30T10:00:00\n---\n", "{reference_kind}");
        let row = space.row("Photo");
        assert_eq!((row.media_file, row.media_file_origin), (None, None));
        assert_eq!(row.element_kind, ElementKind::Article);
    }
}

/// МТ2.5, МТ2.9: the occurrence of an embed is its place among every `![` of
/// the text, and a YouTube video line is one of them. The picture under a
/// line is occurrence 1; occurrence 0 is the line, which shows no file.
#[test]
fn the_embed_under_a_youtube_line_is_the_second_occurrence() {
    let line = "![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)";
    let space = Space::new();
    space
        .file("photo.png")
        .note("Photo", "", &format!("{line}\n\n![[photo.png]]\n"))
        .index();
    let row = space.row("Photo");
    assert_eq!(row.media_file.as_deref(), Some("photo.png"));
    assert_eq!(row.media_file_origin, Some(PrimaryMediaOrigin::Body));
    let remove = |occurrence: usize| {
        remove_media_asset_from_element_inner(
            &space.state,
            &space.conn,
            &space.vault,
            "photo.png".to_string(),
            "Photo".to_string(),
            "body_embed".to_string(),
            Some(occurrence),
        )
    };

    // The line is no embed of the file: nothing is removed.
    assert!(matches!(remove(0), Err(MediaAssetActionError::InvalidMediaRef { .. })));
    assert_eq!(space.body("Photo"), format!("{line}\n\n![[photo.png]]\n"));

    remove(1).unwrap();

    assert_eq!(space.body("Photo").trim_end(), line);
    assert!(space.exists("photo.png"));
    assert_eq!(space.row("Photo").media_file, None);
}

/// Renaming and deleting the file of such a note act on its embed and leave
/// the line of the video where it stands.
#[test]
fn renaming_and_deleting_the_file_under_a_youtube_line_keep_the_line() {
    let line = "![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)";
    let space = Space::new();
    space
        .file("photo.png")
        .note("Photo", "", &format!("{line}\n\n![[photo.png]]\n"))
        .index();

    rename_media_asset_inner(&space.state, &space.conn, &space.vault, "photo.png".to_string(), "renamed".to_string())
        .unwrap();
    assert_eq!(space.body("Photo"), format!("{line}\n\n![[renamed.png]]\n"));
    assert_eq!(space.row("Photo").media_file.as_deref(), Some("renamed.png"));

    let plan = prepare_delete_media_asset_inner(&space.conn, &space.vault, "renamed.png".to_string()).unwrap();
    assert_eq!(plan.referenced_by[0].reference_kinds, ["body_embed", "primary_media"]);
    delete_media_asset_inner(&space.state, &space.conn, &space.vault, "renamed.png".to_string()).unwrap();
    assert_eq!(space.body("Photo").trim_end(), line);
    assert!(!space.exists("renamed.png"));
}

#[test]
fn deleting_the_media_file_empties_the_element_in_both_forms() {
    for (properties, body, reference_kind, _) in both_forms() {
        let space = Space::new();
        space.file("photo.png").note("Photo", properties, body).index();

        // The plan names the file as the main media of the element in both
        // forms, beside where the note names it.
        let plan = prepare_delete_media_asset_inner(&space.conn, &space.vault, "photo.png".to_string()).unwrap();
        assert_eq!(plan.referenced_by.len(), 1);
        let mut kinds = vec![reference_kind, "primary_media"];
        kinds.sort_unstable();
        assert_eq!(plan.referenced_by[0].reference_kinds, kinds);

        delete_media_asset_inner(&space.state, &space.conn, &space.vault, "photo.png".to_string()).unwrap();

        assert!(!space.exists("photo.png"));
        assert_eq!(space.text("Photo"), "---\nsaved_at: 2026-11-30T10:00:00\n---\n", "{reference_kind}");
        assert_eq!(space.row("Photo").media_file, None);
    }
}

#[test]
fn renaming_the_media_file_keeps_it_the_file_of_the_element_in_both_forms() {
    for (properties, body, _, origin) in both_forms() {
        let space = Space::new();
        space.file("photo.png").note("Photo", properties, body).index();

        let result = rename_media_asset_inner(
            &space.state,
            &space.conn,
            &space.vault,
            "photo.png".to_string(),
            "renamed".to_string(),
        )
        .unwrap();

        assert_eq!(result.new_media_ref.as_deref(), Some("renamed.png"));
        assert!(space.exists("renamed.png") && !space.exists("photo.png"));
        let primary = primary_media(&space.read("Photo")).unwrap();
        assert_eq!((primary.reference.as_str(), primary.origin), ("renamed.png", origin));
        let row = space.row("Photo");
        assert_eq!(row.media_file.as_deref(), Some("renamed.png"));
        assert_eq!(row.media_file_origin, Some(origin));
    }
}

/// Deleting an element offers its media file the same way in both forms:
/// the file named after the element goes with it.
#[test]
fn the_delete_plan_of_an_element_is_the_same_in_both_forms() {
    let plans: Vec<_> = both_forms()
        .into_iter()
        .map(|(properties, body, _, _)| {
            let space = Space::new();
            space
                .file("Photo.png")
                .note("Photo", &properties.replace("photo.png", "Photo.png"), &body.replace("photo.png", "Photo.png"))
                .index();
            let from_index = build_delete_element_plan_from_index(&space.conn, &space.vault, "Photo").unwrap();
            let from_disk = build_delete_element_plan(&space.conn, &space.vault, "Photo").unwrap();
            let summary = |plan: &DeleteElementPlan| {
                (
                    plan.unused_media
                        .iter()
                        .map(|media| (media.path.clone(), media.slug_owned_primary))
                        .collect::<Vec<_>>(),
                    plan.shared_media.len(),
                )
            };
            assert_eq!(summary(&from_index), summary(&from_disk));
            summary(&from_index)
        })
        .collect();
    assert_eq!(plans[0], (vec![("Photo.png".to_string(), true)], 0));
    assert_eq!(plans[0], plans[1]);
}

#[test]
fn deleting_an_element_with_its_media_takes_the_file_in_both_forms() {
    for (properties, body, _, _) in both_forms() {
        let space = Space::new();
        space.file("photo.png").note("Photo", properties, body).index();

        let outcome =
            delete_element_inner(Some(&space.state), &space.conn, &space.vault, "Photo", Some(true), None).unwrap();

        assert!(outcome.removed);
        assert!(!space.exists("photo.png"));
        assert!(!space.vault.element_path("Photo").exists());
    }
}

/// Another element that shows the same file in its text keeps it, whichever
/// form the deleted note has.
#[test]
fn the_file_of_an_element_another_note_shows_stays_in_both_forms() {
    for (properties, body, _, _) in both_forms() {
        let space = Space::new();
        space
            .file("photo.png")
            .note("Photo", properties, body)
            .note("Other", "", "Look.\n\n![[photo.png]]\n")
            .index();
        let plan = build_delete_element_plan_from_index(&space.conn, &space.vault, "Photo").unwrap();
        assert!(plan.unused_media.is_empty());
        assert_eq!(plan.shared_media[0].referenced_by, ["Other"]);
    }
}

#[test]
fn renaming_an_element_renames_its_media_file_in_both_forms() {
    for (properties, body, _, origin) in both_forms() {
        let space = Space::new();
        space
            .file("Old.png")
            .note("Old", &properties.replace("photo.png", "Old.png"), &body.replace("photo.png", "Old.png"))
            .index();

        rename_element_file_inner(Some(&space.state), &space.conn, &space.vault, "Old", "New").unwrap();

        assert!(space.exists("New.png") && !space.exists("Old.png"));
        let primary = primary_media(&space.read("New")).unwrap();
        assert_eq!((primary.reference.as_str(), primary.origin), ("New.png", origin));
        assert_eq!(space.row("New").media_file.as_deref(), Some("New.png"));
    }
}

/// A merged section shows the file of its element once, whichever form the
/// source has (SPEC_ELEMENT_MERGE.md, «Source Element Content Mapping»).
#[test]
fn a_merge_embeds_the_file_of_each_source_once_in_both_forms() {
    let bodies: Vec<String> = both_forms()
        .into_iter()
        .map(|(properties, body, _, _)| {
            let space = Space::new();
            space
                .file("photo.png")
                .note("Photo", properties, body)
                .note("Words", "", "Some words.\n")
                .index();
            let mutation = merge_elements_inner(
                Some(&space.state),
                &space.conn,
                &space.vault,
                vec!["Photo".to_string(), "Words".to_string()],
            )
            .unwrap();
            let merged = space.body(&mutation.result.merged_slug);
            assert_eq!(merged.matches("photo.png").count(), 1, "{merged}");
            assert!(space.exists("photo.png"));
            merged
        })
        .collect();
    assert_eq!(bodies[0].trim_end(), "![[photo.png]]\n\n---\n\nSome words.");
    assert_eq!(bodies[0].trim_end(), bodies[1].trim_end());
}

// ── МТ-Т15: the covers of the videos of the text are files of the element ───

fn cover(note: &str, video: &str) -> String {
    format!("{note} (poster {video}).jpg")
}

fn article_with_two_videos(space: &Space) {
    space
        .file(&cover("Article", FIRST_VIDEO))
        .file(&cover("Article", SECOND_VIDEO))
        .note(
            "Article",
            &format!(
                "url: https://example.com/post\nMine Video Covers:\n  - \"[[{}]]\"\n  - \"[[{}]]\"\n",
                cover("Article", FIRST_VIDEO),
                cover("Article", SECOND_VIDEO)
            ),
            &format!(
                "# Article\n\nText\n\n![](https://www.youtube.com/watch?v={FIRST_VIDEO})\n\n![](https://www.youtube.com/watch?v={SECOND_VIDEO})\n"
            ),
        );
}

#[test]
fn renaming_an_element_renames_its_covers_and_keeps_their_videos() {
    let space = Space::new();
    article_with_two_videos(&space);
    // A second file of one name carries ` (2)` after the video.
    let numbered = format!("Article (poster {SECOND_VIDEO}) (2).jpg");
    std::fs::rename(space.vault.root().join(cover("Article", SECOND_VIDEO)), space.vault.root().join(&numbered)).unwrap();
    let text = space.text("Article").replace(&cover("Article", SECOND_VIDEO), &numbered);
    std::fs::write(space.vault.element_path("Article"), text).unwrap();
    space.index();

    rename_element_file_inner(Some(&space.state), &space.conn, &space.vault, "Article", "Essay").unwrap();

    let renamed_numbered = format!("Essay (poster {SECOND_VIDEO}) (2).jpg");
    assert!(space.exists(&cover("Essay", FIRST_VIDEO)));
    assert!(space.exists(&renamed_numbered));
    assert!(!space.exists(&cover("Article", FIRST_VIDEO)) && !space.exists(&numbered));
    assert_eq!(
        space.read("Essay").frontmatter.video_covers,
        [cover("Essay", FIRST_VIDEO), renamed_numbered.clone()]
    );
    assert_eq!(
        space.row("Essay").video_covers,
        BTreeMap::from([
            (FIRST_VIDEO.to_string(), cover("Essay", FIRST_VIDEO)),
            (SECOND_VIDEO.to_string(), renamed_numbered),
        ])
    );
}

#[test]
fn renaming_a_cover_file_rewrites_its_entry() {
    let space = Space::new();
    article_with_two_videos(&space);
    space.index();

    rename_media_asset_inner(
        &space.state,
        &space.conn,
        &space.vault,
        cover("Article", FIRST_VIDEO),
        format!("Renamed (poster {FIRST_VIDEO})"),
    )
    .unwrap();

    assert_eq!(
        space.read("Article").frontmatter.video_covers,
        [cover("Renamed", FIRST_VIDEO), cover("Article", SECOND_VIDEO)]
    );
    assert_eq!(
        space.row("Article").video_covers.get(FIRST_VIDEO).map(String::as_str),
        Some(cover("Renamed", FIRST_VIDEO).as_str())
    );
}

/// A cover goes with its element unless another element names it, as the
/// cover in `thumbnail` does.
#[test]
fn deleting_an_element_takes_its_covers_unless_another_element_names_them() {
    let space = Space::new();
    article_with_two_videos(&space);
    space
        .note(
            "Other",
            &format!("Mine Video Covers:\n  - \"[[{}]]\"\n", cover("Article", SECOND_VIDEO)),
            "Words.\n",
        )
        .index();

    let plan = build_delete_element_plan_from_index(&space.conn, &space.vault, "Article").unwrap();
    assert_eq!(
        plan.unused_media.iter().map(|media| media.path.as_str()).collect::<Vec<_>>(),
        [cover("Article", FIRST_VIDEO)]
    );
    assert_eq!(plan.shared_media.len(), 1);
    assert_eq!(plan.shared_media[0].path, cover("Article", SECOND_VIDEO));
    assert_eq!(plan.shared_media[0].referenced_by, ["Other"]);

    delete_element_inner(Some(&space.state), &space.conn, &space.vault, "Article", Some(true), None).unwrap();

    assert!(!space.exists(&cover("Article", FIRST_VIDEO)));
    assert!(space.exists(&cover("Article", SECOND_VIDEO)));
}

/// Deleting the file of a cover removes its entry and leaves the lines of
/// the text alone.
#[test]
fn deleting_a_cover_file_removes_its_entry() {
    let space = Space::new();
    article_with_two_videos(&space);
    space.index();
    let body = space.body("Article");

    delete_media_asset_inner(&space.state, &space.conn, &space.vault, cover("Article", FIRST_VIDEO)).unwrap();

    assert_eq!(space.read("Article").frontmatter.video_covers, [cover("Article", SECOND_VIDEO)]);
    assert_eq!(space.body("Article"), body);
}

fn film(space: &Space, name: &str, video: &str, body: &str) {
    space.file(&format!("{name}.jpg")).note(
        name,
        &format!("url: https://www.youtube.com/watch?v={video}\nthumbnail: {name}.jpg\n"),
        body,
    );
}

fn merge(space: &Space, names: &[&str]) -> (String, ElementFile) {
    let mutation = merge_elements_inner(
        Some(&space.state),
        &space.conn,
        &space.vault,
        names.iter().map(|name| (*name).to_string()).collect(),
    )
    .unwrap();
    let slug = mutation.result.merged_slug.clone();
    let element = space.read(&slug);
    (slug, element)
}

/// МТ11.5, «Слияние»: the covers of every merged element stand in one list,
/// the cover of an element saved from YouTube among them under a name that
/// says its video, and each section shows its video by a line, not by a
/// picture of its cover.
#[test]
fn a_merge_of_an_article_with_videos_and_two_youtube_notes_keeps_every_cover_with_its_video() {
    let space = Space::new();
    article_with_two_videos(&space);
    let third = "aaaaaaaaaaa";
    let fourth = "bbbbbbbbbbb";
    // A note of the earlier form: no line of its video in the text.
    film(&space, "First film", third, "# First film\n\n**0:04** · words\n");
    // A note that shows its video already.
    film(
        &space,
        "Second film",
        fourth,
        &format!("# Second film\n\n![](https://www.youtube.com/watch?v={fourth})\n\nwords\n"),
    );
    space.index();

    let (slug, merged) = merge(&space, &["Article", "First film", "Second film"]);

    // The first cover in merge order is the cover of the merged element; its
    // file says its video now, so the line of that video finds it.
    let first_film_cover = cover(&slug, third);
    let second_film_cover = cover(&slug, fourth);
    assert_eq!(merged.frontmatter.url.as_deref(), Some("https://example.com/post"));
    assert_eq!(merged.frontmatter.thumbnail.as_deref(), Some(first_film_cover.as_str()));
    assert_eq!(
        merged.frontmatter.video_covers,
        [
            cover("Article", FIRST_VIDEO),
            cover("Article", SECOND_VIDEO),
            first_film_cover.clone(),
            second_film_cover.clone(),
        ]
    );
    for name in [&first_film_cover, &second_film_cover] {
        assert!(space.exists(name), "{name}");
    }
    assert!(!space.exists("First film.jpg") && !space.exists("Second film.jpg"));
    // The covers of the article keep their names.
    assert!(space.exists(&cover("Article", FIRST_VIDEO)));

    // Every video is shown by its line, once for the note that had one, and
    // no cover is embedded as a picture.
    let line = |video: &str| format!("![](https://www.youtube.com/watch?v={video})");
    for video in [FIRST_VIDEO, SECOND_VIDEO, third, fourth] {
        assert_eq!(merged.body.matches(&line(video)).count(), 1, "{video}\n{}", merged.body);
    }
    assert!(merged.body.contains(&format!("# First film\n\n{}\n\n**0:04** · words", line(third))), "{}", merged.body);
    assert!(!merged.body.contains("![["), "{}", merged.body);

    // The row pairs each video with its cover.
    assert_eq!(
        space.row(&slug).video_covers,
        BTreeMap::from([
            (FIRST_VIDEO.to_string(), cover("Article", FIRST_VIDEO)),
            (SECOND_VIDEO.to_string(), cover("Article", SECOND_VIDEO)),
            (third.to_string(), first_film_cover),
            (fourth.to_string(), second_film_cover),
        ])
    );
}

/// The cover of the element whose address the merged element takes stays its
/// `thumbnail` under its own name: the two are paired as in a note saved from
/// YouTube.
#[test]
fn the_cover_of_the_video_the_merged_element_is_addressed_by_stays_its_thumbnail() {
    let space = Space::new();
    film(&space, "Film", FIRST_VIDEO, "# Film\n\nwords\n");
    space.note("Words", "", "More words.\n").index();

    let (_, merged) = merge(&space, &["Film", "Words"]);

    assert_eq!(
        merged.frontmatter.url.as_deref(),
        Some(format!("https://www.youtube.com/watch?v={FIRST_VIDEO}").as_str())
    );
    assert_eq!(merged.frontmatter.thumbnail.as_deref(), Some("Film.jpg"));
    assert!(merged.frontmatter.video_covers.is_empty());
    assert!(space.exists("Film.jpg"));
    assert_eq!(merged.body.matches(&format!("![](https://www.youtube.com/watch?v={FIRST_VIDEO})")).count(), 1);
}

/// One video, one entry: the first in merge order. A cover another note
/// names keeps its name.
#[test]
fn a_merge_lists_one_cover_for_a_video_and_leaves_a_shared_cover_its_name() {
    let space = Space::new();
    space.note("Words", "url: https://example.com/a\n", "Words.\n");
    film(&space, "Film", FIRST_VIDEO, "# Film\n\nwords\n");
    film(&space, "Film again", FIRST_VIDEO, "# Film again\n\nwords\n");
    film(&space, "Shared", SECOND_VIDEO, "# Shared\n\nwords\n");
    space.note("Outside", "", "A still: ![[Shared.jpg]]\n").index();

    let (slug, merged) = merge(&space, &["Words", "Film", "Film again", "Shared"]);

    assert_eq!(merged.frontmatter.video_covers, [cover(&slug, FIRST_VIDEO), "Shared.jpg".to_string()]);
    assert!(space.exists(&cover(&slug, FIRST_VIDEO)));
    // The second cover of the same video is not listed and keeps its name.
    assert!(space.exists("Film again.jpg"));
    assert!(space.exists("Shared.jpg"));
    assert_eq!(space.body("Outside"), "A still: ![[Shared.jpg]]\n");
    assert_eq!(
        space.row(&slug).video_covers,
        BTreeMap::from([(FIRST_VIDEO.to_string(), cover(&slug, FIRST_VIDEO))])
    );
}
