// One baseline validator shared by the widget and browser executor.
(function (root) {
  "use strict";
  const required = Object.freeze(["save_operation_v1", "operation_lookup_v1"]);
  // The save protocols this build carries out: 2, and 1 of an earlier build
  // while the transition term lasts (SPEC_ELEMENT_NAMING.md, ЭН5.3, ЭН6.3).
  // The test of legacyNames.ts holds this list to its TRANSITION_OPEN.
  const protocols = Object.freeze([1, 2]);
  /**
   * @param {import("./saveProtocol.types").SaveProtocolRequest} request
   * @returns {import("./saveProtocol.types").SaveProtocolRejection | null}
   */
  function validate(request) {
    const capabilities = request.required_capabilities;
    if ((request.save_protocol !== undefined && !protocols.includes(/** @type {number} */ (request.save_protocol)))
        || (capabilities !== undefined && (!Array.isArray(capabilities)
          || !capabilities.every(value => typeof value === "string" && required.includes(value))))) {
      return { ok: false, code: "incompatible_protocol", outcome: "not_committed", terminal_rejected: true,
        ...(typeof request.operation_id === "string" ? { operation_id: request.operation_id } : {}),
        error: "This save requires an unsupported protocol or capability. Nothing was saved." };
    }
    return null;
  }
  root.MineSaveProtocol = Object.freeze({ validate, required, protocols });
})(globalThis);
