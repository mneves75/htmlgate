// A tag is a key with a value, which may be empty. The Worker and the script of the settings page both go by this.
export const MAX_TAGS = 10;
export const MAX_TAG_VALUE = 256;
export const TAG_KEY = /^[A-Za-z0-9_.-]{1,64}$/;

/** As a person reads it. */
export const tagLabel = (key: string, value: string | null): string => (value ? `${key}: ${value}` : key);

/** As the address of a board has it: `team=design` asks for that value, and `team` for any value of it. */
export function tagOf(raw: string): [key: string, value: string | null] {
  const cut = raw.indexOf("=");
  return cut < 0 ? [raw, null] : [raw.slice(0, cut), raw.slice(cut + 1)];
}
