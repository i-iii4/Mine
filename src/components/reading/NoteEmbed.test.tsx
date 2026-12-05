import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getElement, resolveNoteLink } from "@/lib/commands";
import { indexedElement } from "@/test/elements";
import { NOTE_EMBED_WIDTH_PX, NoteEmbed, NoteEmbedLookups } from "./NoteEmbed";

vi.mock("@/lib/commands", () => ({ getElement: vi.fn(), resolveNoteLink: vi.fn() }));
vi.mock("@/lib/appLog", () => ({ logFailure: vi.fn() }));
vi.mock("@/components/FeedElement", () => ({
  ReadOnlyElementPreview: ({ element, width, shadow }: { element: { slug: string; body: string }; width: number; shadow: string }) => (
    <div data-test-element={element.slug} data-width={width} data-shadow={shadow}>{element.slug}</div>
  ),
}));

const SOURCE = "Elements/Source";
const notes: Record<string, string> = { Peer: "Elements/Peer", Source: SOURCE, Ring: "Elements/Ring" };

const openNote = vi.fn();

function embed(lookups: NoteEmbedLookups, target: string, label: string | null = null, fragment: string | null = null) {
  return (
    <NoteEmbed
      lookups={lookups}
      target={target}
      fragment={fragment}
      label={label}
      sourceSlug={SOURCE}
      vaultPath="/vault"
      thumbsRootPath="/thumbs"
      onOpenNote={openNote}
    />
  );
}

beforeEach(() => {
  openNote.mockReset();
  vi.mocked(resolveNoteLink).mockReset().mockImplementation(async (_source, target) => notes[target] ?? null);
  vi.mocked(getElement).mockReset().mockImplementation(async (slug) => indexedElement({ slug, body: `![[${slug === "Elements/Ring" ? "Source" : "Ring"}]]` }));
});

// SPEC_READING_MODE.md, Ч11.
describe("NoteEmbed", () => {
  it("takes no room until its lookup answers, then shows the note's element 240 wide without a shadow", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(embed(lookups, "Peer"));
    expect(container.querySelector("[data-note-embed]")).toBeNull();
    await waitFor(() => expect(container.querySelector("[data-test-element='Elements/Peer']")).not.toBeNull());
    expect(container.querySelector("[data-test-element]")).toHaveAttribute("data-width", String(NOTE_EMBED_WIDTH_PX));
    expect(container.querySelector("[data-test-element]")).toHaveAttribute("data-shadow", "none");
    expect(resolveNoteLink).toHaveBeenCalledWith(SOURCE, "Peer");
  });

  it("shows a missing note as one quiet line with its name or caption", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(<>{embed(lookups, "Gone")}{embed(lookups, "Lost", "A caption")}</>);
    await waitFor(() => expect(container.querySelectorAll("[data-note-embed='missing']")).toHaveLength(2));
    const [gone, lost] = container.querySelectorAll("[data-note-embed='missing']");
    expect(gone).toHaveTextContent("Gone");
    expect(gone).toHaveAttribute("title", "No note named “Gone”");
    expect(gone).toHaveClass("text-muted-foreground");
    expect(lost).toHaveTextContent("A caption");
    expect(getElement).not.toHaveBeenCalled();
  });

  it("shows a note embedding itself and a ring of two as one element each, never unfolding", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(<>{embed(lookups, "Source")}{embed(lookups, "Ring")}</>);
    await waitFor(() => expect(container.querySelectorAll("[data-test-element]")).toHaveLength(2));
    expect([...container.querySelectorAll("[data-test-element]")].map((node) => node.getAttribute("data-test-element"))).toEqual([SOURCE, "Elements/Ring"]);
    expect(resolveNoteLink).toHaveBeenCalledTimes(2);
  });

  it("looks a target written several times up once, all in one pass", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(<>{embed(lookups, "Peer")}{embed(lookups, "Peer")}{embed(lookups, "Source")}</>);
    await waitFor(() => expect(container.querySelectorAll("[data-test-element]")).toHaveLength(3));
    expect(vi.mocked(resolveNoteLink).mock.calls.map((call) => call[1])).toEqual(["Peer", "Source"]);
    await lookups.settled();
  });

  it("looks targets up again on vault-refreshed and changes the embed", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(embed(lookups, "Peer"));
    await waitFor(() => expect(container.querySelector("[data-test-element]")).not.toBeNull());
    vi.mocked(resolveNoteLink).mockResolvedValue(null);
    await act(async () => {
      lookups.refresh();
      await lookups.settled();
    });
    expect(container.querySelector("[data-note-embed='missing']")).not.toBeNull();
  });

  it("settles when every lookup has answered", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    let answer: (slug: string | null) => void = () => undefined;
    vi.mocked(resolveNoteLink).mockReturnValueOnce(new Promise((done) => { answer = done; }));
    render(embed(lookups, "Peer"));
    let settled = false;
    await act(async () => { await Promise.resolve(); });
    void lookups.settled().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await act(async () => {
      answer(null);
      await lookups.settled();
    });
    expect(settled).toBe(true);
  });

  // Ч11.7 and Ч11.8, the user's decision of 18.10.2026 on В2.
  it("opens the note by a click, as a row of Related notes does", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    render(embed(lookups, "Peer"));
    const open = await screen.findByRole("button", { name: "Open Peer.md" });
    expect(open).toHaveAttribute("type", "button");
    expect(open).toHaveAttribute("data-note-embed-open");
    expect(open).toHaveClass("cursor-default");
    fireEvent.click(open);
    expect(openNote).toHaveBeenCalledWith("Elements/Peer", "here");
  });

  it("is in the Tab order and opens by Enter and Space", async () => {
    const user = userEvent.setup();
    const lookups = new NoteEmbedLookups(SOURCE);
    render(embed(lookups, "Peer"));
    const open = await screen.findByRole("button", { name: "Open Peer.md" });
    await user.tab();
    expect(open).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(openNote).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(openNote).toHaveBeenCalledTimes(2);
  });

  it("opens the note at the heading or the Markdown block after its #", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    render(<>{embed(lookups, "Peer", null, "Plan#Steps")}{embed(lookups, "Ring", null, "^c0ffee")}</>);
    const [heading, markdownBlockNode] = await screen.findAllByRole("button");
    fireEvent.click(heading!);
    fireEvent.click(markdownBlockNode!);
    expect(openNote.mock.calls).toEqual([["Elements/Peer#Plan#Steps", "here"], ["Elements/Ring#^c0ffee", "here"]]);
    expect(resolveNoteLink).toHaveBeenCalledWith(SOURCE, "Peer");
  });

  it("does not press a note embedding itself, nor a missing one", async () => {
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(<>{embed(lookups, "Source")}{embed(lookups, "Gone")}</>);
    await waitFor(() => expect(container.querySelector("[data-test-element='Elements/Source']")).not.toBeNull());
    await waitFor(() => expect(container.querySelector("[data-note-embed='missing']")).not.toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("treats a lookup that failed as a missing note and logs it", async () => {
    vi.mocked(resolveNoteLink).mockRejectedValue(new Error("index busy"));
    const lookups = new NoteEmbedLookups(SOURCE);
    const { container } = render(embed(lookups, "Peer"));
    await waitFor(() => expect(container.querySelector("[data-note-embed='missing']")).not.toBeNull());
  });
});
