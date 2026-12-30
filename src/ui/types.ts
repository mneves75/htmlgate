// What the Worker and the script of the settings page tell each other.
import type { ShareVisibility } from "../share-visibility";

export interface TagFacet {
  key: string;
  value: string;
  count: number;
}

/** The settings as they are now, and the number of the change that made them so. */
export interface SettingsAnswer {
  visibility: ShareVisibility;
  emails: string[];
  tags: Record<string, string>;
  revision: string;
}
