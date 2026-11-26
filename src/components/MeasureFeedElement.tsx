// Measurement-only feed element component.
//
// Renders the exact same DOM structure as <FeedElement>, minus the interactive
// wrappers (useDraggable, event handlers, ElementHoverMenu). The DOM is visually
// identical to the real FeedElement, so its getBoundingClientRect height matches
// what the real FeedElement will render at the same column width.
//
// Used by the DOM measurement pass in Grid.tsx during channel load / new
// columnWidth bucket. Not used in the visible render path.

import { memo } from "react";
import type { LightElement } from "@/types";
import { ElementContentParts, MeasuredElementFrame } from "./FeedElement";

interface MeasureFeedElementProps {
  element: LightElement;
  vaultPath: string;
  thumbsRootPath?: string;
}

export const MeasureFeedElement = memo(function MeasureFeedElement({
  element,
  vaultPath,
  thumbsRootPath,
}: MeasureFeedElementProps) {
  // Mirror the class list from FeedElement.tsx (the outer wrapper) EXCEPT the
  // interactive state classes (opacity-30 while dragging, ring-2 when
  // focused). Those never apply during measurement.
  return (
    <MeasuredElementFrame>
      <ElementContentParts
        element={element}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        priority={false}
        measurementMode
      />
    </MeasuredElementFrame>
  );
});
