import { METRICS_STRINGS_EN, METRICS_STRINGS_PT, SHARES_STRINGS_EN, SHARES_STRINGS_PT, TOKENS_STRINGS_EN, TOKENS_STRINGS_PT } from "./board-i18n";
import { SETTINGS_STRINGS, type SettingsDict } from "./settings-i18n";
import type { UiLanguage } from "./types";

export const BOARD_STRINGS = {
  en: {
    ...SHARES_STRINGS_EN,
    colTags: METRICS_STRINGS_EN.colTags,
    colTotalViews: METRICS_STRINGS_EN.colTotalViews,
    colActions: METRICS_STRINGS_EN.colActions,
    openShare: METRICS_STRINGS_EN.openShare,
    metrics: METRICS_STRINGS_EN.metrics,
    tokens: TOKENS_STRINGS_EN.tokens,
  },
  "pt-BR": {
    ...SHARES_STRINGS_PT,
    colTags: METRICS_STRINGS_PT.colTags,
    colTotalViews: METRICS_STRINGS_PT.colTotalViews,
    colActions: METRICS_STRINGS_PT.colActions,
    openShare: METRICS_STRINGS_PT.openShare,
    metrics: METRICS_STRINGS_PT.metrics,
    tokens: TOKENS_STRINGS_PT.tokens,
  },
};
export type BoardDict = typeof BOARD_STRINGS.en;

export const UI_STRINGS: Record<UiLanguage, BoardDict & { settings: SettingsDict }> = {
  en: { ...BOARD_STRINGS.en, settings: SETTINGS_STRINGS.en },
  "pt-BR": { ...BOARD_STRINGS["pt-BR"], settings: SETTINGS_STRINGS["pt-BR"] },
};
export type UiDict = BoardDict & { settings: SettingsDict };
