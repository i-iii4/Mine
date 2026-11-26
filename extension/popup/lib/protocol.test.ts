import { describe, expect, it, vi } from "vitest";
import { baselineSaveRequest, negotiateSaveProtocol, validateSaveRequest } from "./protocol";
import { fromSaveProtocol1, toSaveProtocol1 } from "./legacyNames";
import { standaloneSave } from "./standalone";

describe("independent save compatibility", () => {
  it("does not dispatch a rejected standalone save to the filesystem owner", async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    try {
      expect(await standaloneSave({ operation_id: "rejected", save_protocol: 3 })).toMatchObject({ terminal_rejected: true, operation_id: "rejected", code: "incompatible_protocol" });
      expect(sendMessage).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it("accepts transition fields absent and rejects mandatory unknown requirements with terminal identity", () => {
    expect(validateSaveRequest({ operation_id: "legacy" })).toBeNull();
    expect(validateSaveRequest({ save_protocol: 1, required_capabilities: ["save_operation_v1"] })).toBeNull();
    expect(validateSaveRequest({ save_protocol: 2, required_capabilities: ["save_operation_v1"] })).toBeNull();
    for (const requirements of [{ save_protocol: 3 }, { required_capabilities: ["future"] }, { required_capabilities: null }]) {
      expect(validateSaveRequest({ operation_id: "save-id", ...requirements })).toMatchObject({ ok: false, terminal_rejected: true, operation_id: "save-id", outcome: "not_committed" });
    }
  });
  const features = ["save_operation_v1", "operation_lookup_v1"];
  // ЭН-Т11 (SPEC_ELEMENT_NAMING.md, ЭН5.3): protocol 2 with a helper that
  // declares it, protocol 1 with a helper that declares only it or no list.
  it("chooses protocol 2 when the helper declares it, across app versions and extra capabilities", () => {
    for (const version of ["0.1.0", "9.2.1"]) {
      expect(negotiateSaveProtocol({ ok: true, version, features: [...features, "future_optional"], save_protocols: [1, 2] })).toBe(2);
    }
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [2] })).toBe(2);
  });
  it("chooses protocol 1 with a helper of protocol 1", () => {
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [1] })).toBe(1);
  });
  it("keeps the transition host with baseline capabilities usable", () => {
    expect(negotiateSaveProtocol({ ok: true, features })).toBe(1);
  });
  it("does not downgrade an explicitly unsupported protocol list", () => {
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [3] })).toBeNull();
    expect(negotiateSaveProtocol({ ok: true, features: [features[0]!], save_protocols: [1] })).toBeNull();
  });
  it("pins protocol and capability requirements without changing source input", () => {
    const payload = { action: "save_element", frontmatter_type: "link", title: "Draft", body: "Source" };
    expect(baselineSaveRequest(payload)).toEqual({ ...payload, save_protocol: 2, required_capabilities: features });
    expect(payload).not.toHaveProperty("save_protocol");
  });
  it("writes a Save for a helper of protocol 1 in its names", () => {
    const payload = { action: "save_element", frontmatter_type: "link", title: "Draft" };
    const old = baselineSaveRequest(payload, 1);
    expect(old).toEqual(toSaveProtocol1({ ...payload, save_protocol: 2, required_capabilities: features }));
    expect(old).toMatchObject({ save_protocol: 1, title: "Draft" });
    expect(old).not.toHaveProperty("frontmatter_type");
    expect(old.action).not.toBe("save_element");
    expect(fromSaveProtocol1(old)).toEqual(baselineSaveRequest(payload));
  });
});
