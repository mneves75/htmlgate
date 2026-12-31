/** An address in the one spelling that may be compared. Only foldEmail makes one. */
export type Email = string & { readonly email: unique symbol };

/**
 * Folds only ASCII letters, spaces and tabs. trim() and toLowerCase() are Unicode-wide: they would turn other legal
 * mailboxes (U+212A KELVIN SIGN, a no-break space around the address) into an Allowlisted one.
 */
export const foldEmail = (raw: string): Email =>
  raw.replace(/^[ \t]+|(?<![ \t])[ \t]+$/g, "").replace(/[A-Z]/g, (letter) => letter.toLowerCase()) as Email;

export const EMAIL = /^[^\s@,]+@[^\s@,]+$/;

export const MAX_RECIPIENTS = 100;
/** Who a Share may be restricted to. No invisible character: two addresses that look the same would be two people. */
export const isRecipient = (email: string): boolean => email.length <= 254 && EMAIL.test(email) && !/[\p{Cc}\p{Cf}]/u.test(email);
