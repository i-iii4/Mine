import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DisplayMenu } from "./DisplayMenu";
import { FeedDisplayMenu } from "./FeedDisplayMenu";
import { ALL_FEED_TEXT_PARTS, feedTextParts, getFeedDisplay, reloadFeedDisplay, showFeedDisplayOf } from "@/lib/feedDisplay";
import { emit } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

describe("Display menu (SPEC_FEED_DISPLAY.md, Д1 to Д3)", () => {
  afterEach(() => {
    window.localStorage.clear();
    showFeedDisplayOf(null);
  });

  async function openMenu() {
    const user = userEvent.setup();
    render(<FeedDisplayMenu />);
    await user.click(screen.getByRole("button", { name: "Display options" }));
    return user;
  }

  function checkedIn(group: string): string[] {
    return within(screen.getByRole("group", { name: group }))
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true")
      .map((item) => item.textContent ?? "");
  }

  it("is the standard chrome icon button with a command menu opening right and down off it (SPEC_MENU_WINDOW.md, МО7)", async () => {
    const user = userEvent.setup();
    render(<FeedDisplayMenu />);
    const trigger = screen.getByRole("button", { name: "Display options" });
    expect(trigger).toHaveAttribute("data-size", "chrome-icon");
    expect(trigger).toHaveAttribute("data-variant", "chrome");
    await user.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu).toHaveAttribute("data-floating-menu", "action");
    expect(menu).toHaveAttribute("data-align", "start");
  });

  it("holds what changes the elements first and the order last, each group marking its choice (Д2)", async () => {
    await openMenu();
    // Each group is named by the caption above it. Spacing and the open
    // element's view are the whole app's and stand in the settings window
    // (user's decision of 29.12.2026).
    const all = screen.getAllByRole("group");
    expect(all.map((group) =>
      document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent,
    )).toEqual(["Text Under Media", "Text Includes", "Sort"]);
    expect(all.map((group) => [...group.querySelectorAll("[role^='menuitem']")].map((item) => item.textContent))).toEqual([
      ["Always", "On Hover"],
      ["Name", "Excerpt", "Author"],
      ["Newest First", "Oldest First"],
    ]);
    expect(checkedIn("Text Under Media")).toEqual(["Always"]);
    expect(checkedIn("Sort")).toEqual(["Newest First"]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(screen.getByRole("menu").lastElementChild).toBe(all[2]);
  });

  it("switches the parts of an element's text with the graph panel's checkboxes, all on by default (Д32)", async () => {
    const user = await openMenu();
    const text = within(screen.getByRole("group", { name: "Text Includes" }));
    const boxes = text.getAllByRole("menuitemcheckbox");
    expect(boxes.map((box) => box.textContent)).toEqual(["Name", "Excerpt", "Author"]);
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
    for (const box of boxes) {
      expect(box).toHaveClass("min-h-row", "px-plate", "text-base");
      expect(box).not.toHaveClass("pl-8");
      expect(box.querySelector("[data-menu-icon-slot] svg")).toHaveClass("size-[13px]");
    }

    await user.click(text.getByRole("menuitemcheckbox", { name: "Name" }));
    expect(getFeedDisplay().text).toBe(feedTextParts({ name: false, headingAndText: true, author: true }));
    expect(JSON.parse(window.localStorage.getItem("mine.feed.text") ?? "null"))
      .toEqual({ name: false, heading_and_text: true, author: true });
    // The panel stays open, the switch off and its slot empty (Д3).
    const name = within(screen.getByRole("group", { name: "Text Includes" })).getByRole("menuitemcheckbox", { name: "Name" });
    expect(name).toHaveAttribute("aria-checked", "false");
    expect(name.querySelector("[data-menu-icon-slot] svg")).toBeNull();
    expect(vi.mocked(emit)).toHaveBeenCalledWith("settings-changed", expect.objectContaining({ key: "mine.feed.text" }));
  });

  it.each(["feed", "graph"] as const)(
    "holds no choice of the sidebar's columns, List spacing or List style in the %s panel (SPEC_FRONTEND.md, «Столбцы и вид List»)",
    async (panel) => {
      // Choices stored before the user's decision of 15.11.2026 change nothing on the root.
      window.localStorage.setItem("mine.sidebar.columns", JSON.stringify({ order: ["count", "previews", "name"], hidden: ["previews"] }));
      window.localStorage.setItem("mine.sidebar.listSpacing", "table");
      window.localStorage.setItem("mine.sidebar.listStyle", "plain");
      const user = userEvent.setup();
      render(<DisplayMenu panel={panel} view={{ groups: [], apply: () => false }} />);
      await user.click(screen.getByRole("button", { name: "Display options" }));
      for (const caption of ["Sidebar columns", "List spacing", "List style", "Sidebar style", "Compact stack edge"]) {
        expect(screen.queryByRole("group", { name: caption })).toBeNull();
      }
      expect(screen.queryByText("Sidebar columns")).toBeNull();
      expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
      // The panel holds nothing of its own.
      expect(screen.queryByRole("separator")).toBeNull();
      expect(screen.queryByRole("group")).toBeNull();
      const root = document.documentElement;
      for (const attribute of root.getAttributeNames()) {
        expect(attribute).not.toMatch(/^data-sidebar-(list-roomy|list-toc|hide-|stack-left)/);
      }
      expect(root.getAttribute("style") ?? "").not.toMatch(/--sidebar-(name-left|guide-|meta-right|(name|previews|count)-(order|lead))/);
    },
  );

  it.each([
    ["elements", "Always"],
    ["media", "On Hover"],
    // The retired presentation, the same at rest (Д31).
    ["media-only", "On Hover"],
  ])("marks the stored presentation %s by its label when it opens (Д10, Д18)", async (stored, label) => {
    window.localStorage.setItem("mine.feed.show", stored);
    reloadFeedDisplay();
    await openMenu();
    expect(checkedIn("Text Under Media")).toEqual([label]);
  });

  it("writes the presentations' labels in one place, the menu's list (Д10)", () => {
    const source = readFileSync("src/components/FeedDisplayMenu.tsx", "utf8");
    for (const label of ["Always", "On Hover"]) {
      expect(source.split(`"${label}"`)).toHaveLength(2);
    }
  });

  it("keeps every row on the menu's text column, the check in the leading icon slot", async () => {
    await openMenu();
    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(item).toHaveClass("min-h-row", "px-plate", "text-base");
      expect(item).not.toHaveClass("pl-8");
      expect(item.firstElementChild).toHaveAttribute("data-menu-icon-slot");
    }
    const newest = screen.getByRole("menuitemradio", { name: "Newest First" });
    expect(newest.querySelector("[data-menu-icon-slot] svg")).toHaveClass("size-[13px]");
    const oldest = screen.getByRole("menuitemradio", { name: "Oldest First" });
    expect(oldest.querySelector("[data-menu-icon-slot] svg")).toBeNull();
  });

  it("applies each choice at once and stays open", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("menuitemradio", { name: "Oldest First" }));
    await user.click(screen.getByRole("menuitemradio", { name: "On Hover" }));

    expect(getFeedDisplay()).toEqual({ sort: "oldest", show: "media", text: ALL_FEED_TEXT_PARTS });
    expect(window.localStorage.getItem("mine.feed.sort")).toBe("oldest");
    expect(window.localStorage.getItem("mine.feed.show")).toBe("media");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(checkedIn("Sort")).toEqual(["Oldest First"]);
    expect(checkedIn("Text Under Media")).toEqual(["On Hover"]);
  });

  it("works from the keyboard and returns focus to the button on Escape", async () => {
    const user = userEvent.setup();
    render(<FeedDisplayMenu />);
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(getFeedDisplay().show).toBe("media");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Display options" });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes on an outside click", async () => {
    const user = await openMenu();
    // Radix disables body pointer events while its modal menu is open;
    // an outside click lands on the document root instead.
    await user.click(document.documentElement);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  /// SPEC_FEED_DISPLAY.md, Д18: a choice is the space's, and reaches its other
  /// tabs with its value (SPEC_DEEP_AUDIT.md, Е6.7).
  it("keeps the choices under the space on the page and tells its other tabs", async () => {
    showFeedDisplayOf("materials");
    const user = await openMenu();
    vi.mocked(emit).mockClear();

    await user.click(screen.getByRole("menuitemradio", { name: "Oldest First" }));
    await user.click(screen.getByRole("menuitemradio", { name: "On Hover" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Author" }));

    expect(emit).toHaveBeenCalledWith("settings-changed", { key: "mine.feed.sort:materials", value: "oldest" });
    expect(emit).toHaveBeenCalledWith("settings-changed", { key: "mine.feed.show:materials", value: "media" });
    expect(emit).toHaveBeenCalledWith("settings-changed", {
      key: "mine.feed.text:materials",
      value: JSON.stringify({ name: true, heading_and_text: true, author: false }),
    });
    expect(window.localStorage.getItem("mine.feed.sort")).toBeNull();
  });
});
