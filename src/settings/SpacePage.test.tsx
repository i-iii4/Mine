import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  deleteOrphanMedia, getVaultWriteLayout, listOrphanMedia, promoteOrphanMedia, setVaultWriteLayout, spaceFolder, spaceStats,
} from "@/lib/commands";
import { open } from "@tauri-apps/plugin-dialog";
import { folderInSpace, NewFilesGroup } from "./NewFilesGroup";
import { SpacePage } from "./SpacePage";
import { UnusedMediaGroup } from "./UnusedMediaGroup";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/commands", () => ({
  getVaultWriteLayout: vi.fn(), setVaultWriteLayout: vi.fn(),
  listOrphanMedia: vi.fn(), promoteOrphanMedia: vi.fn(), deleteOrphanMedia: vi.fn(),
  spaceFolder: vi.fn(), spaceStats: vi.fn(), nameRefusal: vi.fn(() => null),
}));

const layout = { elements: "Elements", media: "Media", collections: "" };
const files = (...names: string[]) => ({
  vault_id: "space",
  orphans: names.map((file_name) => ({ file_name, size_bytes: 2048, modified_secs: 0 })),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getVaultWriteLayout).mockResolvedValue(layout);
});

describe("SpacePage", () => {
  const path = "/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Work";
  const rename = vi.fn<(vaultId: string, name: string) => Promise<void>>();
  const page = () => {
    vi.mocked(spaceStats).mockResolvedValue({ file_count: 3, markdown_count: 1, media_count: 2, total_bytes: 2048, element_count: 1 });
    render(
      <SpacePage
        space={{ path, name: "Work", vault_id: "work", available: true, current: false }}
        isOpen={false}
        onRename={rename}
        onRemove={vi.fn()}
      />,
    );
  };

  it("names the folder as the Finder does, the path itself under the pointer", async () => {
    vi.mocked(spaceFolder).mockResolvedValue("iCloud Drive/Work");
    page();
    await waitFor(() => expect(screen.getByTitle(path)).toHaveTextContent("iCloud Drive/Work"));
    expect(spaceFolder).toHaveBeenCalledWith(path);
  });

  it("renames the space's folder in the row, on Enter and on leaving the field, and keeps it on Escape", async () => {
    vi.mocked(spaceFolder).mockResolvedValue("~/Work");
    rename.mockResolvedValue(undefined);
    page();
    const type = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Rename…" }));
      const field = screen.getByRole("textbox", { name: "Folder name" });
      expect(field).toHaveFocus();
      expect(field).toHaveValue("Work");
      fireEvent.change(field, { target: { value: name } });
      return field;
    };
    fireEvent.keyDown(type("Other"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(rename).not.toHaveBeenCalled();
    fireEvent.keyDown(type("Studio"), { key: "Enter" });
    await waitFor(() => expect(rename).toHaveBeenLastCalledWith("work", "Studio"));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    fireEvent.blur(type("Atelier"));
    await waitFor(() => expect(rename).toHaveBeenLastCalledWith("work", "Atelier"));
    expect(rename).toHaveBeenCalledTimes(2);
  });

  it("says why a name is refused and keeps the field to correct it", async () => {
    vi.mocked(spaceFolder).mockResolvedValue("~/Work");
    rename.mockRejectedValue(new Error("the disk is locked"));
    page();
    fireEvent.click(screen.getByRole("button", { name: "Rename…" }));
    const field = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.change(field, { target: { value: "Studio" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("the disk is locked");
    expect(field).toHaveValue("Studio");
  });

  it("offers no other name to a folder that is not there", () => {
    vi.mocked(spaceFolder).mockResolvedValue("~/Work");
    render(
      <SpacePage
        space={{ path, name: "Work", vault_id: "work", available: false, current: false }}
        isOpen={false}
        onRename={rename}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Rename…" })).toBeNull();
  });

  it("chooses the folders of a space no tab has open, and says how to see its unused files", async () => {
    vi.mocked(spaceFolder).mockResolvedValue("~/Work");
    page();
    expect(await screen.findByRole("button", { name: "Media: Media" })).toBeEnabled();
    expect(getVaultWriteLayout).toHaveBeenCalledWith("work");
    expect(screen.getByRole("region", { name: "Unused media" })).toHaveTextContent("Open this space to see its unused files");
    expect(listOrphanMedia).not.toHaveBeenCalled();
  });

  it("shows the path itself when the Finder's words cannot be had", async () => {
    vi.mocked(spaceFolder).mockRejectedValue(new Error("no home folder"));
    page();
    await waitFor(() => expect(screen.getByTitle(path)).toHaveTextContent(path));
  });
});

describe("NewFilesGroup", () => {
  const press = async (name: string) => {
    render(<NewFilesGroup vaultId="space" folder="/space" />);
    fireEvent.click(await screen.findByRole("button", { name }));
  };

  it("asks the system for a folder and saves it, the others as they were", async () => {
    vi.mocked(open).mockResolvedValue("/space/Files/Pictures");
    vi.mocked(setVaultWriteLayout).mockResolvedValue({ ...layout, media: "Files/Pictures" });
    await press("Media: Media");
    expect(await screen.findByRole("button", { name: "Media: Files/Pictures" })).toBeEnabled();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, defaultPath: "/space" }));
    expect(setVaultWriteLayout).toHaveBeenCalledWith({ ...layout, media: "Files/Pictures" }, "space");
  });

  it("saves nothing when the choice is cancelled or lies outside the space", async () => {
    vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce("/space 2/Media");
    await press("Collections: Space root");
    const button = () => screen.getByRole("button", { name: "Collections: Space root" });
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a folder inside this space");
    expect(setVaultWriteLayout).not.toHaveBeenCalled();
  });

  it("writes a folder from the space's own, whichever way its name is composed", () => {
    expect(folderInSpace("/Users/me/Й", "/Users/me/Й".normalize("NFD") + "/Media")).toBe("Media");
    expect(folderInSpace("/Users/me/Notes", "/Users/me/Notes")).toBe("");
    expect(folderInSpace("/Users/me/Notes", "/Users/me")).toBeNull();
  });
});

describe("UnusedMediaGroup", () => {
  const group = () => render(<UnusedMediaGroup vaultId="space" folder="/space" onChanged={() => {}} />);

  it("is not there for a space with no unused media", async () => {
    vi.mocked(listOrphanMedia).mockResolvedValue(files());
    const { container } = group();
    await waitFor(() => expect(listOrphanMedia).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("selects one, a part and all of the files", async () => {
    vi.mocked(listOrphanMedia).mockResolvedValue(files("a.png", "b.mp4"));
    group();
    const all = await screen.findByRole("checkbox", { name: "Select all unused media" });
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select a.png" }));
    expect(all).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(all);
    expect(all).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select b.mp4" })).toBeChecked();
  });

  it("converts what is selected and reads the list again", async () => {
    vi.mocked(listOrphanMedia).mockResolvedValueOnce(files("a.png", "b.mp4")).mockResolvedValue(files("b.mp4"));
    vi.mocked(promoteOrphanMedia).mockResolvedValue({ created: [], skipped: ["a.png"] });
    group();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select a.png" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert to elements" }));
    expect(await screen.findByText("Converted 0, skipped 1")).toBeInTheDocument();
    expect(promoteOrphanMedia).toHaveBeenCalledWith("space", ["a.png"]);
    expect(screen.queryByText("a.png")).not.toBeInTheDocument();
  });

  it("deletes only after the question, and says why it could not", async () => {
    vi.mocked(listOrphanMedia).mockResolvedValue(files("a.png"));
    vi.mocked(deleteOrphanMedia).mockRejectedValue(new Error("the Trash is full"));
    group();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select a.png" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteOrphanMedia).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /Trash|Delete/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("the Trash is full");
    expect(deleteOrphanMedia).toHaveBeenCalledWith("space", ["a.png"]);
  });
});
