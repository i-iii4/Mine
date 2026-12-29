// The number that names this browser profile to `mine clip`
// (SPEC_AGENT_CLIP.md, АК4): short and random, made on the first use and kept
// in the extension's storage. The worker is its only user.
(function (root) {
  "use strict";

  const STORAGE_KEY = "mineAgentAccess";
  const PROFILE_BYTES = 4;

  function newProfile() {
    const bytes = crypto.getRandomValues(new Uint8Array(PROFILE_BYTES));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  /** @param {Pick<chrome.storage.StorageArea, "get" | "set">} local */
  async function readOrMake(local) {
    /** @type {unknown} */
    const value = (await local.get(STORAGE_KEY))[STORAGE_KEY];
    /** @type {{ profile?: unknown }} */
    const stored = typeof value === "object" && value !== null ? value : {};
    if (typeof stored.profile === "string" && /^[0-9a-f]{8}$/.test(stored.profile)) return stored.profile;
    const profile = newProfile();
    await local.set({ [STORAGE_KEY]: { profile } });
    return profile;
  }

  /** @type {Promise<string> | null} */
  let known = null;

  /// The number of this profile, the same for every caller of the worker.
  /**
   * @param {Pick<chrome.storage.StorageArea, "get" | "set">} local
   * @returns {Promise<string>}
   */
  function profile(local) {
    known ??= readOrMake(local).catch((error) => {
      known = null;
      throw error;
    });
    return known;
  }

  root.MineAgentAccess = { STORAGE_KEY, profile };
})(globalThis);
