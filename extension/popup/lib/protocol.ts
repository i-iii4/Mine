import type { NativeRequest, NativeResponse } from "./messaging";
import "../../lib/saveProtocol.js";
import { SAVE_PROTOCOL_2 } from "./legacyNames";

/** The save protocol of this build (SPEC_ELEMENT_NAMING.md, ЭН5.3). */
export const SAVE_PROTOCOL = SAVE_PROTOCOL_2;
/** The save protocols this build speaks: protocol 1 ended with the
 *  transition term (ЭН6.3, part Ч8). */
export const SAVE_PROTOCOLS: readonly number[] = [SAVE_PROTOCOL];
const REQUIRED_CAPABILITIES = ["save_operation_v1", "operation_lookup_v1"];

export function validateSaveRequest(request: Record<string, unknown>): NativeResponse | null {
  return (globalThis as unknown as { MineSaveProtocol: { validate: (value: Record<string, unknown>) => NativeResponse | null } }).MineSaveProtocol.validate(request);
}

/** The newest protocol both sides speak, or `null`. A side that declares no
 *  list is a helper of protocol 1 from before the list, and shares none. */
function sharedProtocol(declared: unknown): number | null {
  const theirs = Array.isArray(declared) ? declared : [];
  return [...SAVE_PROTOCOLS].reverse().find((protocol) => theirs.includes(protocol)) ?? null;
}

/** Agree on the baseline independently of application and extension
 *  versions: protocol 2 with a helper that declares it, none with one that
 *  does not, which the clipper names as a Mine too old for it (ЭН5.3,
 *  ЭН6.3). */
export function negotiateSaveProtocol(status: NativeResponse): number | null {
  if (!status.ok || !REQUIRED_CAPABILITIES.every(feature => status.features?.includes(feature))) return null;
  return sharedProtocol(status.save_protocols);
}

/** Pin the protocol and required capabilities into the operation: the
 *  journal keeps the request as it is sent. */
export function baselineSaveRequest(payload: NativeRequest): NativeRequest {
  return { ...payload, save_protocol: SAVE_PROTOCOL, required_capabilities: [...REQUIRED_CAPABILITIES] };
}

/** A widget carries its compiled identity even in a tab opened before
 *  update. The answer is the protocol the widget and the worker share; a
 *  worker of an earlier build, which the browser has not reloaded yet and
 *  which speaks protocol 1 only, shares none, and nothing is saved. */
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
