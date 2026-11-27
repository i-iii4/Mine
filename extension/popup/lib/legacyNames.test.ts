import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import "../../lib/saveProtocol.js";
import {
  fromSaveProtocol1, isSaveAction, SAVE_PROTOCOL_1_ACTIONS, SAVE_PROTOCOL_1_KEYS, toSaveProtocol1,
} from "./legacyNames";

const core = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../mine-core/src/legacy_names.rs"), "utf8");

/** The `(old, new)` pairs of a table of mine-core/src/legacy_names.rs. */
function rustPairs(name: string): Record<string, string> {
  const table = new RegExp(`pub const ${name}: &\\[\\(&str, &str\\)\\] =\\s*&\\[([^;]*)\\];`).exec(core);
  expect(table, name).not.toBeNull();
  return Object.fromEntries([...table![1]!.matchAll(/\("([^"]+)", "([^"]+)"\)/g)].map(([, old, name]) => [name!, old!]));
}

describe("the old names of the clipper (SPEC_ELEMENT_NAMING.md, ЭН5.3, ЭН6)", () => {
  it("are the old names of the core", () => {
    expect(SAVE_PROTOCOL_1_ACTIONS).toEqual(rustPairs("SAVE_PROTOCOL_1_ACTIONS"));
    expect(SAVE_PROTOCOL_1_KEYS).toEqual(rustPairs("SAVE_PROTOCOL_1_KEYS"));
  });

  // ЭН6.3: the transition term ended with part Ч8; the clipper and the
  // core keep no flag of it, and the folder executor speaks protocol 2 only.
  it("keep no transition term", () => {
    expect(core).not.toContain("TRANSITION_OPEN");
    expect(globalThis.MineSaveProtocol.protocols).toEqual([2]);
  });

  it("read a journal record of protocol 1 as protocol 2, and give back its names for the fingerprint", () => {
    const old = { action: "save_block", save_protocol: 1, block_type: "image", title: "A",
      channels: [{ tag: "Art", block_count: 2 }] };
    const now = fromSaveProtocol1(old);
    expect(now).toEqual({ action: "save_element", save_protocol: 2, frontmatter_type: "image", title: "A",
      channels: [{ tag: "Art", element_count: 2 }] });
    expect(toSaveProtocol1(now)).toEqual(old);
  });

  it("leave protocol 2, values and objects of the browser as they are", () => {
    const blob = new Blob(["x"]);
    const now = { action: "save_element", frontmatter_type: "link", slug: "block_type", media: { blob } };
    const read = fromSaveProtocol1(now);
    expect(read).toEqual(now);
    expect(read.media.blob).toBe(blob);
    expect(isSaveAction("save_element")).toBe(true);
    expect(isSaveAction(SAVE_PROTOCOL_1_ACTIONS.save_element)).toBe(false);
    expect(isSaveAction("list_channels")).toBe(false);
  });

  it("let the new name win over the old one in one record", () => {
    expect(fromSaveProtocol1({ block_type: "image", frontmatter_type: "link" })).toEqual({ frontmatter_type: "link" });
  });
});
