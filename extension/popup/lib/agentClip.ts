import { createContext } from "react";
import type { AgentClip } from "../../lib/agentClip.types";

/// The choice of a command of `mine clip` the overlay was opened with
/// (SPEC_AGENT_CLIP.md, АК6); none for a clipper the person opened.
export const AgentClipContext = createContext<AgentClip | null>(null);

/** The answer a command ends with: what was saved or would be, or why not. */
export type AgentClipResult = Record<string, unknown> & { ok: boolean };

/// Tell background about the command: a sign of work, that its Save begins,
/// or its answer.
export function reportAgentClip(agent: AgentClip, report: { saving?: true; result?: AgentClipResult } = {}): void {
  try {
    chrome.runtime.sendMessage({ target: "background", action: "agentClipReport", id: agent.id, ...report }, () => {
      // No answer is needed; reading the error keeps the browser quiet.
      void chrome.runtime.lastError;
    });
  } catch {
    // The extension context is gone, and the command with it.
  }
}
