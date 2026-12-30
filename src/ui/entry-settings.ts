import { SETTINGS_EN, SETTINGS_PT } from "./settings-i18n";
import { mountShareSettings } from "./share-settings";

declare const __UI_LANG__: "en" | "pt-BR";

mountShareSettings(__UI_LANG__ === "pt-BR" ? SETTINGS_PT : SETTINGS_EN);
