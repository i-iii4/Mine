declare global {
  /** The number that names this browser profile to `mine clip` (SPEC_AGENT_CLIP.md, АК4). */
  var MineAgentAccess: {
    /** The `chrome.storage.local` key of the number. */
    readonly STORAGE_KEY: string;
    profile(local: Pick<chrome.storage.StorageArea, "get" | "set">): Promise<string>;
  };
}

export {};
