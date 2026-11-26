import type { NativeRequest, NativeResponse } from "./messaging";
import "../../lib/saveProtocol.js";
import { inSaveProtocol, SAVE_PROTOCOL_1, SAVE_PROTOCOL_2, TRANSITION_OPEN } from "./legacyNames";

/** The save protocol of this build (SPEC_ELEMENT_NAMING.md, ЭН5.3). */
export const SAVE_PROTOCOL = SAVE_PROTOCOL_2;
/** The save protocols this build speaks: protocol 1 too while the
 *  transition term lasts, for a helper or a worker of an earlier build. */
export const SAVE_PROTOCOLS: readonly number[] = TRANSITION_OPEN ? [SAVE_PROTOCOL_1, SAVE_PROTOCOL] : [SAVE_PROTOCOL];
const REQUIRED_CAPABILITIES = ["save_operation_v1", "operation_lookup_v1"];

export function validateSaveRequest(request: Record<string, unknown>): NativeResponse | null {
  return (globalThis as unknown as { MineSaveProtocol: { validate: (value: Record<string, unknown>) => NativeResponse | null } }).MineSaveProtocol.validate(request);
}

/** The newest protocol both sides speak, or `null`. A side that declares no
 *  list is a transition helper of protocol 1, which already advertised the
 *  baseline capabilities before adding the list. An explicit list with no
 *  shared protocol must never use that fallback. */
function sharedProtocol(declared: unknown): number | null {
  const theirs = declared === undefined ? [SAVE_PROTOCOL_1] : Array.isArray(declared) ? declared : [];
  return [...SAVE_PROTOCOLS].reverse().find((protocol) => theirs.includes(protocol)) ?? null;
}

/** Agree on the baseline independently of application and extension
 *  versions: protocol 2 with a helper that declares it, protocol 1 with one
 *  that does not (ЭН5.3). */
export function negotiateSaveProtocol(status: NativeResponse): number | null {
  if (!status.ok || !REQUIRED_CAPABILITIES.every(feature => status.features?.includes(feature))) return null;
  return sharedProtocol(status.save_protocols);
}

/** Pin the negotiated protocol and required capabilities into the operation,
 *  in the names of that protocol: the journal keeps the request as it is
 *  sent. */
export function baselineSaveRequest(payload: NativeRequest, protocol = SAVE_PROTOCOL): NativeRequest {
  return inSaveProtocol({ ...payload, save_protocol: protocol, required_capabilities: [...REQUIRED_CAPABILITIES] }, protocol);
}

/** A widget carries its compiled identity even in a tab opened before
 *  update. The answer is the protocol the widget and the worker share: a
 *  worker of an earlier build, which the browser has not reloaded yet,
 *  speaks protocol 1 only. */
export function negotiateWidgetProtocol(): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Mine extension background did not confirm this widget. Reload the page and retry.")), 10_000);
    chrome.runtime.sendMessage({ target: "background", action: "clipperHandshake",
      build_id: import.meta.env.VITE_MINE_BUILD_ID ?? "unbuilt",
      commit: import.meta.env.VITE_MINE_BUILD_COMMIT ?? "unknown",
      save_protocols: [...SAVE_PROTOCOLS], features: REQUIRED_CAPABILITIES, required_capabilities: REQUIRED_CAPABILITIES,
    }, (response: NativeResponse | undefined) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
      const protocol = response ? negotiateSaveProtocol(response) : null;
      if (protocol === null) {
        reject(new Error(response?.error ?? "The Mine widget and extension do not share a save protocol. Nothing was saved."));
        return;
      }
      resolve(protocol);
    });
  });
}
