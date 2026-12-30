/** An address in the one spelling that may be compared. Only foldEmail makes one. */
export type Email = string & { readonly email: unique symbol };

/**
 * Folds only ASCII letters, spaces and tabs. trim() and toLowerCase() are Unicode-wide: they would turn other legal
 * mailboxes (U+212A KELVIN SIGN, a no-break space around the address) into an Allowlisted one.
 */
export const foldEmail = (raw: string): Email =>
  raw.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (letter) => letter.toLowerCase()) as Email;
