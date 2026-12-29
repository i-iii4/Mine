import { useContext, useEffect, useRef } from "react";
import { AgentClipContext, reportAgentClip, type AgentClipResult } from "../lib/agentClip";
import { contentModeNeedsArticleExtraction, emptyContentMessage } from "../lib/articleExtractionState";
import { resolveCaptureResult } from "../lib/captureResult";
import { findPendingSave } from "../lib/saveOperation";
import { isVideoUrl, markdownMediaKeys, videoPreviewKey } from "../lib/videoPreview";
import type { useClipperState } from "./useClipperState";

type Clipper = ReturnType<typeof useClipperState>;

// Exit codes of `mine` (SPEC_AGENT_CLIP.md, АК7).
const NO_COLLECTION = 4;
const PAGE_REFUSED = 5;

const refuse = (error: string, code = PAGE_REFUSED): AgentClipResult => ({ ok: false, code, error });
const said = (messages: Array<string | null | undefined>) => messages.filter(Boolean);

/// What the clipper shows of the clip, without saving it (`--dry-run`).
async function preview(clipper: Clipper): Promise<AgentClipResult> {
  const { metadata, articleData, currentType, title } = clipper;
  const capture = resolveCaptureResult(currentType, metadata, articleData);
  const body = currentType === "content" ? capture.body.text : "";
  if (currentType === "content" && !body.trim()) {
    return refuse(emptyContentMessage(metadata, clipper.articleExtractionState, articleData));
  }
  const videos = new Set((currentType === "content" ? articleData?.embeddedVideos ?? [] : [])
    .flatMap((video) => videoPreviewKey(video.src) ?? []));
  const pictures: string[] = [];
  for (const address of markdownMediaKeys(body)) {
    if (isVideoUrl(address)) videos.add(address);
    else if (!videos.has(address)) pictures.push(address);
  }
  if (capture.kind === "image" && capture.imageUrl) pictures.push(capture.imageUrl);
  if (currentType === "link" && metadata?.image) pictures.push(metadata.image);
  return {
    ok: true,
    type: currentType,
    title,
    url: capture.sourceUrl,
    author: await clipper.captureAuthor(),
    text: currentType === "link" ? metadata?.description ?? "" : body,
    pictures,
    videos: [...videos],
    screenshot: currentType === "screenshot" ? clipper.screenshotDataUrl : null,
    messages: said([
      currentType === "content" ? articleData?.videoNotice : null,
      await findPendingSave(capture.sourceUrl) ? "A previous clip from this page has an unresolved save." : null,
    ]),
  };
}

/// The same Save as the button's.
async function save(clipper: Clipper): Promise<AgentClipResult> {
  const { currentType, title, articleData } = clipper;
  const result = await clipper.save();
  if (!result) return refuse("The clipper is already saving.");
  if (!result.ok) {
    return "shownWithCollections" in result
      ? refuse("A chosen collection has no page, so nothing was saved.", NO_COLLECTION)
      : refuse(result.error ?? "Failed to save");
  }
  return {
    ok: true,
    slug: result.slug,
    type: currentType,
    title,
    messages: said([currentType === "content" ? articleData?.videoNotice : null, result.warning, result.remoteMedia]),
  };
}

/// Carry out the command of `mine clip` this clipper was opened for, once:
/// when the clip is what a person would press Save on (SPEC_AGENT_CLIP.md,
/// АК6). A clipper the person opened does nothing here.
export function useAgentClip(clipper: Clipper): void {
  const agent = useContext(AgentClipContext);
  const begun = useRef(false);
  const { state, metadata, currentType, capturing, articleExtractionState, saving, saveDownload } = clipper;

  // Every step of the clipper is a sign that the command is worked on (Н9).
  useEffect(() => {
    if (agent) reportAgentClip(agent);
  }, [agent, state, capturing, articleExtractionState, saving, saveDownload]);

  const extracting = currentType === "content" && contentModeNeedsArticleExtraction(metadata)
    && (articleExtractionState === "idle" || articleExtractionState === "loading");
  const ready = state === "main" && metadata !== null && !(currentType === "screenshot" && capturing) && !extracting;

  useEffect(() => {
    if (!agent || begun.current || !(ready || state === "error")) return;
    begun.current = true;
    const answer = (result: AgentClipResult) => reportAgentClip(agent, { result });
    if (state === "error") {
      answer(refuse(clipper.error ?? "The clipper could not read this page."));
      return;
    }
    if (currentType === "screenshot" && !clipper.screenshotDataUrl) {
      answer(refuse(clipper.captureError ?? "Screenshot capture failed"));
      return;
    }
    if (!agent.dryRun) reportAgentClip(agent, { saving: true });
    (agent.dryRun ? preview(clipper) : save(clipper)).then(answer, (cause: unknown) => {
      answer(refuse(cause instanceof Error ? cause.message : String(cause)));
    });
  }, [agent, clipper, currentType, ready, state]);
}
