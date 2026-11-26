import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DetailMotionGateContext, type DetailMotionGate } from "@/components/detailMotionGate";
import type { ElementAssociationGroup, ElementAssociations } from "@/types";
import { useElementAssociations } from "./useElementAssociations";

const commands = vi.hoisted(() => ({
  listElementAssociations: vi.fn<(slug: string, exclude: string[]) => Promise<ElementAssociations>>(),
}));

vi.mock("@/lib/commands", () => ({
  listElementAssociations: commands.listElementAssociations,
}));

const GROUP: ElementAssociationGroup = { kind: "site", label: "example.com", elements: [] };

function answer(slug: string, generation: number, groups: ElementAssociationGroup[] = [GROUP]): ElementAssociations {
  return { slug, generation, groups };
}

/** A window that holds every update until it rests (SPEC_ELEMENT_PEEK.md, О12). */
function movingWindow() {
  const held: (() => void)[] = [];
  const gate: DetailMotionGate = {
    defer: (update) => { held.push(update); },
    track: (work) => work,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <DetailMotionGateContext.Provider value={gate}>{children}</DetailMotionGateContext.Provider>
  );
  const rest = () => act(() => { for (const update of held.splice(0)) update(); });
  return { wrapper, rest, held };
}

/// The open element's association groups (SPEC_ELEMENT_ASSOCIATIONS.md, «Загрузка
/// и обновление»), held back while the element's window moves.
describe("useElementAssociations", () => {
  beforeEach(() => {
    commands.listElementAssociations.mockReset();
  });

  it("asks nothing while the Related notes are not known", () => {
    const { result } = renderHook(() => useElementAssociations("element", null));
    expect(commands.listElementAssociations).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
  });

  it("shows the groups as they arrive outside the element's window", async () => {
    commands.listElementAssociations.mockResolvedValue(answer("element", 1));
    const { result } = renderHook(() => useElementAssociations("element", ["related"]));
    await waitFor(() => expect(result.current).toEqual([GROUP]));
    expect(commands.listElementAssociations).toHaveBeenCalledWith("element", ["related"]);
  });

  it("lands the groups once the element's window rests (SPEC_ELEMENT_PEEK.md, О12)", async () => {
    commands.listElementAssociations.mockResolvedValue(answer("element", 1));
    const peek = movingWindow();
    const { result } = renderHook(() => useElementAssociations("element", []), { wrapper: peek.wrapper });
    await waitFor(() => expect(peek.held).toHaveLength(1));
    expect(result.current).toEqual([]);
    peek.rest();
    expect(result.current).toEqual([GROUP]);
  });

  it("keeps the newer answer over an older one, and asks again on vault-refreshed", async () => {
    commands.listElementAssociations.mockResolvedValueOnce(answer("element", 5));
    const { result } = renderHook(() => useElementAssociations("element", []));
    await waitFor(() => expect(result.current).toEqual([GROUP]));

    commands.listElementAssociations.mockResolvedValueOnce(answer("element", 4, []));
    act(() => { window.dispatchEvent(new Event("vault-refreshed")); });
    await waitFor(() => expect(commands.listElementAssociations).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(result.current).toEqual([GROUP]);
  });
});
