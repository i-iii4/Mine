// The control of a setting, by what is set (SPEC_SETTINGS_WINDOW.md,
// «Компоненты»): a thing is there or not, a switch; one of a few values known
// beforehand, all of them in view in a pill; what no list holds, a button
// that opens the choice.

import { useId } from "react";
import { Folder } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OneLine, SettingButton, SettingRow } from "./SettingsPage";
import { SETTINGS, type SettingId } from "./settingsIndex";

export interface ChoiceOption<T> {
  value: T;
  label: string;
}

/** One of a few values. The pill is as wide as its words, as every button of
 *  the window, and ends at the row's edge. */
export function ChoiceRow<T extends string | number>({
  setting,
  options,
  value,
  onChoose,
}: {
  setting: SettingId;
  options: readonly ChoiceOption<T>[];
  value: T;
  onChoose: (value: T) => void;
}) {
  const choose = (chosen: string) => {
    const option = options.find((each) => String(each.value) === chosen);
    if (option) onChoose(option.value);
  };
  return (
    <SettingRow setting={setting}>
      <Tabs value={String(value)} onValueChange={choose} className="gap-0">
        <TabsList variant="chrome" size="setting" aria-label={SETTINGS[setting].label}>
          {options.map((option) => (
            <TabsTrigger key={option.value} value={String(option.value)}>
              {option.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </SettingRow>
  );
}

export function SwitchRow({ setting, on, onChange }: { setting: SettingId; on: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <SettingRow setting={setting} controlId={id}>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={onChange}
        className="shadow-none focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-ring focus-visible:outline-solid focus-visible:ring-0"
      />
    </SettingRow>
  );
}

/** A folder, its glyph before its name as in the Finder's own settings:
 *  pressed, the system's folder window opens. As wide as its words, as every
 *  button; a path longer than the row is cut. */
export function FolderRow({
  label,
  folder,
  disabled,
  onPress,
}: {
  label: string;
  folder: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <SettingRow label={label}>
      <SettingButton
        aria-label={`${label}: ${folder}`}
        disabled={disabled}
        onClick={onPress}
        className="max-w-full gap-2"
      >
        <Folder aria-hidden="true" className="size-[13px] shrink-0 text-muted-foreground" />
        <OneLine text={folder} />
      </SettingButton>
    </SettingRow>
  );
}
