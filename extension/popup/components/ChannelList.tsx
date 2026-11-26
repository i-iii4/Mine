import { useMemo } from "react";
import {
  COLLECTION_PICKER_INLINE_SURFACE_CLASS,
  CollectionPicker,
  type PickerTag,
} from "@/components/CollectionPicker";
import type { ChannelInfo } from "../lib/messaging";
import { Button } from "@/components/ui/button";

interface ChannelListProps {
  channels: ChannelInfo[];
  selectedTags: string[];
  onToggle: (tag: string) => void;
  onCreate: (name: string) => void;
  loading?: boolean;
  error?: string | null;
  /** A passing state shown under the list, such as indexing. */
  notice?: string | null;
  /** A collection that could not be created; the list stays usable. */
  createError?: string | null;
  onRetry?: () => void;
}

export function ChannelList({
  channels,
  selectedTags,
  onToggle,
  onCreate,
  loading = false,
  error = null,
  notice = null,
  createError = null,
  onRetry,
}: ChannelListProps) {
  // Canonical collection order: exactly what the backend returns, the
  // collection pages by sidebar position (single source of ordering; a name
  // without a page is no collection, SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
  const tags = useMemo<PickerTag[]>(() => {
    return channels.map((channel) => ({
      tag: channel.tag,
      count: channel.element_count,
    }));
  }, [channels]);

  return (
    // The quantized list inside re-measures on squeeze and yields rows down
    // to this floor (search row + two channel rows), never to zero. Above the
    // floor the picker keeps its usual capped height with its own scroll.
    <div className={`${COLLECTION_PICKER_INLINE_SURFACE_CLASS} min-h-[136px]`}>
      {loading || error ? (
        <div className="flex min-h-[136px] flex-col items-center justify-center gap-2 p-4" role="status">
          <p className="text-sm text-muted-foreground">{loading ? "Loading collections..." : error}</p>
          {!loading && onRetry && <Button variant="ghost" onClick={onRetry}>Retry</Button>}
        </div>
      ) : <CollectionPicker
        elementSlug="__clipper__"
        selectedTags={selectedTags}
        tags={tags}
        onToggleTag={(_slug, tag) => onToggle(tag)}
        onCreateAndAssign={(tag) => onCreate(tag)}
        autoFocusSearch={false}
        stopKeyPropagation
      />}
      {createError && !loading && !error && (
        <p className="px-3 pb-2 text-sm text-destructive" role="alert" data-clipper-collection-error="">
          {createError}
        </p>
      )}
      {notice && !loading && !error && (
        <p className="px-3 pb-2 text-sm text-muted-foreground" role="status" data-clipper-channels-notice="">
          {notice}
        </p>
      )}
    </div>
  );
}
