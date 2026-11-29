import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { saveDownloadLabel, saveDownloadValue, type SaveDownload } from "../lib/saveDownload";

export type SaveButtonState = "idle" | "saving" | "saved";

interface SaveButtonProps {
  count: number;
  state: SaveButtonState;
  onClick: () => void;
  checkingOutcome?: boolean;
  disabled?: boolean;
  /** What the bar says about the media the Save downloads, once it says anything. */
  download?: SaveDownload | null;
}

export function SaveButton({ count, state, onClick, checkingOutcome = false, disabled = false, download = null }: SaveButtonProps) {
  if (state === "saving") {
    // The design system's Progress takes the button's place while save is in
    // flight, keeping the button's body so the bar sits exactly where the
    // button was. Without a share it runs indeterminate; a download longer
    // than its delay fills it by the bytes and names itself on it in the
    // button's own type (SPEC_CLIPPER.md, «Ход скачивания на кнопке
    // сохранения», Х1 to Х8).
    const label = download ? saveDownloadLabel(download) : null;
    return (
      <div className="relative" data-clipper-save-download={download?.stage}>
        <Progress
          value={download ? saveDownloadValue(download) : null}
          aria-label="Saving"
          {...(label ? { "aria-valuetext": label } : {})}
          className="h-10 rounded-1 bg-component-fill"
          indicatorClassName="rounded-1 bg-component-fill-hover"
        />
        {label && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center px-3 text-base text-foreground tabular-nums"
          >
            <span className="truncate">{label}</span>
          </span>
        )}
      </div>
    );
  }

  if (state === "saved") {
    // Success lives on the button itself — the app has no green status
    // strip, and the clipper closes a beat later anyway.
    return (
      <Button size="clipper" disabled className="w-full" data-clipper-saved="">
        Saved
      </Button>
    );
  }

  const label = checkingOutcome ? "Retry" :
    count === 0 ? "Save" : count === 1 ? "Save to 1 collection" : `Save to ${count} collections`;

  return (
    <Button size="clipper" onClick={onClick} disabled={disabled} className="w-full">
      <span>{label}</span>
    </Button>
  );
}
