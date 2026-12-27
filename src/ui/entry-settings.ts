import { readBootPayload } from "./boot";
import { SETTINGS_EN, SETTINGS_PT } from "./settings-i18n";
import { mountShareSettings } from "./share-settings";
import type { UiShareSettingsData } from "./types";

declare const __UI_LANG__: "en" | "pt-BR";

interface SettingsBoot {
  kind: "settings";
  initial: UiShareSettingsData;
  note?: string;
}

const boot = readBootPayload<SettingsBoot>();
if (boot?.kind === "settings") {
  mountShareSettings(__UI_LANG__ === "pt-BR" ? SETTINGS_PT : SETTINGS_EN, boot.initial, boot.note);
}
