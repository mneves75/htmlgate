// readConfig on its own: every setting fails closed, the ticket key and the expiry default included. No Worker.
import { describe, expect, test } from "vitest";
import { readConfig, type Env } from "../src/config";

const base = {
  ACCESS_TEAM_URL: "https://team.example.com", ACCESS_AUD: "aud", AUTHOR_EMAIL: "author@example.com",
  TICKET_KEY: "arx_oqk_HfZgIDMwWmF-0MNZrk_azyzkLwZL6MlJO3A",
} as unknown as Env;
const read = (over: Record<string, string | undefined>) => readConfig({ ...base, ...over });

test("the optional guest audience is distinct and participates in config caching", () => {
  expect(read({ ACCESS_GUEST_AUD: " guest " })?.guestAud).toBe("guest");
  expect(read({ ACCESS_GUEST_AUD: " aud " })).toBeNull();
  expect(read({})?.guestAud).toBeUndefined();
});

test.each<Record<string, string | undefined>>([
  { ACCESS_TEAM_URL: undefined }, { ACCESS_AUD: undefined }, { AUTHOR_EMAIL: undefined }, { AUTHOR_EMAIL: "not-an-email" }, { ALLOWLIST: "not-an-email" },
])("%j refuses everything", (over) => {
  expect(read(over)).toBeNull();
});

describe("the ticket key", () => {
  test.each([undefined, "", "short", "a".repeat(44), "a".repeat(42) + "/", "A".repeat(42) + "B"])("%j refuses everything", (key) => {
    expect(read({ TICKET_KEY: key })).toBeNull();
  });
  test("a 43-character key is kept", () => {
    expect(read({})!.ticketKey).toBe(base.TICKET_KEY);
  });
});

describe("the Allowlist", () => {
  // The Worker folds a sign-in's email over ASCII only (src/access.ts), so the configured side must fold the same way.
  test("folds ASCII letters only, so a non-ASCII capital keeps the spelling a sign-in arrives with", () => {
    const cfg = read({ AUTHOR_EMAIL: "Author@Example.com", ALLOWLIST: "JÖRG@Example.com" })!;
    expect([...cfg.allowlist].sort()).toEqual(["author@example.com", "jÖrg@example.com"]);
  });
});

describe("the expiry default", () => {
  test("is 30 days when unset, and 0 means never", () => {
    expect(read({})!.expiryDays).toBe(30);
    expect(read({ EXPIRY_DAYS: "0" })!.expiryDays).toBe(0);
    expect(read({ EXPIRY_DAYS: "3650" })!.expiryDays).toBe(3650);
  });
  test.each(["-1", "1.5", "3651", "abc", "1e3", " 7x", " ", ""])("%j refuses everything", (days) => {
    expect(read({ EXPIRY_DAYS: days })).toBeNull();
  });
});

describe("maximum expiry and default visibility", () => {
  test("MAX_EXPIRY_DAYS caps the unset expiry default and refuses 0 or higher defaults", () => {
    expect(read({ MAX_EXPIRY_DAYS: "5" })?.expiryDays).toBe(5);
    expect(read({ MAX_EXPIRY_DAYS: "5" })?.maxExpiryDays).toBe(5);
    expect(read({ MAX_EXPIRY_DAYS: "60" })?.expiryDays).toBe(30);
    expect(read({ MAX_EXPIRY_DAYS: "5", EXPIRY_DAYS: "3" })?.expiryDays).toBe(3);
    expect(read({ MAX_EXPIRY_DAYS: "5", EXPIRY_DAYS: "5" })?.expiryDays).toBe(5);
    expect(read({ MAX_EXPIRY_DAYS: "3650", EXPIRY_DAYS: "3650" })?.maxExpiryDays).toBe(3650);
    expect(read({ MAX_EXPIRY_DAYS: "5", EXPIRY_DAYS: "0" })).toBeNull();
    expect(read({ MAX_EXPIRY_DAYS: "5", EXPIRY_DAYS: "6" })).toBeNull();
    for (const bad of ["", "   ", "0", "-1", "3651", "05", "1.5", "5d", "abc"]) {
      expect(read({ MAX_EXPIRY_DAYS: bad }), bad).toBeNull();
    }
  });

  test("DEFAULT_VISIBILITY defaults to gated, accepts gated or private, and fails closed on anything else", () => {
    expect(read({})?.defaultVisibility).toBe("gated");
    expect(read({ DEFAULT_VISIBILITY: " gated " })?.defaultVisibility).toBe("gated");
    expect(read({ DEFAULT_VISIBILITY: "private" })?.defaultVisibility).toBe("private");
    for (const bad of ["", "   ", "public", "restricted", "open", "1"]) {
      expect(read({ DEFAULT_VISIBILITY: bad }), bad).toBeNull();
    }
    // Cached config invalidates when MAX_EXPIRY_DAYS or DEFAULT_VISIBILITY changes.
    expect(read({ MAX_EXPIRY_DAYS: "5", DEFAULT_VISIBILITY: "private" })?.defaultVisibility).toBe("private");
    expect(read({})?.defaultVisibility).toBe("gated");
    expect(read({})?.maxExpiryDays).toBeUndefined();
  });
});

describe("the Access team URL", () => {
  test.each(["https://team.example.com/nested", "http://team.example.com", "https://bad..host", "http://127.0.0.1:99999", "https://user@team.example.com"])("%j refuses everything", (url) => {
    expect(read({ ACCESS_TEAM_URL: url })).toBeNull();
  });
});
