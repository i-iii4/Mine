//! The note a Save writes (SPEC_NOTE_BODY_CONTENT.md): the file of an element
//! stands in the text of its note as an embed (МТ7.1, МТ-Т12), a YouTube
//! video stands there as a line, and the cover of each video of the text is
//! a file of the space named in `Mine Video Covers` (МТ11.6, МТ-Т16).

use super::*;
use mine_lib::domain::element::{derive_element_kind, parse_element, primary_media, ElementKind, PrimaryMediaOrigin};
use mine_lib::domain::vault::VaultWriteLayout;
use tempfile::TempDir;

/// A space with the standard layout.
fn space() -> (TempDir, VaultLayout) {
    let tmp = TempDir::new().unwrap();
    let vault = VaultLayout::with_derived_root(tmp.path().join("space"), tmp.path().join("derived"))
        .with_write_layout(VaultWriteLayout::standard());
    for folder in ["Elements", "Collections", "Media"] {
        std::fs::create_dir_all(vault.root().join(folder)).unwrap();
    }
    (tmp, vault)
}

/// The one answer of a Save.
fn saved(vault: &VaultLayout, request: serde_json::Value) -> serde_json::Value {
    SC0_RESPONSE_CAPTURE.with(|capture| *capture.borrow_mut() = Some(Vec::new()));
    handle_save_element(vault, request);
    let sent = SC0_RESPONSE_CAPTURE.with(|capture| capture.borrow_mut().take().unwrap());
    let mut answers: Vec<serde_json::Value> = sent
        .iter()
        .map(|text| serde_json::from_str(text).unwrap())
        .filter(|answer: &serde_json::Value| answer.get("progress").is_none())
        .collect();
    assert_eq!(answers.len(), 1, "{answers:?}");
    answers.pop().unwrap()
}

