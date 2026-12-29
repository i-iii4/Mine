// Tauri IPC wrappers. Thin typed layer over invoke().
// Each function maps 1:1 to a #[tauri::command] in Rust.

import {
  invoke as tauriInvoke,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";
import type {
  ElementsCopied,
  DragAction,
  ElementDragBegin,
  ElementDragUpdate,
  SidebarLayout,
  SidebarOverlay,
  TabBarState,
  TabBootstrap,
  TabId,
  TabSide,
  TabLocation,
  TabView,
  IndexedElement,
  GridSnapshot,
  ElementAssociations,
  FeedOrder,
  SearchPageToken,
  SearchSnapshot,
  GraphSnapshot,
  GraphOptions,
  GraphScope,
  DeleteElementOutcome,
  DeleteElementPlan,
  DeleteElementsOutcome,
  DeleteElementsPlan,
  RenameElementError,
  RenameElementResult,
  ChannelDto,
  CollectionDeleted,
  ChannelPreviewsSnapshot,
  TaxonomySnapshot,
  VaultOpenResult,
  VaultWriteLayoutDto,
  UnavailableVault,
  SpaceEntry,
  ClipboardPayload,
  ShortcutBinding,
  CreateElementParams,
  ArticleAudioState,
  CreateMediaAssetElementParams,
  DeleteMediaAssetPlan,
  MediaAssetActionError,
  MediaAssetMutationResult,
  RenameMediaAssetParams,
  RemoveMediaAssetFromElementParams,
  DeleteTextSelectionParams,
  ExtractTextSelectionParams,
  MergeElementsError,
  MergeElementsResult,
  TextSelectionExtractError,
  TaskToggleError,
  ToggleTaskItemParams,
  FocusedEditor,
  NoteBodyState,
  NoteEditError,
  NoteLinkQuery,
  NoteLinkSuggestion,
  NoteSaveError,
  SaveNoteBodyParams,
  SavedNoteBody,
  OrphanMediaList,
  OrphanMediaBatchRequest,
  PromoteOrphanResult,
  DeleteOrphanResult,
  SpaceStats,
  NativeShellSmokeReport,
  CommandError,
  IcloudDownloadProgress,
  NoteDownloadProgress,
  ConflictChoice,
  VaultConflict,
  VaultConflictError,
  CloudRecommendationState,
  UpdateStatus,
  Changed,
  FeedPageToken,
  FeedPatch,
  FeedReadReason,
  ScreenRect,
} from "@/types";
import { noteOwnFeedChange, noteOwnFeedChangeFailed } from "./feedChanges";
import { createSelectionStamps } from "./spaceSelection";
import { NO_SPACE_OPEN_TEXT, SPACE_IDENTITY_IN_CLOUD_TEXT } from "./mediaAssetErrors";

function isCommandError(error: unknown): error is CommandError {
  if (!error || typeof error !== "object" || !("kind" in error)) return false;
  const kind = (error as { kind?: unknown }).kind;
  if (kind === "collection_not_found") {
    // Commands with their own error type name the collection at the top
    // level (`{ kind, collection }`); only the shared error carries it in
    // `message`.
    const message = (error as { message?: unknown }).message;
    return typeof message === "object" && message !== null
      && typeof (message as { collection?: unknown }).collection === "string";
  }
  return kind === "no_vault"
    || kind === "space_changed"
    || kind === "source_changed"
    || kind === "frontmatter_not_writable"
    || kind === "space_identity_unreadable"
    || kind === "name_refused"
    || kind === "search_superseded"
    || kind === "collection_order_in_cloud"
    || kind === "collection_order_from_newer_mine"
    || kind === "collection_order_changing"
    || kind === "internal";
}

/** Whether `error` is a connect refused because the collection has no page,
 *  from any command: the shared `CommandError` or a command's own error type
 *  (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7). The interface then reads its
 *  snapshots again, and the collection leaves every list. */
export function isCollectionNotFound(error: unknown): boolean {
  const cause = error instanceof Error && "cause" in error ? error.cause : error;
  return Boolean(cause) && typeof cause === "object"
    && (cause as { kind?: unknown }).kind === "collection_not_found";
}

/** Why a typed name was refused, when `error` is such a refusal: the words
 *  the place being named shows under the name (05.10.2026). */
export function nameRefusal(error: unknown): string | null {
  if (!(error instanceof Error) || !("cause" in error)) return null;
  const cause = error.cause;
  return isCommandError(cause) && cause.kind === "name_refused" ? cause.message : null;
}

/** Whether `error` is the backend stopping this tab's search because a
 *  newer search of the tab began (SPEC_SEARCH.md, «Отмена устаревшего
 *  запроса»): the person never sees it as a failure. */
export function isSearchSuperseded(error: unknown): boolean {
  if (!(error instanceof Error) || !("cause" in error)) return false;
  const cause = error.cause;
  return isCommandError(cause) && cause.kind === "search_superseded";
}

/// The note's name for a message: the last segment of its path.
function noteName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function commandErrorMessage(error: CommandError): string {
  switch (error.kind) {
    case "no_vault":
      return NO_SPACE_OPEN_TEXT;
    case "space_changed":
      return "the open space changed; refresh and try again";
    case "source_changed":
      return `“${noteName(error.message.path)}” changed outside Mine; nothing was changed. Try again.`;
    case "frontmatter_not_writable":
      return `The properties of “${noteName(error.message.path)}” are written in a form Mine cannot edit in place; nothing was changed.`;
    case "space_identity_in_cloud":
      return SPACE_IDENTITY_IN_CLOUD_TEXT;
    case "space_identity_unreadable":
      return `Mine cannot read the identity file of “${noteName(error.message.path)}”, so it did not open the space and changed nothing. Check access to the folder, or wait until iCloud downloads it.`;
    case "collection_not_found":
      return `Collection “${error.message.collection}” has no page; nothing was written.`;
    case "search_superseded":
      // The overlay has dropped the request this answers and never shows it
      // (SPEC_SEARCH.md, «Отмена устаревшего запроса»).
      return "the search was superseded by a newer one";
    // The texts of SPEC_COLLECTION_ORDER.md, КП10.
    case "collection_order_in_cloud":
      return "The collection order is still in iCloud. Try again when it arrives.";
    case "collection_order_from_newer_mine":
      return "A newer Mine wrote the collection order. Update Mine to change it.";
    case "collection_order_changing":
      return "The collection order kept changing. Try again.";
    case "name_refused":
    case "internal":
      return error.message;
  }
}

async function invoke<T>(
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<T> {
  try {
    return options === undefined
      ? await tauriInvoke<T>(command, args)
      : await tauriInvoke<T>(command, args, options);
  } catch (error) {
    if (isCommandError(error)) {
      throw Object.assign(new Error(commandErrorMessage(error)), { cause: error });
    }
    throw error;
  }
}

/** The answer of a command that changes a space. The elements it names go to
 *  the page's journal, and the page reads those rows instead of its whole
 *  feed when it refreshes after the command (SPEC_FRONTEND.md, «Обновление
 *  ленты»). A command that failed may have written a part: the journal then
 *  says the elements are not known, and the feed is read in full. */
async function changed<T>(answer: Promise<Changed<T>>): Promise<T> {
  let answered: Changed<T>;
  try {
    answered = await answer;
  } catch (error) {
    noteOwnFeedChangeFailed();
    throw error;
  }
  noteOwnFeedChange(answered.elements);
  return answered.value;
}

// Vault
// Every choice of a space carries its place in this page's order, taken
// when it is made (SPEC_TABS.md, В10).
const nextSelectionStamp = createSelectionStamps(() => invoke<number>("selection_generation"));

export const selectVault = async (path: string) =>
  invoke<VaultOpenResult>("select_vault", { path, stamp: await nextSelectionStamp() });

export const openVault = async (path: string) =>
  invoke<VaultOpenResult>("open_vault", { path, stamp: await nextSelectionStamp() });

export const getVaultPath = () =>
  invoke<string | null>("get_vault_path");

export const reportNativeShellSmoke = (report: NativeShellSmokeReport) =>
  invoke<void>("report_native_shell_smoke", { report });

export const listKnownVaults = () =>
  invoke<string[]>("list_known_vaults");

/** Every known space with whether it can be opened now (SPEC_VAULT_LIFECYCLE.md, П25). */
export const listSpaces = () =>
  invoke<SpaceEntry[]>("list_spaces");

export const startVaultSync = () =>
  invoke<boolean>("start_vault_sync");

export type StartupMilestone =
  | "frontend_entry"
  | "window_shell_painted"
  | "first_route_committed"
  | "first_elements_painted"
  | "space_switch_requested"
  | "tag_reorder_dropped"
  | "tag_reorder_written"
  | "tag_reorder_reloaded"
  | "tag_reorder_painted"
  | "update_ready"
  | "interactive";

export const recordStartupMilestone = (event: StartupMilestone) =>
  invoke<void>("record_startup_milestone", { event });

export const startStartupMaintenance = () =>
  invoke<boolean>("start_startup_maintenance");

export const getArticleAudioState = (slug: string) =>
  invoke<ArticleAudioState>("get_article_audio_state", { slug });

export const generateArticleAudio = (slug: string) =>
  invoke<ArticleAudioState>("generate_article_audio", { slug });

export const deleteArticleAudio = (slug: string) =>
  invoke<void>("delete_article_audio", { slug });

export const setArticleAudioPosition = (
  slug: string,
  position_ms: number,
  duration_ms: number | null,
  completed: boolean,
) =>
  // The command keeps Tauri's camelCase keys (no `rename_all`): with
  // `position_ms` the call failed and the position was never kept (Е7.2).
  invoke<void>("set_article_audio_position", {
    slug,
    positionMs: position_ms,
    durationMs: duration_ms,
    completed,
  });

// Elements
/** The elements the page knows changed, as the feed of `location` holds them
 *  now: the partial path of the feed's update (SPEC_FRONTEND.md, «Обновление
 *  ленты»). `elements` are `elements.id`; `end` is the last element of the page's
 *  list that is not among them, `null` when the list holds the whole feed.
 *  `reason` goes to the read's line in `Mine.log`. */
export const readFeedChanges = (
  path: string,
  location: TabLocation,
  order: FeedOrder,
  elements: number[],
  end: number | null,
  reason: FeedReadReason,
) =>
  invoke<FeedPatch>("read_feed_changes", { path, location, order, elements, end, reason });

/** A page of the feed of `location`: `limit` elements after the place `after`
 *  names, or the feed's first elements when it is `null` (SPEC_STORAGE.md,
 *  «Страница ленты по ключу»). `reason`: why the page reads, for the read's
 *  line in `Mine.log`. */
export const listGridElements = (
  location: TabLocation,
  after: FeedPageToken | null,
  limit?: number,
  order?: FeedOrder,
  reason?: FeedReadReason,
) =>
  invoke<GridSnapshot>("list_grid_elements", {
    location,
    after,
    limit: limit ?? null,
    order: order ?? null,
    reason: reason ?? null,
  });

/** The open element's associations (SPEC_ELEMENT_ASSOCIATIONS.md): `exclude_slugs`
 *  are its Related notes. */
export const listElementAssociations = (slug: string, exclude_slugs: string[]) =>
  invoke<ElementAssociations>("list_element_associations", { slug, exclude_slugs });

export const searchGridElements = (
  current_tag: string | undefined,
  query: string,
  limit: number,
  cursor?: SearchPageToken,
) =>
  invoke<SearchSnapshot>("search_grid_elements", {
    current_tag: current_tag ?? null,
    query,
    limit,
    cursor: cursor ?? null,
  });

export const listGraphSnapshot = (scope: GraphScope, options: GraphOptions) =>
  invoke<GraphSnapshot>("list_graph_snapshot", {
    scope,
    options,
  });

export const getElement = (slug: string) =>
  invoke<IndexedElement | null>("get_element", { slug });

export const resolveNoteLink = (sourceSlug: string, rawTarget: string) =>
  invoke<string | null>("resolve_note_link", { sourceSlug, rawTarget });

/** What the `[[` menu offers from the note `sourceSlug` (SPEC_EDITING.md,
 *  Л10.2): notes, a note's headings or its Markdown blocks, each with the link that
 *  resolves to it. */
export const suggestNoteLinks = (sourceSlug: string, query: NoteLinkQuery) =>
  invoke<NoteLinkSuggestion[]>("suggest_note_links", { sourceSlug, query });

export const createElementFile = (params: CreateElementParams) =>
  changed(invoke<Changed<IndexedElement>>("create_element", { params }));

export const readClipboardPayload = () =>
  invoke<ClipboardPayload>("read_clipboard_payload");

/** Whether «Reduce transparency» of the system's display options is on
 *  (SPEC_GLASS_MENUS.md, ГМ6). */
export const displayReduceTransparency = () =>
  invoke<boolean>("display_reduce_transparency");

export const listShortcutOverrides = () =>
  invoke<Record<string, ShortcutBinding>>("list_shortcut_overrides");

export const saveShortcutOverrides = (overrides: Record<string, ShortcutBinding>) =>
  invoke<null>("save_shortcut_overrides", { overrides });

export const setShortcutCaptureActive = (active: boolean) =>
  invoke<null>("set_shortcut_capture_active", { active });

function normalizeMediaAssetActionError(error: unknown): MediaAssetActionError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as MediaAssetActionError;
  }
  if (typeof error === "string") {
    return { kind: "internal", message: error };
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

export const createMediaAssetElement = async (params: CreateMediaAssetElementParams) => {
  try {
    return await changed(tauriInvoke<Changed<IndexedElement>>("create_media_asset_element", { params }));
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

export const renameMediaAsset = async (params: RenameMediaAssetParams) => {
  try {
    return await changed(tauriInvoke<Changed<MediaAssetMutationResult>>("rename_media_asset", { params }));
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

export const prepareDeleteMediaAsset = async (media_ref: string) => {
  try {
    return await tauriInvoke<DeleteMediaAssetPlan>("prepare_delete_media_asset", { media_ref });
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

export const deleteMediaAsset = async (media_ref: string) => {
  try {
    return await changed(tauriInvoke<Changed<MediaAssetMutationResult>>("delete_media_asset", { media_ref }));
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

/** Delete Embed: remove the YouTube video `videoId` from the element. Its
 *  lines leave the text and its cover goes; the video of the element's `url`
 *  takes the `url` and the `thumbnail` with it (SPEC_NOTE_BODY_CONTENT.md,
 *  МТ11.7; SPEC_MEDIA_ASSET_ACTIONS.md «Меню видео источника»). */
export const deleteSourceVideo = async (slug: string, videoId: string) => {
  try {
    return await changed(tauriInvoke<Changed<MediaAssetMutationResult>>("delete_source_video", { slug, video_id: videoId }));
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

export const removeMediaAssetFromElement = async (params: RemoveMediaAssetFromElementParams) => {
  try {
    return await changed(tauriInvoke<Changed<MediaAssetMutationResult>>("remove_media_asset_from_element", { params }));
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

/** Copy the media files `media_refs` (paths from the space root) to the
 *  clipboard, one item each, as Finder copies files: Copy Media of a media
 *  file's menu copies its one file, the element menu's every media file of
 *  the element (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»). */
export const copyMediaAssetToClipboard = async (media_refs: readonly string[]) => {
  try {
    await tauriInvoke<void>("copy_media_asset_to_clipboard", { media_refs });
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

/** Elements dragged from a window of the space `from_vault_id` were let go
 *  over this page, of another space: copies of them here, in `collection`
 *  or in none (SPEC_OUTSIDE_WINDOW.md, «Копия в другое пространство»).
 *  Rejects with an `ElementCopyFailure`. */
export const copyElementsHere = (from_vault_id: string, slugs: string[], collection: string | null) =>
  changed(tauriInvoke<Changed<ElementsCopied>>("copy_elements_here", { from_vault_id, slugs, collection }));

/** `Copy to Space`: copies of `slugs` of this tab's space in the space
 *  `to_vault_id`, open or not. Rejects with an `ElementCopyFailure`. */
export const copyElementsToSpace = (to_vault_id: string, slugs: string[]) =>
  tauriInvoke<ElementsCopied>("copy_elements_to_space", { to_vault_id, slugs });

/** A press on a medium of the open element: past the window's edge, with
 *  the button still down, it leaves Mine as its file
 *  (SPEC_MEDIA_ASSET_ACTIONS.md, «Медиа наружу»). */
export const armMediaFileDrag = async (media_ref: string) => {
  try {
    await tauriInvoke<void>("arm_media_file_drag", { media_ref });
  } catch (error) {
    throw normalizeMediaAssetActionError(error);
  }
};

function normalizeTextSelectionExtractError(error: unknown): TextSelectionExtractError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as TextSelectionExtractError;
  }
  if (typeof error === "string") {
    return { kind: "internal", message: error };
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

export const extractTextSelection = async (params: ExtractTextSelectionParams) => {
  try {
    return await changed(tauriInvoke<Changed<IndexedElement>>("extract_text_selection", { params }));
  } catch (error) {
    throw normalizeTextSelectionExtractError(error);
  }
};

export const deleteTextSelection = async (params: DeleteTextSelectionParams) => {
  try {
    return await changed(tauriInvoke<Changed<IndexedElement>>("delete_text_selection", { params }));
  } catch (error) {
    throw normalizeTextSelectionExtractError(error);
  }
};

function normalizeTaskToggleError(error: unknown): TaskToggleError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as TaskToggleError;
  }
  if (typeof error === "string") {
    return { kind: "internal", message: error };
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

/** Toggle one task of the open element in its file: one byte changes
 *  (SPEC_READING_MODE.md, Ч12.3). Resolves to the element read anew, rejects
 *  with a `TaskToggleError`. */
export const toggleTaskItem = async (params: ToggleTaskItemParams) => {
  try {
    return await changed(tauriInvoke<Changed<IndexedElement>>("toggle_task_item", { params }));
  } catch (error) {
    throw normalizeTaskToggleError(error);
  }
};

/** A rejection of the editing commands as their typed error: the backend
 *  sends one tagged by `kind`; anything else is `internal`. */
function normalizeKindError<Typed extends { kind: string }>(error: unknown): Typed | { kind: "internal"; message: string } {
  if (error && typeof error === "object" && "kind" in error) {
    // The backend rejects these commands only with their error type.
    return error as Typed;
  }
  if (typeof error === "string") return { kind: "internal", message: error };
  if (error instanceof Error) return { kind: "internal", message: error.message };
  return { kind: "internal", message: String(error) };
}

/** Begin editing a note in this tab (SPEC_EDITING.md, Л2.8): the element with
 *  its body and `body_hash` from disk, and the tab's session opens. Rejects
 *  with a `NoteEditError`. */
export const beginNoteEdit = async (slug: string) => {
  try {
    return await tauriInvoke<IndexedElement>("begin_note_edit", { slug });
  } catch (error) {
    throw normalizeKindError<NoteEditError>(error);
  }
};

/** The body of a note on disk and its hash (Л4.1). Rejects with a
 *  `NoteEditError`. */
export const noteBodyState = async (slug: string) => {
  try {
    return await tauriInvoke<NoteBodyState>("note_body_state", { slug });
  } catch (error) {
    throw normalizeKindError<NoteEditError>(error);
  }
};

/** Write the body of the note being edited over its base (Л3.3). Rejects
 *  with a `NoteSaveError`. */
export const saveNoteBody = async (params: SaveNoteBodyParams) => {
  try {
    return await tauriInvoke<SavedNoteBody>("save_note_body", { params });
  } catch (error) {
    throw normalizeKindError<NoteSaveError>(error);
  }
};

/** Whether this tab's session of `slug` holds edits the file has not
 *  (Л3.9). */
export const reportNoteEdits = (slug: string, unsaved: boolean) =>
  tauriInvoke<void>("report_note_edits", { slug, unsaved });

/** This tab stopped editing `slug` (Л3.9). */
export const endNoteEdit = (slug: string) =>
  tauriInvoke<void>("end_note_edit", { slug });

/** This page wrote its unsaved edits for the flush `request_id`: the answer
 *  `edits-flushed` (Л3.9). */
export const reportEditsFlushed = (request_id: number) =>
  tauriInvoke<void>("report_edits_flushed", { request_id });

/** A note editor of this page holds the focus with this history, or none
 *  does (`null`): the Edit menu's Undo, Redo and Select All follow it
 *  (SPEC_EDITING.md, Л12). */
export const reportFocusedEditor = (editor: FocusedEditor | null) =>
  tauriInvoke<void>("report_focused_editor", { editor });

function normalizeRenameElementError(error: unknown): RenameElementError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as RenameElementError;
  }
  if (typeof error === "string") {
    return { kind: "internal", message: error };
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

export const renameElementFile = async (old_slug: string, new_stem: string) => {
  try {
    return await changed(tauriInvoke<Changed<RenameElementResult>>("rename_element_file", { old_slug, new_stem }));
  } catch (error) {
    throw normalizeRenameElementError(error);
  }
};

/** Why the rename of `old_slug` to `new_stem` would be refused, or null when
 *  it would be taken; writes nothing. */
export const checkElementRename = async (
  old_slug: string,
  new_stem: string,
): Promise<RenameElementError | null> => {
  try {
    await tauriInvoke<null>("check_element_rename", { old_slug, new_stem });
    return null;
  } catch (error) {
    return normalizeRenameElementError(error);
  }
};

/** The delete window's plan, read from the index alone (11.10.2026). */
export const prepareDeleteElement = (slug: string) =>
  invoke<DeleteElementPlan>("prepare_delete_element", { slug });

/** The group delete window's plan, read from the index alone
 *  (SPEC_GROUP_SELECTION.md, «Batch Delete», 11.10.2026). */
export const prepareDeleteElements = (slugs: string[]) =>
  invoke<DeleteElementsPlan>("prepare_delete_elements", { slugs });

/** Delete the selection in one atomic batch; with its media, the files are
 *  checked against the notes on disk first, and `kept_media` names the ones
 *  a note outside the selection uses. `offered_media`: the paths the window
 *  offered; exactly those go, unless a note took one up meanwhile
 *  (SPEC_DEEP_AUDIT.md, Е1.12). */
export const deleteElements = (
  slugs: string[],
  delete_unused_media: boolean,
  offered_media?: string[],
) =>
  changed(invoke<Changed<DeleteElementsOutcome>>("delete_elements", { slugs, delete_unused_media, offered_media }));

/** Delete one element; with its media, the files are checked against the notes
 *  on disk first, and `kept_media` names the ones another note uses.
 *  `offered_media` as for `deleteElements`. */
export const deleteElement = (
  slug: string,
  delete_unused_media?: boolean,
  offered_media?: string[],
) =>
  changed(invoke<Changed<DeleteElementOutcome>>(
    "delete_element",
    delete_unused_media === undefined ? { slug } : { slug, delete_unused_media, offered_media },
  ));

function normalizeMergeElementsError(error: unknown): MergeElementsError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as MergeElementsError;
  }
  if (typeof error === "string") {
    return { kind: "internal", message: error };
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

export const mergeElements = async (ordered_slugs: string[]) => {
  try {
    return await changed(tauriInvoke<Changed<MergeElementsResult>>("merge_elements", { ordered_slugs }));
  } catch (error) {
    throw normalizeMergeElementsError(error);
  }
};

// Tags
export const addTag = (slug: string, tag: string) =>
  changed(invoke<Changed<null>>("add_tag", { slug, tag })).then(() => undefined);

export const removeTag = (slug: string, tag: string) =>
  changed(invoke<Changed<null>>("remove_tag", { slug, tag })).then(() => undefined);

/** Connect every element of `slugs` to the collection `tag`, or disconnect them
 *  all, in one source mutation: all of them change or none does
 *  (SPEC_DEEP_AUDIT.md, Е6.1). */
export const setElementsMembership = (slugs: string[], tag: string, connected: boolean) =>
  changed(invoke<Changed<null>>("set_elements_membership", { slugs, tag, connected })).then(() => undefined);

export const renameChannel = (old_tag: string, new_tag: string) =>
  changed(invoke<Changed<ChannelDto>>("rename_channel", { old_tag, new_tag }));

/** Why a collection could not be called `new_tag` (renamed from `old_tag`,
 *  or created when it is null), or null when it could; writes nothing. A
 *  check that fails for another reason names none: the save will say. */
export const checkCollectionName = async (
  old_tag: string | null,
  new_tag: string,
): Promise<string | null> => {
  try {
    await invoke<null>("check_collection_name", { old_tag, new_tag });
    return null;
  } catch (error) {
    return nameRefusal(error);
  }
};

/** The absolute path of a collection's page, or null when none is found;
 *  reads only. Reveal in Finder shows it. */
export const collectionPagePath = (tag: string) =>
  invoke<string | null>("collection_page_path", { tag });

// Channels
export const listTaxonomySnapshot = () =>
  invoke<TaxonomySnapshot>("list_taxonomy_snapshot");

export const createChannel = (tag: string) =>
  changed(invoke<Changed<ChannelDto>>("create_channel", { tag }));

/** A collection with the first free untitled name: `Untitled Collection`,
 *  then `Untitled Collection (2)` and on (decision of 16.11.2026). */
export const createUntitledChannel = () =>
  changed(invoke<Changed<ChannelDto>>("create_untitled_channel"));

/** Put the collection `tag` right under `after` in the manual order, or
 *  first when `after` is null (SPEC_COLLECTION_ORDER.md, КП9). Only
 *  `.mine/collection-order.json` is written, no collection page; the backend
 *  tells the other tabs. A name the order does not hold is refused with
 *  `collection_not_found`. */
export const moveCollection = (tag: string, after: string | null) =>
  invoke<void>("move_collection", { tag, after });

/** Delete a collection in one backend command: its link comes off every
 *  element and its page goes to the Trash (SPEC_DEEP_AUDIT.md, Н2). The elements
 *  it could not change are in `kept_links`. */
export const deleteChannel = (tag: string) =>
  changed(invoke<Changed<CollectionDeleted>>("delete_channel", { tag }));

/** Every element with a thumbnail per collection and under `__all__`, the whole
 *  list (SPEC_SIDEBAR_STRIP.md, ЛМ1). */
export const listChannelPreviews = () =>
  invoke<ChannelPreviewsSnapshot>("list_channel_previews");

// Thumbnails (Phase 2 pipeline — see SPEC_THUMBNAILS.md)
export interface TilePosterUpgrade {
  /** Destination derived filename = the tile's previewPath. */
  posterName: string;
  mediaPath: string;
  kind: "image" | "video";
}

export interface ThumbUpgradeRequest {
  slug: string;
  /** Empty when only tile posters are missing (element thumb already a JPEG). */
  mediaPath: string;
  kind: "image" | "video";
  /** Derived gallery tiles requiring the browser decoder. */
  tilePosters: TilePosterUpgrade[];
  /** The state of `mediaPath` when asked; handed back with the picture so a
   *  decode of a file that changed since is not written (Е2.20). */
  revision: string;
}

/** The media a browser decode read, as its request named it (Е2.20). */
export interface DecodedMedia {
  mediaPath: string;
  revision: string;
}

// Binary IPC: the decoded JPEG travels as the raw request body (Uint8Array →
// application/octet-stream), not a JSON number array, so a 40–80 KB thumb no
// longer inflates ~4x into a payload the main thread must build and Rust must
// parse. Metadata rides in percent-encoded headers — encodeURIComponent keeps
// Unicode slugs (Cyrillic, symbols like ⊷) ASCII-safe for HTTP header
// transport; Rust percent-decodes them. `decoded` names the media the picture
// came from: the backend writes it only while the element still takes its
// preview from that file, unchanged (SPEC_DEEP_AUDIT.md, Е2.20).
export const saveThumb = (slug: string, bytes: Uint8Array, decoded?: DecodedMedia) =>
  invoke<void>("save_thumb", bytes, {
    headers: {
      "x-slug": encodeURIComponent(slug),
      ...(decoded
        ? {
            "x-media-path": encodeURIComponent(decoded.mediaPath),
            "x-media-revision": encodeURIComponent(decoded.revision),
          }
        : {}),
    },
  });

/** Write a decoded JPEG for one gallery tile. `posterName` is the tile's
 *  previewPath; `slug` owns the element to refresh. */
export const saveTilePoster = (posterName: string, slug: string, bytes: Uint8Array) =>
  invoke<void>("save_tile_poster", bytes, {
    headers: {
      "x-poster-name": encodeURIComponent(posterName),
      "x-slug": encodeURIComponent(slug),
    },
  });

/** Re-verify the thumb cache against current media dependencies.
 *  Fire on window focus / visibility changes so that external edits
 *  (e.g. an iCloud Drive sync from another device, where notify
 *  delivers no Modify event) eventually propagate to the sidebar. */
export const sweepVaultThumbnails = () =>
  invoke<number>("sweep_vault_thumbnails");

export const listPendingThumbUpgrades = () =>
  invoke<ThumbUpgradeRequest[]>("list_pending_thumb_upgrades");

/** The folder a browser loads once with Load unpacked; Mine keeps its
 *  contents current. See SPEC_ONBOARDING.md О16. */
export const clipperExtensionFolder = () =>
  invoke<string>("clipper_extension_folder");

/** Whether the first-element marker has not been shown in this space yet (О19). */
export const firstElementMarkerPending = () =>
  invoke<boolean>("first_element_marker_pending");

/** The marker was shown or dismissed; it never returns in this space. */
export const completeFirstElementMarker = () =>
  invoke<null>("complete_first_element_marker");

/** Whether this space never had an element, so its feed still owes the
 *  onboarding; the first element ends it for good (О14, О15). */
export const spaceOnboardingPending = () =>
  invoke<boolean>("space_onboarding_pending");

/** Whether the Keep Downloaded recommendation is due for the active space.
 *  See SPEC_CLOUD_STORAGE.md Х16–Х19. */
export const cloudRecommendationState = () =>
  invoke<CloudRecommendationState>("cloud_recommendation_state");

/** Close the recommendation: for this space, or forever everywhere. */
export const dismissCloudRecommendation = (neverShowAgain: boolean) =>
  invoke<null>("dismiss_cloud_recommendation", { neverShowAgain });

/** The system's own download state for an element's media file.
 *  The percent exists only when macOS publishes one — it is never derived.
 *  See SPEC_CLOUD_STORAGE.md Х4, Х9. */
export const icloudDownloadProgress = (mediaRef: string) =>
  invoke<IcloudDownloadProgress>("icloud_download_progress", { mediaRef });

/** Whether the contents of the note `slug`, which `begin_note_edit` found in
 *  iCloud, are still there, and the download's percent while the system
 *  publishes one (SPEC_EDITING.md, Л2.8; SPEC_CLOUD_STORAGE.md, Х30). */
export const noteDownloadProgress = (slug: string) =>
  invoke<NoteDownloadProgress>("note_download_progress", { slug });

/** Local page that hosts the YouTube player for an element's source URL.
 *  YouTube refuses an embed without a referrer, and the interface origin
 *  sends none. See SPEC_FRONTEND.md «Видеопрезентация источника элемента». */
export const youtubePlayerUrl = (sourceUrl: string) =>
  invoke<string>("youtube_player_url", { sourceUrl });

/** Whether the pointer is over a source video frame of this page now. A
 *  right click meanwhile opens Mine's menu: the frame's own events never
 *  reach the page. See SPEC_MEDIA_ASSET_ACTIONS.md «Меню видео источника». */
export const reportSourceVideoPointer = (over: boolean) =>
  invoke<void>("report_source_video_pointer", { over });

/** State of the Download Media job of one video of an element, as the shell
 *  reports it. A job is named by its element and its video: an article
 *  downloads two of its videos side by side (SPEC_NOTE_BODY_CONTENT.md,
 *  МТ11.7). See SPEC_MEDIA_ASSET_ACTIONS.md «Download Media». */
export type SourceVideoDownloadState =
  | { state: "preparing" }
  | { state: "downloading"; percent: number }
  | { state: "finishing" }
  | { state: "done" }
  | { state: "failed"; message: string }
  | { state: "cancelled" }
  /** The element could not take the video now; it is kept and goes in when the
   *  space opens next. Nothing is shown (SPEC_DEEP_AUDIT.md, decision of
   *  14.10.2026). */
  | { state: "kept" };

/** What a `source-video-download` event carries: the state of the download
 *  of the video `video_id` of the element `slug`. */
export type SourceVideoDownloadEvent = SourceVideoDownloadState & { slug: string; video_id: string };

/** Download the video at `sourceUrl`, one of the element's videos, into the
 *  space; progress arrives as `source-video-download` events. */
export const startSourceVideoDownload = (slug: string, sourceUrl: string) =>
  invoke<null>("start_source_video_download", { slug, sourceUrl });

/** Stop the running download of a video of the element; partial files are
 *  removed. */
export const cancelSourceVideoDownload = (slug: string, videoId: string) =>
  invoke<null>("cancel_source_video_download", { slug, videoId });

/** The last known state of the download of a video of the element in this
 *  session, if any. */
export const sourceVideoDownloadStatus = (slug: string, videoId: string) =>
  invoke<SourceVideoDownloadState | null>("source_video_download_status", { slug, videoId });

/** The saved space that could not be opened, if any.
 *  `null` means either no space was ever chosen or the saved one is reachable —
 *  a missing folder must never look like a fresh install.
 *  See SPEC_VAULT_LIFECYCLE.md П12–П13. */
export const getUnavailableVault = () =>
  invoke<UnavailableVault | null>("get_unavailable_vault");

/** Discard the binding to an unavailable space. User action only. */
export const forgetUnavailableVault = () =>
  invoke<void>("forget_unavailable_vault");

/** Folders new elements, media and collections are written into.
 *  Reading is always recursive; this governs writes only.
 *  See SPEC_VAULT_LIFECYCLE.md П1–П4. */
export const getVaultWriteLayout = (vaultId?: string) =>
  invoke<VaultWriteLayoutDto>("get_vault_write_layout", { vaultId: vaultId ?? null });

export const setVaultWriteLayout = (layout: VaultWriteLayoutDto, vaultId?: string) =>
  invoke<VaultWriteLayoutDto>("set_vault_write_layout", { layout, vaultId: vaultId ?? null });


// iCloud sync conflicts (SPEC_ICLOUD_CONFLICTS.md)

/** The conflict paths of this tab's space, newest first, read from the index
 *  alone: what the notice counts (ВК7, ВК10). */
export const listVaultConflictPaths = () =>
  invoke<string[]>("list_vault_conflict_paths");

/** A conflict command's typed refusal, whatever shape the failure took. */
function normalizeVaultConflictError(error: unknown): VaultConflictError {
  if (error && typeof error === "object" && "kind" in error) {
    return error as VaultConflictError;
  }
  if (error instanceof Error) {
    return { kind: "internal", message: error.message };
  }
  return { kind: "internal", message: String(error) };
}

/** This tab's conflicts with their versions, read again from iCloud (ВК7).
 *  Throws a `VaultConflictError`. */
export const listVaultConflicts = async () => {
  try {
    return await tauriInvoke<VaultConflict[]>("list_vault_conflicts");
  } catch (error) {
    throw normalizeVaultConflictError(error);
  }
};

/** Resolve the conflict of one note (ВК8); `expectedTokens` are the versions
 *  the window showed. Throws a `VaultConflictError`. */
export const resolveVaultConflict = async (
  path: string,
  choice: ConflictChoice,
  expectedTokens: string[],
) => {
  try {
    await tauriInvoke<null>("resolve_vault_conflict", {
      path,
      choice,
      expected_tokens: expectedTokens,
    });
  } catch (error) {
    throw normalizeVaultConflictError(error);
  }
};

// Clipper recovery
// Settings window
export const openSettingsWindow = (section?: string) =>
  invoke<void>("open_settings_window", { section: section ?? null });

export const addKnownVault = (path: string) =>
  invoke<string[]>("add_known_vault", { path });

export const forgetKnownVault = (path: string) =>
  invoke<string[]>("forget_known_vault", { path });

/** Orphan media of the space `vaultId`, else of the tab used last
 *  (SPEC_TABS.md, В71). */
export const listOrphanMedia = (vaultId?: string) =>
  invoke<OrphanMediaList>("list_orphan_media", { vaultId: vaultId ?? null });

// Orphan operations name the space their list was built for; the backend
// refuses them once another space is open.
export const promoteOrphanMedia = (vaultId: string, fileNames: string[]) =>
  invoke<PromoteOrphanResult>("promote_orphan_media", {
    request: { vault_id: vaultId, file_names: fileNames } satisfies OrphanMediaBatchRequest,
  });

export const deleteOrphanMedia = (vaultId: string, fileNames: string[]) =>
  invoke<DeleteOrphanResult>("delete_orphan_media", {
    request: { vault_id: vaultId, file_names: fileNames } satisfies OrphanMediaBatchRequest,
  });

/** Rename the space's folder where it stands; a refused name rejects. */
export const renameSpaceFolder = (vaultId: string, name: string) =>
  invoke<void>("rename_space_folder", { vaultId, name });

/** The folder of a space as the Finder writes it. */
export const spaceFolder = (path: string) =>
  invoke<string>("space_folder", { path });

export const spaceStats = (path: string) =>
  invoke<SpaceStats>("space_stats", { path });

export const reorderKnownVaults = (paths: string[]) =>
  invoke<string[]>("reorder_known_vaults", { paths });

export const getUpdateStatus = () => invoke<UpdateStatus>("get_update_status");
export const checkForUpdates = () => invoke<UpdateStatus>("check_for_updates");
export const downloadUpdate = () => invoke<UpdateStatus>("download_update");
export const installUpdate = () => invoke<UpdateStatus>("install_update");
export const restorePreviousUpdate = () => invoke<UpdateStatus>("restore_previous_update");

// ─── Tabs and windows (SPEC_TABS.md, «Команды») ────────────────────────────
// A tab page and a tab bar know themselves by their page label; the backend
// reads it from the calling page, so these take no tab of their own.

/** What this tab page needs to start: its tab, space, memory, sidebar, lead role. */
export const getTabBootstrap = () => invoke<TabBootstrap | null>("get_tab_bootstrap");

/** What this tab bar shows now; later changes arrive as `tabbar-state`. */
export const getTabbarBootstrap = () => invoke<TabBarState | null>("get_tabbar_bootstrap");

/** This tab's memory, sent at most every 250 ms (В31). */
export const reportTabView = (view: TabView) => invoke<void>("report_tab_view", { view });

/** This tab drew its first frame since it was shown (В5). */
export const tabPainted = () => invoke<void>("tab_painted");

/** The element this tab started with is drawn, or cannot be read. */
export const tabElementPainted = () => invoke<void>("tab_element_painted");

/** Open a place of this tab's space in a new tab, or a new window (В82). */
export const openPlace = (view: TabView, newWindow: boolean) =>
  invoke<void>("open_place", { view, newWindow });

/** Where this tab can step through its places (В81). */
export const reportTabHistory = (back: boolean, forward: boolean) =>
  invoke<void>("report_tab_history", { back, forward });

/** The bar's back or forward button: the window's visible tab steps (В81). */
export const stepTabHistory = (forward: boolean) => invoke<void>("step_tab_history", { forward });

/** The bar's search button: the window's visible tab opens the elements' search. */
export const openTabSearch = () => invoke<void>("open_tab_search");

/** Show the tab `tabId` in its window. */
export const activateTab = (tabId: TabId) => invoke<void>("activate_tab", { tabId });

/** Show the next (`forward`) or previous tab of this page's window, round the end (В55). */
export const activateAdjacentTab = (forward: boolean) =>
  invoke<void>("activate_adjacent_tab", { forward });

/** Open a new tab in this page's window: the space `vaultId`, else the visible tab's space (В51). */
export const newTab = (vaultId?: string) => invoke<void>("new_tab", { vaultId: vaultId ?? null });

/** Close the tab `tabId` (В53). */
export const closeTab = (tabId: TabId) => invoke<void>("close_tab", { tabId });

/** Close every tab of `tabId`'s window but it (В50). */
export const closeOtherTabs = (tabId: TabId) => invoke<void>("close_other_tabs", { tabId });

/** Close every tab of `tabId`'s window on its `side` (В50). */
export const closeTabsBeside = (tabId: TabId, side: TabSide) =>
  invoke<void>("close_tabs_beside", { tabId, side });

/** Move the tab `tabId` to `index` in its window (В60). */
export const moveTab = (tabId: TabId, index: number) => invoke<void>("move_tab", { tabId, index });

/** Move the tab `tabId` into a window of its own (В50, В65). */
export const moveTabToNewWindow = (tabId: TabId) =>
  invoke<void>("move_tab_to_new_window", { tabId });

/** The pointer pulled the tab `tabId` off the bar: the backend follows the
 *  pointer until release, then leaves a new window or joins another window's
 *  bar (В61 по В65). `grabX`/`grabY` are where the tab was grabbed, in
 *  this bar's coordinates. */
export const beginTabDrag = (tabId: TabId, grabX: number, grabY: number) =>
  invoke<void>("begin_tab_drag", { tabId, grabX, grabY });

/** Store and spread the sidebar of this page's window (В56). */
export const setWindowSidebar = (sidebar: SidebarLayout) =>
  invoke<void>("set_window_sidebar", { sidebar });

/** Show or hide the sidebar of this tab bar's visible tab: the backend
 *  stores it beside the feed or hands it to the page over the feed (В56;
 *  SPEC_NARROW_WINDOW.md, У4). */
export const toggleWindowSidebar = () => invoke<void>("toggle_window_sidebar");

/** Tell the backend how this tab's sidebar stands over the feed, for the tab
 *  bar's button and the View menu (SPEC_NARROW_WINDOW.md, У4, У8). */
export const reportSidebarOverlay = (overlay: SidebarOverlay) =>
  invoke<void>("report_sidebar_overlay", { overlay });

/** Start dragging this page's window by its chrome (В23). */
export const startWindowDrag = () => invoke<void>("start_window_drag");

/** A double click on an empty part of this page's chrome: the backend does
 *  with the page's window what the system's setting says a double click on
 *  a title bar does (SPEC_TABS.md, В88). */
export const chromeDoubleClick = () => invoke<void>("chrome_double_click");

/** The chrome colour `#rrggbb` computed from CSS, painted behind every page (В25). */
export const reportWindowSurface = (color: string) =>
  invoke<void>("report_window_surface", { color });

/** The identities of every space some tab shows (В69). */
export const spacesInTabs = () => invoke<string[]>("spaces_in_tabs");

/** This tab bar reports the slot under a dragged tab from another window,
 *  or `null` when none (В63). Sent while `tabbar-drop-hover` arrives; once,
 *  for elements let go over the bar, the slot they land at (В86). */
export const reportDropSlot = (index: number | null) =>
  invoke<void>("report_drop_slot", { index });

/** This tab began to drag elements: the backend follows the pointer over every
 *  window until the button goes up (SPEC_OUTSIDE_WINDOW.md, ПК8). `seq`
 *  numbers this page's element reports, each above the one before: calls may
 *  arrive out of order (SPEC_TABS.md, В10), and the backend drops a late one. */
export const beginElementDrag = (seq: number, begin: ElementDragBegin) =>
  invoke<void>("begin_element_drag", { seq, begin });

/** The dragged element's title and look, read after the drag began. */
export const updateElementDrag = (seq: number, update: ElementDragUpdate) =>
  invoke<void>("update_element_drag", { seq, update });

/** The page's own drawing of its dragged elements is unseen: the outside window
 *  draws them on from there (SPEC_OUTSIDE_WINDOW.md, ПК2). `seq` as above. */
export const elementDragHanded = (seq: number) => invoke<void>("element_drag_handed", { seq });

/** What letting elements go at the pointer on this page would do, its own or
 *  another window's over it, and into which place of the page they would then
 *  go (SPEC_DRAG_ACTIONS.md, ДП12, ДП25). `seq` as above. */
export const reportElementAction = (seq: number, action: DragAction | null, into: ScreenRect | null) =>
  invoke<void>("report_element_action", { seq, action, into });

/** Whether this tab's elements were let go over its own page, which then does
 *  what its caption said; anywhere else the backend took the drop. */
export const elementDropIsHere = () => invoke<boolean>("element_drop_is_here");

/** Where on this page or bar the elements let go over it go, or `null` for
 *  nowhere: what is drawn of them outside goes there and fades
 *  (SPEC_DRAG_ACTIONS.md, ДП25). */
export const elementDropLands = (into: ScreenRect | null) =>
  invoke<void>("element_drop_lands", { into });

/** Nothing on this page takes the elements let go over it: they open in a new
 *  window there (SPEC_DRAG_ACTIONS.md, ДП4, ДП13). */
export const openDroppedElements = () => invoke<void>("open_dropped_elements");

/** This tab's drag of elements ended: let go or cancelled. */
export const endElementDrag = (seq: number) =>
  invoke<void>("end_element_drag", { seq });

/** Open places of this tab's space, a tab each, in its window or in one
 *  new window (a selection's `Open in New Tab` and `Open in New Window`). */
export const openPlaces = (views: TabView[], newWindow: boolean) =>
  invoke<void>("open_places", { views, newWindow });

/** `Open N tabs?` of elements let go over this window's bar was answered. */
export const answerElementTabs = (open: boolean) =>
  invoke<void>("answer_element_tabs", { open });
