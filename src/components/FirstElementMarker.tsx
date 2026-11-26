// One sentence after the first saved element (О19).
//
// The product sells locality, and the moment to show it is the moment the
// person just got their first result: the element they saved is an ordinary file
// in the folder they chose, and Finder can prove it. Said once per space —
// the point is made or it is not, repetition would make it nagging.

import { Button } from "@/components/ui/button";
import { NoticePanel } from "@/components/NoticePanel";

interface FirstElementMarkerNoticeProps {
  /** The saved element's file name, shown so "a file" is concrete. */
  fileName: string;
  onReveal: () => void;
  onClose: () => void;
}

export function FirstElementMarkerNotice({ fileName, onReveal, onClose }: FirstElementMarkerNoticeProps) {
  return (
    <NoticePanel title="This element is a file" onClose={onClose}>
      <p className="text-sm text-muted-foreground">
        “{fileName}” is already in your folder. Open it, move it or copy it
        with any app — same as everything you save from now on.
      </p>
      <div data-first-element-marker="">
        <Button size="sm" onClick={onReveal}>
          Reveal in Finder
        </Button>
      </div>
    </NoticePanel>
  );
}
