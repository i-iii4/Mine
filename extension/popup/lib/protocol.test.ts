import { describe, expect, it, vi } from "vitest";
import { baselineSaveRequest, negotiateSaveProtocol, validateSaveRequest } from "./protocol";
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
  // ЭН6.3, item 2: the folder executor takes protocol 2 only.
  it("accepts protocol 2 and rejects protocol 1 and unknown requirements with terminal identity", () => {
    expect(validateSaveRequest({ operation_id: "unnamed" })).toBeNull();
    expect(validateSaveRequest({ save_protocol: 2, required_capabilities: ["save_operation_v1"] })).toBeNull();
    for (const requirements of [{ save_protocol: 1 }, { save_protocol: 3 }, { required_capabilities: ["future"] }, { required_capabilities: null }]) {
      expect(validateSaveRequest({ operation_id: "save-id", ...requirements })).toMatchObject({ ok: false, terminal_rejected: true, operation_id: "save-id", outcome: "not_committed" });
    }
  });
  const features = ["save_operation_v1", "operation_lookup_v1"];
  // ЭН-Т11 after part Ч8 (SPEC_ELEMENT_NAMING.md, ЭН5.3, ЭН6.3): protocol 2
  // with a helper that declares it; no protocol with a helper that declares
  // only protocol 1 or no list, which the clipper names as a Mine too old.
  it("chooses protocol 2 when the helper declares it, across app versions and extra capabilities", () => {
    for (const version of ["0.1.0", "9.2.1"]) {
      expect(negotiateSaveProtocol({ ok: true, version, features: [...features, "future_optional"], save_protocols: [1, 2] })).toBe(2);
    }
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [2] })).toBe(2);
  });
  it("shares no protocol with a helper of protocol 1", () => {
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [1] })).toBeNull();
    expect(negotiateSaveProtocol({ ok: true, features })).toBeNull();
  });
  it("does not downgrade an explicitly unsupported protocol list", () => {
    expect(negotiateSaveProtocol({ ok: true, features, save_protocols: [3] })).toBeNull();
    expect(negotiateSaveProtocol({ ok: true, features: [features[0]!], save_protocols: [2] })).toBeNull();
  });
  it("pins protocol and capability requirements without changing source input", () => {
    const payload = { action: "save_element", frontmatter_type: "link", title: "Draft", body: "Source" };
    expect(baselineSaveRequest(payload)).toEqual({ ...payload, save_protocol: 2, required_capabilities: features });
    expect(payload).not.toHaveProperty("save_protocol");
  });
});
