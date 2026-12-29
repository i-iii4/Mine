// The logo on a page with no tab bar over it: it opens Settings, as the tab
// bar's does (SPEC_TABS.md, В43; user's decision of 29.12.2026).

import { ChromeActions } from "@/components/ChromeRow";
import { MineLogo } from "@/components/MineLogo";
import { Button } from "@/components/ui/button";

export function AppSettingsButton({ onOpen }: { onOpen: () => void }) {
  return (
    <ChromeActions data-top-chrome-settings="" className="ml-1">
      <Button type="button" variant="chrome" size="chrome-icon" aria-label="Mine settings" onClick={onOpen}>
        <MineLogo />
      </Button>
    </ChromeActions>
  );
}
