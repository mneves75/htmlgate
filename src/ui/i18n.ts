import { BOARD_STRINGS, type BoardDict } from "./board-i18n";
import { SETTINGS_STRINGS, type SettingsDict } from "./settings-i18n";
import type { UiLanguage } from "./types";

export const UI_STRINGS: Record<UiLanguage, BoardDict & { settings: SettingsDict }> = {
  en: { ...BOARD_STRINGS.en, settings: SETTINGS_STRINGS.en },
  "pt-BR": { ...BOARD_STRINGS["pt-BR"], settings: SETTINGS_STRINGS["pt-BR"] },
};
export type UiDict = BoardDict & { settings: SettingsDict };
