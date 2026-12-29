import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentClip } from "../../lib/agentClip.types";
import { AgentClipContext } from "../lib/agentClip";
import { useAgentClip } from "./useAgentClip";

type Clipper = Parameters<typeof useAgentClip>[0];

const metadata = { url: "https://example.com/a", title: "A page", detectedType: "article", isArticle: true, selection: "" };
const article = { content: "The text of the page", contentMarkdown: "The text of the page", embeddedVideos: [] };
const save = vi.fn(async () => ({ ok: true as const, slug: "Elements/A page", warning: "2 images stayed links.", remoteMedia: null }));
const sent = vi.fn();
const results = () => sent.mock.calls.flatMap(([message]) => message.result ?? []);

/** What the clipper shows once its content is `extraction`; the hook reads no more of it. */
const clipper = (extraction: "loading" | "ready") => ({
  state: "main", metadata, articleData: extraction === "ready" ? article : null, currentType: "content", title: "A page",
  capturing: false, articleExtractionState: extraction, saving: false, saveDownload: null, save, captureAuthor: async () => null,
}) as unknown as Clipper;

function openFor(dryRun: boolean) {
  const agent: AgentClip = { id: 3, type: null, space: "/space", collections: [], area: null, dryRun };
  return renderHook((shown: Clipper) => useAgentClip(shown), {
    initialProps: clipper("loading"),
    wrapper: ({ children }) => <AgentClipContext.Provider value={agent}>{children}</AgentClipContext.Provider>,
  });
}

beforeEach(() => {
  save.mockClear();
  sent.mockClear();
  vi.stubGlobal("chrome", { runtime: { sendMessage: sent }, storage: { local: { get: async () => ({}) } } });
});

it("saves once, when the content is there, and passes on what the window says", async () => {
  const { rerender } = openFor(false);
  expect(save).not.toHaveBeenCalled();
  rerender(clipper("ready"));
  rerender(clipper("ready"));
  await waitFor(() => expect(results()).toHaveLength(1));
  expect(save).toHaveBeenCalledOnce();
  expect(results()[0]).toEqual({ ok: true, slug: "Elements/A page", type: "content", title: "A page", messages: ["2 images stayed links."] });
});

it("shows the clip of a preview and saves nothing", async () => {
  const { rerender } = openFor(true);
  rerender(clipper("ready"));
  await waitFor(() => expect(results()).toHaveLength(1));
  expect(results()[0]).toMatchObject({ ok: true, title: "A page", text: "The text of the page" });
  expect(save).not.toHaveBeenCalled();
});
