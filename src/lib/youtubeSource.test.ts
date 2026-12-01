import { describe, expect, it } from "vitest";
import fixtures from "../../extension/lib/youtubeSource.fixtures.json";
import { parseYoutubeSource, youtubeCoverAddress, youtubeCoverReference } from "./youtubeSource";

describe("YouTube source grammar shared with the clipper and Rust", () => {
  it.each(fixtures)("interprets $url", ({ url, id }) => {
    const source = parseYoutubeSource(url);
    expect(source?.videoId ?? null).toBe(id);
    if (id) {
      expect(source).toEqual({
        provider: "youtube", videoId: id,
        sourceUrl: `https://www.youtube.com/watch?v=${id}`,
        embedUrl: `https://www.youtube.com/embed/${id}`,
        posterUrl: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
      });
    }
  });
});

// SPEC_NOTE_BODY_CONTENT.md, МТ11.5 (МТ-Т15 on the interface's side): which
// picture a video shows before it starts.
describe("the cover of a YouTube video of an element", () => {
  const FILM = "9KDDhAOyv9k";
  const TALK = "dQw4w9WgXcQ";
  const filmUrl = `https://www.youtube.com/watch?v=${FILM}`;

  it("is the cover file saved for the video, before anything else", () => {
    expect(youtubeCoverReference(
      { url: filmUrl, thumbnail: "Media/film.jpg", video_covers: { [FILM]: `Media/Note (poster ${FILM}).jpg` } },
      FILM,
    )).toBe(`Media/Note (poster ${FILM}).jpg`);
  });

  it("is `thumbnail` only for the video the element's `url` names", () => {
    const element = { url: filmUrl, thumbnail: "Media/film.jpg", video_covers: {} };
    expect(youtubeCoverReference(element, FILM)).toBe("Media/film.jpg");
    expect(youtubeCoverReference(element, TALK)).toBe(youtubeCoverAddress(TALK));
    expect(youtubeCoverReference({ ...element, url: `https://youtu.be/${FILM}` }, FILM)).toBe("Media/film.jpg");
    expect(youtubeCoverReference({ ...element, url: "https://example.com/page" }, FILM)).toBe(youtubeCoverAddress(FILM));
  });

  it("is the cover's address on YouTube for a video without a saved cover", () => {
    expect(youtubeCoverAddress(TALK)).toBe(`https://i.ytimg.com/vi/${TALK}/hqdefault.jpg`);
    expect(youtubeCoverReference({ url: null, thumbnail: null, video_covers: {} }, TALK)).toBe(youtubeCoverAddress(TALK));
    // A row read before the covers existed has none.
    expect(youtubeCoverReference({ url: null, thumbnail: null }, TALK)).toBe(youtubeCoverAddress(TALK));
  });

  it("does not take a `thumbnail` kept as a web address for a cover file", () => {
    expect(youtubeCoverReference({ url: filmUrl, thumbnail: "https://example.com/og.jpg", video_covers: {} }, FILM))
      .toBe(youtubeCoverAddress(FILM));
  });
});
