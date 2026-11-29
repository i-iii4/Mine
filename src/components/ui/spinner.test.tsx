// DESIGN_SYSTEM.md, «Кольцо загрузки»: one ring for every wait with no
// percent, in the app and in the clipper: lucide's LoaderCircle at the 13 px of
// every icon, turning, hidden from a screen reader beside its words.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Spinner } from "./spinner";

/** The page's and the clipper's sources, tests and build output left out. */
function sources(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        if (name !== "dist" && name !== "generated" && name !== "node_modules") walk(path);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        found.push(path);
      }
    }
  };
  walk(root);
  return found;
}

describe("Spinner (DESIGN_SYSTEM.md, «Кольцо загрузки»)", () => {
  it("is lucide's LoaderCircle at 13 px, turning, hidden beside its words", () => {
    const { container } = render(<p>Loading... <Spinner /></p>);
    const ring = container.querySelector("svg")!;
    expect(ring).toHaveClass("lucide-loader-circle", "size-[13px]", "animate-spin");
    expect(ring).toHaveAttribute("aria-hidden", "true");
    // No size, line or colour of its own: the icon rule and the words' colour.
    expect(ring.getAttribute("class")).not.toMatch(/\b(border|text-|stroke-)/);
  });

  it("is the only ring: no other turning mark in the app or the clipper", () => {
    const turning = [...sources("src"), ...sources("extension/popup")]
      .filter((file) => !file.endsWith("components/ui/spinner.tsx"))
      .filter((file) => /\banimate-spin\b|\bLoader(Circle|2)\b/.test(readFileSync(file, "utf8")));
    expect(turning).toEqual([]);
  });
});
