import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import "../../lib/saveProtocol.js";
import {
  fromSaveProtocol1, hasSaveProtocol1Names, inSaveProtocol, isSaveAction,
  SAVE_PROTOCOL_1_ACTIONS, SAVE_PROTOCOL_1_KEYS, toSaveProtocol1, TRANSITION_OPEN,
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
    expect(core).toContain(`pub const TRANSITION_OPEN: bool = ${TRANSITION_OPEN};`);
    expect(globalThis.MineSaveProtocol.protocols).toEqual(TRANSITION_OPEN ? [1, 2] : [2]);
  });

  it("read a request of protocol 1 as protocol 2 and write it back unchanged", () => {
    const old = { action: "save_block", save_protocol: 1, block_type: "image", title: "A",
      channels: [{ tag: "Art", block_count: 2 }] };
    const now = fromSaveProtocol1(old);
    expect(now).toEqual({ action: "save_element", save_protocol: 2, frontmatter_type: "image", title: "A",
      channels: [{ tag: "Art", element_count: 2 }] });
    expect(toSaveProtocol1(now)).toEqual(old);
    expect(inSaveProtocol(now, 1)).toEqual(old);
    expect(inSaveProtocol(old, 2)).toEqual(now);
    expect(hasSaveProtocol1Names(old)).toBe(true);
    expect(hasSaveProtocol1Names(now)).toBe(false);
  });

  it("leave protocol 2, values and objects of the browser as they are", () => {
    const blob = new Blob(["x"]);
    const now = { action: "save_element", frontmatter_type: "link", slug: "block_type", media: { blob } };
    const read = fromSaveProtocol1(now);
    expect(read).toEqual(now);
    expect(read.media.blob).toBe(blob);
    expect(isSaveAction("save_element")).toBe(true);
    expect(isSaveAction("save_block")).toBe(TRANSITION_OPEN);
    expect(isSaveAction("list_channels")).toBe(false);
  });

  it("let the new name win over the old one in one record", () => {
    expect(fromSaveProtocol1({ block_type: "image", frontmatter_type: "link" })).toEqual({ frontmatter_type: "link" });
  });
});
