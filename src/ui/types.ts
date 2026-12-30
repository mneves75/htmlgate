// What the Worker and the script of the settings page tell each other.
import type { ShareSettings } from "../share-visibility.ts";

export interface TagFacet {
  key: string;
  value: string;
  count: number;
}

/** The settings as they are now, and the number of the change that made them so. */
export interface SettingsAnswer extends ShareSettings {
  revision: string;
}
