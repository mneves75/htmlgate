// What the Worker and the script of the settings page tell each other.
import type { ShareSettings } from "../share-visibility.ts";

export interface TagFacet {
  key: string;
  value: string;
  count: number;
}

/** The settings as they are now, and the text that a save names them by. */
export interface SettingsAnswer extends ShareSettings {
  revision: string;
}