/// A real picture, so that its preview is made.
fn png(shade: u8) -> Vec<u8> {
    let picture = image::RgbImage::from_pixel(48, 32, image::Rgb([shade, 120, 200]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

/// A JPEG head and bytes of its own.
fn jpeg(mark: &str) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01];
    bytes.extend_from_slice(mark.as_bytes());
    bytes
}

fn serve_picture(url: &str, content_type: &'static str, body: Vec<u8>) {
    fake_web::serve(url, fake_web::Answer::Bytes { content_type, body });
}

fn note_of(vault: &VaultLayout, response: &serde_json::Value) -> String {
    std::fs::read_to_string(vault.element_path(response["slug"].as_str().unwrap())).unwrap()
}

fn media_names(vault: &VaultLayout) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(vault.media_dir())
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The row of the index for the saved element: its kind, its media file and
/// where the note names that file.
fn index_row(vault: &VaultLayout, slug: &str) -> (String, Option<String>, Option<String>, i64) {
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();
    conn.query_row(
        "SELECT element_kind, media_file, media_file_origin, legacy_format FROM elements WHERE slug = ?1",
        [slug],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .unwrap()
}

fn cover(id: &str, file: &str) -> String {
    format!("https://i.ytimg.com/vi/{id}/{file}")
}

fn line(id: &str) -> String {
    format!("![](https://www.youtube.com/watch?v={id})")
}

// ─── МТ-Т12: the file of an element ─────────────────────────────────────────

/// A picture saved by the real helper: the note names the file in its text,
/// the element is a media element whose primary media is that embed, and the
/// index and the preview are ready when the Save answers.
#[test]
fn a_saved_picture_stands_in_the_text_of_its_note_and_is_indexed_with_its_preview() {
    let (_tmp, vault) = space();
    let picture = "https://cdn.mt12-picture.test/photo.png";
    serve_picture(picture, "image/png", png(10));

    let response = saved(
        &vault,
        serde_json::json!({
            "operation_id": "mt12-picture", "frontmatter_type": "image", "title": "Harvest",
            "url": "https://mt12-picture.test/page", "body": "", "tags": [], "image_url": picture,
            "width": 48, "height": 32,
        }),
    );

    assert_eq!(response["outcome"], "committed", "{response}");
    let slug = response["slug"].as_str().unwrap();
    let note = note_of(&vault, &response);
    assert!(!note.contains("\nfile:"), "{note}");
    assert!(note.ends_with("---\n![[Harvest.png]]\n"), "{note}");
    assert_eq!(media_names(&vault), ["Harvest.png"]);

    let element = parse_element(slug, &note).unwrap();
    assert_eq!(derive_element_kind(&element), ElementKind::Media);
    let primary = primary_media(&element).expect("the embed is the primary media");
    assert_eq!((primary.reference.as_str(), primary.origin), ("Harvest.png", PrimaryMediaOrigin::Body));

    let (kind, media_file, origin, legacy) = index_row(&vault, slug);
    assert_eq!(kind, "media");
    assert_eq!(media_file.as_deref(), Some("Media/Harvest.png"));
    assert_eq!(origin.as_deref(), Some("body"));
    assert_eq!(legacy, 0, "a new note is not queued for conversion");
    assert!(vault.thumb_path(slug).exists(), "the preview is made with the Save");
}

/// A link with a title: the picture of the page under the heading (МТ3.1),
/// the address in `url` only (МТ3.2).
#[test]
fn a_saved_link_has_the_picture_of_its_page_under_the_heading() {
    let (_tmp, vault) = space();
    let picture = "https://cdn.mt12-link.test/og.png";
    serve_picture(picture, "image/png", png(40));

    let response = saved(
        &vault,
        serde_json::json!({
            "operation_id": "mt12-link", "frontmatter_type": "link", "title": "Research",
            "url": "https://mt12-link.test/research", "body": "# Research", "tags": [], "image_url": picture,
        }),
    );

    assert_eq!(response["outcome"], "committed", "{response}");
    let slug = response["slug"].as_str().unwrap();
    let note = note_of(&vault, &response);
    assert!(!note.contains("\nfile:"), "{note}");
    assert!(note.contains("\nurl: https://mt12-link.test/research\n"), "{note}");
    assert!(note.ends_with("---\n# Research\n\n![[Research.png]]\n"), "{note}");
    assert_eq!(note.matches("mt12-link.test").count(), 1, "the address is not written into the text: {note}");

    let (kind, _, _, legacy) = index_row(&vault, slug);
    assert_eq!(kind, "article", "a link with a title reads as before (МТ3.3)");
    assert_eq!(legacy, 0);
    assert!(vault.thumb_path(slug).exists(), "the preview is made with the Save");
}

// ─── МТ-Т16: YouTube videos of a clip ───────────────────────────────────────

const ONE: &str = "dQw4w9WgXcQ";
const TWO: &str = "9KDDhAOyv9k";
const THREE: &str = "E_Mqf-Guuik";

fn article(id: &str, title: &str, body: &str) -> serde_json::Value {
    serde_json::json!({
        "operation_id": id, "frontmatter_type": "article", "title": title,
        "url": format!("https://blog.{id}.test/post"), "body": body, "tags": [],
    })
}

/// An article with three videos, written in three addresses of the grammar:
/// three covers in the media folder named by their videos, the list in the
/// order of the text, every line canonical, and no video named as media that
/// stayed a link.
#[test]
fn an_article_with_three_videos_keeps_three_covers_named_by_their_videos() {
    let (_tmp, vault) = space();
    for id in [ONE, TWO, THREE] {
        serve_picture(&cover(id, "maxresdefault.jpg"), "image/jpeg", jpeg(id));
    }
    let body = format!(
        "Intro.\n\n![](https://youtu.be/{ONE}?t=5)\n\nMiddle.\n\n![clip](https://www.youtube.com/embed/{TWO})\n\n{}\n\n![again](https://www.youtube.com/shorts/{ONE})\n",
        line(THREE)
    );

    let response = saved(&vault, article("mt16-three", "Three Films", &body));

    assert_eq!(response["outcome"], "committed", "{response}");
    assert_eq!(response["remote_media"], serde_json::json!([]), "{response}");
    assert_eq!(
        media_names(&vault),
        [
            format!("Three Films (poster {TWO}).jpg"),
            format!("Three Films (poster {THREE}).jpg"),
            format!("Three Films (poster {ONE}).jpg"),
        ]
    );
    let note = note_of(&vault, &response);
    assert!(
        note.contains(&format!(
            "Mine Video Covers:\n  - \"[[Three Films (poster {ONE}).jpg]]\"\n  - \"[[Three Films (poster {TWO}).jpg]]\"\n  - \"[[Three Films (poster {THREE}).jpg]]\"\n"
        )),
        "{note}"
    );
    assert!(
        note.ends_with(&format!(
            "---\n# Three Films\n\nIntro.\n\n{}\n\nMiddle.\n\n{}\n\n{}\n\n{}\n",
            line(ONE),
            line(TWO),
            line(THREE),
            line(ONE)
        )),
        "{note}"
    );
    assert_eq!(
        std::fs::read(vault.media_dir().join(format!("Three Films (poster {TWO}).jpg"))).unwrap(),
        jpeg(TWO)
    );
    // No page of YouTube was asked for as a file, and no stand-in of a cover that came.
    for id in [ONE, TWO, THREE] {
        for address in [
            format!("https://www.youtube.com/watch?v={id}"),
            format!("https://youtu.be/{id}?t=5"),
            format!("https://www.youtube.com/embed/{id}"),
            cover(id, "hqdefault.jpg"),
        ] {
            assert_eq!((fake_web::gets(&address), fake_web::heads(&address)), (0, 0), "{address}");
        }
    }
    // The covers are files of the element in the index.
    let slug = response["slug"].as_str().unwrap();
    let conn = db::open_or_create(&vault.index_db_path()).unwrap();
    let covers: String = conn
        .query_row("SELECT video_covers FROM elements WHERE slug = ?1", [slug], |row| row.get(0))
        .unwrap();
    for id in [ONE, TWO, THREE] {
        assert!(covers.contains(&format!("Media/Three Films (poster {id}).jpg")), "{covers}");
    }
}

/// A video without the largest cover: the cover every video has is saved
/// under the same name.
#[test]
fn a_video_without_the_largest_cover_takes_the_cover_every_video_has() {
    let (_tmp, vault) = space();
    fake_web::serve(&cover("AAAAAAAAAA1", "maxresdefault.jpg"), fake_web::Answer::Status(404));
    serve_picture(&cover("AAAAAAAAAA1", "hqdefault.jpg"), "image/jpeg", jpeg("every video has it"));

    let response = saved(&vault, article("mt16-fallback", "Fallback", &format!("Text\n\n{}\n", line("AAAAAAAAAA1"))));

    assert_eq!(response["outcome"], "committed", "{response}");
    assert_eq!(response["remote_media"], serde_json::json!([]), "{response}");
    assert_eq!(media_names(&vault), ["Fallback (poster AAAAAAAAAA1).jpg"]);
    assert_eq!(
        std::fs::read(vault.media_dir().join("Fallback (poster AAAAAAAAAA1).jpg")).unwrap(),
        jpeg("every video has it")
    );
    assert!(note_of(&vault, &response).contains("  - \"[[Fallback (poster AAAAAAAAAA1).jpg]]\"\n"));
}

/// The browser's answer about the largest cover is the helper's too: after a
/// `404` it asks nothing there, and the stand-in comes from the browser's
/// upload without a request.
#[test]
fn the_browser_gives_the_stand_in_of_a_cover_it_did_not_get() {
    let (_tmp, vault) = space();
    let (largest, stand_in) = (cover("AAAAAAAAAA2", "maxresdefault.jpg"), cover("AAAAAAAAAA2", "hqdefault.jpg"));
    let upload = clipper_uploads::write_pending_upload(&vault, "hq.jpg", Some("image/jpeg".into()), &jpeg("from the browser"))
        .unwrap()
        .upload_id;
    let mut request = article("mt16-browser", "Browser", &format!("Text\n\n{}\n", line("AAAAAAAAAA2")));
    request["browser_files"] = serde_json::json!([
        { "url": largest, "status": 404 },
        { "url": stand_in, "upload_id": upload, "source": "browser", "final_url": stand_in },
    ]);

    let response = saved(&vault, request);

    assert_eq!(response["outcome"], "committed", "{response}");
    assert_eq!(response["remote_media"], serde_json::json!([]), "{response}");
    assert_eq!(media_names(&vault), ["Browser (poster AAAAAAAAAA2).jpg"]);
    assert_eq!((fake_web::gets(&largest), fake_web::gets(&stand_in)), (0, 0));
}

/// Neither address gives the cover: the note is saved, the video has no
/// entry, the answer names the cover, and the video line is not named.
#[test]
fn a_cover_that_was_not_obtained_does_not_fail_the_save_and_is_named() {
    let (_tmp, vault) = space();
    fake_web::serve(&cover("AAAAAAAAAA3", "maxresdefault.jpg"), fake_web::Answer::Status(404));
    fake_web::serve(&cover("AAAAAAAAAA3", "hqdefault.jpg"), fake_web::Answer::Status(404));
    serve_picture(&cover("AAAAAAAAAA4", "maxresdefault.jpg"), "image/jpeg", jpeg("four"));
    let body = format!("{}\n\nText\n\n{}\n", line("AAAAAAAAAA3"), line("AAAAAAAAAA4"));

    let response = saved(&vault, article("mt16-refused", "Refused", &body));

    assert_eq!(response["outcome"], "committed", "{response}");
    assert_eq!(
        response["remote_media"],
        serde_json::json!([{ "url": cover("AAAAAAAAAA3", "hqdefault.jpg"), "kind": "poster", "reason": "download_failed" }]),
        "{response}"
    );
    assert_eq!(media_names(&vault), ["Refused (poster AAAAAAAAAA4).jpg"]);
    let note = note_of(&vault, &response);
    assert!(note.contains("Mine Video Covers:\n  - \"[[Refused (poster AAAAAAAAAA4).jpg]]\"\nsaved_at"), "{note}");
    assert!(note.contains(&line("AAAAAAAAAA3")), "the video stays in the text: {note}");
}

/// A YouTube page: the line of its video under the heading, the address in
/// `url`, the cover in `thumbnail`, taken at the size every video has when
/// the largest one is missing. Before 01.12.2026 such a video was saved
/// without a cover.
#[test]
fn a_youtube_page_gets_the_line_of_its_video_and_its_cover_by_the_stand_in() {
    let (_tmp, vault) = space();
    let id = "AAAAAAAAAA5";
    fake_web::serve(&cover(id, "maxresdefault.jpg"), fake_web::Answer::Status(404));
    serve_picture(&cover(id, "hqdefault.jpg"), "image/jpeg", jpeg("cover"));

    let response = saved(
        &vault,
        serde_json::json!({
            "operation_id": "mt16-page", "frontmatter_type": "video", "title": "Film",
            "url": format!("https://www.youtube.com/watch?v={id}&t=42s"), "body": "**0:04** · Transcript",
            "tags": [], "image_url": cover(id, "maxresdefault.jpg"), "author": "@studio",
        }),
    );

    assert_eq!(response["outcome"], "committed", "{response}");
    assert!(response["warning"].is_null(), "{response}");
    assert_eq!(response["remote_media"], serde_json::json!([]), "{response}");
    assert_eq!(media_names(&vault), ["Film.jpg"]);
    let note = note_of(&vault, &response);
    assert!(note.contains(&format!("\nurl: https://www.youtube.com/watch?v={id}&t=42s\n")), "{note}");
    assert!(note.contains("\nthumbnail: Film.jpg\n"), "{note}");
    assert!(!note.contains("Mine Video Covers"), "the cover of the page's own video is its thumbnail: {note}");
    assert!(note.ends_with(&format!("---\n# Film\n\n{}\n\n**0:04** · Transcript", line(id))), "{note}");
    let (_, _, _, legacy) = index_row(&vault, response["slug"].as_str().unwrap());
    assert_eq!(legacy, 0, "the note already has the line of its video");
}

/// The plan the helper answers a browser with lists the covers and their
/// stand-ins and no page of YouTube.
#[test]
fn the_plan_lists_the_covers_of_the_videos_and_no_video_line() {
    let plan = plan_page_files_response(&serde_json::json!({
        "document_url": "https://blog.mt16-plan.test/post",
        "body": format!("{}\n\n![p](https://cdn.mt16-plan.test/a.jpg)\n", line(ONE)),
    }));
    assert_eq!(plan["ok"], true, "{plan}");
    let listed: Vec<(String, Option<String>)> = plan["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| (file["url"].as_str().unwrap().to_string(), file["fallback_of"].as_str().map(str::to_string)))
        .collect();
    assert_eq!(
        listed,
        [
            ("https://cdn.mt16-plan.test/a.jpg".to_string(), None),
            (cover(ONE, "maxresdefault.jpg"), None),
            (cover(ONE, "hqdefault.jpg"), Some(cover(ONE, "maxresdefault.jpg"))),
        ]
    );
}
